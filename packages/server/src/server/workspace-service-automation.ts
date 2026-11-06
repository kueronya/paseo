import type { Logger } from "pino";
import type { PaseoConfig, PaseoServiceTrigger } from "@getpaseo/protocol/paseo-config-schema";
import type { WorkspaceScriptPayload } from "@getpaseo/protocol/messages";
import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";
import { getScriptConfigs, isServiceScript } from "../utils/worktree.js";
import type { PersistedWorkspaceRecord, WorkspaceRegistry } from "./workspace-registry.js";

type AutomationState = NonNullable<PersistedWorkspaceRecord["serviceAutomation"]>;
export interface PendingServiceLink {
  workspaceId: string;
  key: string;
  label: string;
  path: string;
  script: WorkspaceScriptPayload;
}

export class WorkspaceServiceAutomation {
  private readonly started = new Set<string>();
  private readonly tails = new Map<string, Promise<void>>();

  constructor(
    private readonly deps: {
      registry: Pick<WorkspaceRegistry, "get" | "listActive" | "update">;
      readConfig: (cwd: string) => Promise<PaseoConfig | null>;
      listScripts: (workspaceId: string) => Promise<WorkspaceScriptPayload[]>;
      launch: (input: { workspaceId: string; scriptName: string }) => Promise<unknown>;
      logger: Logger;
      now?: () => number;
    },
  ) {}

  async setupStatus(
    workspaceId: string,
    status: "running" | "completed" | "failed" | "blocked",
  ): Promise<void> {
    const ready = status === "completed";
    const workspace = await this.deps.registry.get(workspaceId);
    if (!workspace || workspace.archivedAt) return;
    if (workspace.serviceAutomation?.ready !== ready) {
      await this.deps.registry.update(workspaceId, (record) => ({
        ...record,
        serviceAutomation: { openedLinks: [], ...record.serviceAutomation, ready },
      }));
    }
    if (ready) await this.reconcile(workspaceId);
  }

  async observeAgent(
    agent: {
      id: string;
      workspaceId?: string;
      internal?: boolean;
      labels: Record<string, string>;
    },
    completed = false,
  ): Promise<void> {
    if (!agent.workspaceId || agent.internal || getParentAgentIdFromLabels(agent.labels)) return;
    const workspace = await this.deps.registry.get(agent.workspaceId);
    if (!workspace || workspace.archivedAt) return;
    const state = workspace.serviceAutomation;
    if (
      state?.firstAgentId &&
      (state.firstAgentId !== agent.id || !completed || state.firstAgentCompleted)
    )
      return;
    await this.deps.registry.update(agent.workspaceId, (record) => {
      const current = record.serviceAutomation ?? {
        ready: record.kind !== "worktree",
        openedLinks: [],
      };
      if (current.firstAgentId && current.firstAgentId !== agent.id) return record;
      return {
        ...record,
        serviceAutomation: {
          ...current,
          firstAgentId: agent.id,
          ...(completed ? { firstAgentCompleted: true } : {}),
        },
      };
    });
    if (completed) await this.reconcile(agent.workspaceId);
  }

  async restore(): Promise<void> {
    for (const workspace of await this.deps.registry.listActive()) {
      if (workspace.archivedAt || workspace.untrustedSource) continue;
      if (workspace.kind !== "worktree" && !workspace.serviceAutomation) {
        await this.setupStatus(workspace.workspaceId, "completed");
      } else {
        await this.reconcile(workspace.workspaceId);
      }
    }
  }

  reconcile(workspaceId: string): Promise<void> {
    const previous = this.tails.get(workspaceId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(() => this.startServices(workspaceId));
    this.tails.set(workspaceId, next);
    void next
      .finally(() => {
        if (this.tails.get(workspaceId) === next) this.tails.delete(workspaceId);
      })
      .catch(() => undefined);
    return next;
  }

  private triggered(
    state: AutomationState | undefined,
    trigger: PaseoServiceTrigger | undefined,
  ): boolean {
    return (
      state?.ready === true &&
      (trigger === "workspace-ready" ||
        (trigger === "first-agent-completed" && state.firstAgentCompleted === true))
    );
  }

  private async startServices(workspaceId: string): Promise<void> {
    const workspace = await this.deps.registry.get(workspaceId);
    if (!this.readyWorkspace(workspace)) return;
    const scripts = await this.deps.listScripts(workspaceId);
    const paseoConfig = await this.deps.readConfig(workspace.cwd);
    for (const [scriptName, config] of getScriptConfigs(paseoConfig)) {
      if (!isServiceScript(config) || !this.triggered(workspace.serviceAutomation, config.startOn))
        continue;
      const key = JSON.stringify([workspaceId, scriptName]);
      if (this.started.has(key)) continue;
      // One attempt per daemon lifetime. A manual stop must stay stopped.
      this.started.add(key);
      if (
        scripts.some((script) => script.scriptName === scriptName && script.lifecycle === "running")
      )
        continue;
      try {
        await this.deps.launch({ workspaceId, scriptName });
      } catch (error) {
        this.deps.logger.warn(
          { err: error, workspaceId, scriptName },
          "Failed to auto-start service",
        );
      }
    }
  }

  private readyWorkspace(
    workspace: PersistedWorkspaceRecord | null,
  ): workspace is PersistedWorkspaceRecord & { serviceAutomation: AutomationState } {
    return (
      workspace !== null &&
      !workspace.archivedAt &&
      !workspace.untrustedSource &&
      workspace.serviceAutomation?.ready === true
    );
  }

  async pendingLinks(workspaceId?: string): Promise<PendingServiceLink[]> {
    const pending: PendingServiceLink[] = [];
    const workspaces = workspaceId
      ? [await this.deps.registry.get(workspaceId)]
      : await this.deps.registry.listActive();
    for (const workspace of workspaces) {
      if (!this.readyWorkspace(workspace)) continue;
      const state = workspace.serviceAutomation;
      const paseoConfig = await this.deps.readConfig(workspace.cwd);
      const configs = getScriptConfigs(paseoConfig);
      if (
        ![...configs.values()].some(
          (config) =>
            isServiceScript(config) &&
            config.links.some((link) => this.triggered(state, link.openOn)),
        )
      )
        continue;
      const scripts = await this.deps.listScripts(workspace.workspaceId);
      for (const script of scripts) {
        if (
          script.type !== "service" ||
          script.lifecycle !== "running" ||
          script.health !== "healthy"
        )
          continue;
        for (const link of script.links ?? []) {
          const key = JSON.stringify([script.scriptName, link.path]);
          if (!this.triggered(state, link.openOn) || state.openedLinks.includes(key)) continue;
          if ((state.claims?.[key]?.expiresAt ?? 0) > this.now()) continue;
          if (
            pending.some(
              (entry) => entry.workspaceId === workspace.workspaceId && entry.key === key,
            )
          )
            continue;
          pending.push({
            workspaceId: workspace.workspaceId,
            key,
            label: link.label,
            path: link.path,
            script,
          });
        }
      }
    }
    return pending;
  }

  async updateLink(input: {
    workspaceId: string;
    key: string;
    token: string;
    action: "claim" | "complete" | "release";
  }): Promise<boolean> {
    if (
      input.action === "claim" &&
      !(await this.pendingLinks(input.workspaceId)).some((link) => link.key === input.key)
    )
      return false;
    let accepted = false;
    await this.deps.registry.update(input.workspaceId, (record) => {
      const state = record.serviceAutomation;
      if (
        !state?.ready ||
        record.archivedAt ||
        record.untrustedSource ||
        state.openedLinks.includes(input.key)
      )
        return record;
      const claims = { ...state.claims };
      const claim = claims[input.key];
      if (input.action === "claim") {
        if (claim && claim.expiresAt > this.now()) return record;
        claims[input.key] = { token: input.token, expiresAt: this.now() + 120_000 };
      } else {
        if (claim?.token !== input.token) return record;
        delete claims[input.key];
      }
      accepted = true;
      return {
        ...record,
        serviceAutomation: {
          ...state,
          claims,
          openedLinks:
            input.action === "complete" ? [...state.openedLinks, input.key] : state.openedLinks,
        },
      };
    });
    return accepted;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

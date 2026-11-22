import { watch as watchPath } from "node:fs";
import { stat } from "node:fs/promises";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import pLimit from "p-limit";
import type { ProjectCheckoutLitePayload } from "@getpaseo/protocol/messages";
import type pino from "pino";
import type {
  ProjectRegistry,
  WorkspaceRegistry,
  PersistedProjectRecord,
  PersistedWorkspaceRecord,
} from "./workspace-registry.js";
import type { WorkspaceGitCheckoutIdentity, WorkspaceGitService } from "./workspace-git-service.js";
import { areEquivalentPaths, isPathInsideRoot } from "../utils/path.js";
import {
  deriveProjectKind,
  reconcileWorkspacePlacement,
  type MutableWorkspacePlacement,
} from "./workspace-registry-model.js";
import { workspaceIdsForProjects } from "./workspace-directory.js";
import { deriveProjectKey } from "./project-key.js";

const DEFAULT_RESCAN_INTERVAL_MS = 5 * 60_000;
const DEFAULT_DEBOUNCE_MS = 100;
const INSPECTION_CONCURRENCY = 2;
// Keep background discovery from filling the Git queue on projects with many worktrees.
const CHECKOUT_READ_CONCURRENCY = 4;
const DEFAULT_INSPECTION_TIMEOUT_MS = 5000;

export type ProjectUpdate =
  | { kind: "upsert"; project: PersistedProjectRecord }
  | { kind: "remove"; projectId: string };

interface ProjectRootWatcher {
  close(): void;
}

export interface ProjectRootWatch {
  (
    rootPath: string,
    options: { recursive: false },
    onChange: (event: string, filename: string | Buffer | null) => void,
    onError: (error: Error) => void,
  ): ProjectRootWatcher;
}

export interface ReconciliationTimer {
  unref?(): void;
}

export interface ReconciliationClock {
  setTimeout(callback: () => void | Promise<void>, delayMs: number): ReconciliationTimer;
  clearTimeout(timer: ReconciliationTimer): void;
  setInterval(callback: () => void | Promise<void>, delayMs: number): ReconciliationTimer;
  clearInterval(timer: ReconciliationTimer): void;
}

const systemClock: ReconciliationClock = {
  setTimeout: (callback, delayMs) => setTimeout(() => void callback(), delayMs),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  setInterval: (callback, delayMs) => setInterval(() => void callback(), delayMs),
  clearInterval: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
};

const watchProjectRoot: ProjectRootWatch = (rootPath, options, onChange, onError) => {
  const watcher = watchPath(rootPath, options, onChange);
  watcher.on("error", onError);
  return watcher;
};

export type ReconciliationChange =
  | { kind: "workspace_archived"; workspaceId: string; directory: string; reason: string }
  | {
      kind: "project_updated";
      projectId: string;
      directory: string;
      fields: Partial<Pick<PersistedProjectRecord, "kind" | "projectKey">>;
    }
  | {
      kind: "workspace_updated";
      workspaceId: string;
      directory: string;
      fields: Partial<MutableWorkspacePlacement>;
    };

export interface ReconciliationResult {
  changesApplied: ReconciliationChange[];
  durationMs: number;
}

export interface WorkspaceReconciliationServiceOptions {
  serverId?: string;
  projectRegistry: ProjectRegistry;
  workspaceRegistry: WorkspaceRegistry;
  logger: pino.Logger;
  onChanges?: (changes: ReconciliationChange[]) => void;
  workspaceGitService?: Pick<WorkspaceGitService, "getCheckoutIdentity">;
  onProjectUpdate?: (update: ProjectUpdate) => void;
  onWorkspaceArchived?: (workspaceId: string) => void | Promise<void>;
  onWorkspacesChanged?: (workspaceIds: string[]) => Promise<void>;
  watchProjectRoot?: ProjectRootWatch;
  clock?: ReconciliationClock;
  rescanIntervalMs?: number;
  debounceMs?: number;
  inspectDirectory?: (targetPath: string) => Promise<DirectoryState>;
  inspectionTimeoutMs?: number;
}

interface ProjectReconciliationInput {
  project: PersistedProjectRecord;
  siblings: PersistedWorkspaceRecord[];
  currentGit: ProjectCheckoutLitePayload;
  readCheckout: (cwd: string) => Promise<ProjectCheckoutLitePayload>;
  changes: ReconciliationChange[];
}

interface CachedCheckoutRead {
  cwd: string;
  identity: Promise<WorkspaceGitCheckoutIdentity>;
}

type CheckoutIdentityReader = (cwd: string) => Promise<WorkspaceGitCheckoutIdentity>;

export type DirectoryState = "directory" | "missing" | "unreadable";

export class WorkspaceReconciliationService {
  // Timed-out fs operations retain their slot until the OS returns. Never use
  // the deadline to admit more work into libuv's shared threadpool.
  private readonly timedOutPaths = new Set<string>();
  private inspectionSaturated = false;
  private readonly inspectionWaiters = new Set<() => void>();
  private readonly pendingInspections = new Map<string, Promise<DirectoryState>>();
  private readonly directoryInspection: (targetPath: string) => Promise<DirectoryState>;
  private readonly inspectionTimeoutMs: number;
  private readonly serverId: string | undefined;
  private readonly projectRegistry: ProjectRegistry;
  private readonly workspaceRegistry: WorkspaceRegistry;
  private readonly logger: pino.Logger;
  private readonly onChanges: ((changes: ReconciliationChange[]) => void) | null;
  private readonly workspaceGitService: Pick<WorkspaceGitService, "getCheckoutIdentity"> | null;
  private readonly onProjectUpdate: ((update: ProjectUpdate) => void) | null;
  private readonly onWorkspaceArchived: ((workspaceId: string) => void | Promise<void>) | null;
  private readonly onWorkspacesChanged: ((workspaceIds: string[]) => Promise<void>) | null;
  private readonly watchProjectRoot: ProjectRootWatch;
  private readonly clock: ReconciliationClock;
  private readonly rescanIntervalMs: number;
  private readonly debounceMs: number;
  private readonly watchers: Array<{ rootPath: string; watcher: ProjectRootWatcher }> = [];
  // Previous identities select related roots only. Every selected checkout is
  // still read authoritatively; these values never reconcile persisted placement.
  private readonly projectCheckouts = new Map<string, WorkspaceGitCheckoutIdentity>();
  private readonly observedRoots = new Set<string>();
  private unsubscribeRegistry: (() => void) | null = null;
  private rescanTimer: ReconciliationTimer | null = null;
  private debounceTimer: ReconciliationTimer | null = null;
  private disposed = false;
  private started = false;
  private reconciling = false;
  private reconcileQueuedMode: "metadata" | "full" | null = null;

  constructor(options: WorkspaceReconciliationServiceOptions) {
    this.directoryInspection =
      options.inspectDirectory ??
      (async (targetPath) => ((await stat(targetPath)).isDirectory() ? "directory" : "missing"));
    this.inspectionTimeoutMs = options.inspectionTimeoutMs ?? DEFAULT_INSPECTION_TIMEOUT_MS;
    this.serverId = options.serverId;
    this.projectRegistry = options.projectRegistry;
    this.workspaceRegistry = options.workspaceRegistry;
    this.logger = options.logger.child({ module: "workspace-reconciliation" });
    this.onChanges = options.onChanges ?? null;
    this.workspaceGitService = options.workspaceGitService ?? null;
    this.onProjectUpdate = options.onProjectUpdate ?? null;
    this.onWorkspaceArchived = options.onWorkspaceArchived ?? null;
    this.onWorkspacesChanged = options.onWorkspacesChanged ?? null;
    this.watchProjectRoot = options.watchProjectRoot ?? watchProjectRoot;
    this.clock = options.clock ?? systemClock;
    this.rescanIntervalMs = options.rescanIntervalMs ?? DEFAULT_RESCAN_INTERVAL_MS;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.unsubscribeRegistry =
      this.projectRegistry.subscribeToMutations?.(async (mutation) => {
        try {
          // Project creation does not resolve until its root watch is installed,
          // closing the git-init race for newly added empty projects.
          await this.syncProjectRootWatches();
          if (this.disposed) return;
          if (mutation.kind === "upsert" && mutation.project && !mutation.project.archivedAt) {
            this.onProjectUpdate?.({ kind: "upsert", project: mutation.project });
          } else {
            this.onProjectUpdate?.({ kind: "remove", projectId: mutation.projectId });
          }
        } catch (error) {
          this.logger.warn({ err: error }, "Project reconciliation mutation handling failed");
        }
      }) ?? null;
    await this.syncProjectRootWatches();
    this.rescanTimer = this.clock.setInterval(
      () => this.reconcileObservedGitMetadata("full"),
      this.rescanIntervalMs,
    );
    this.rescanTimer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    this.wakeInspectionWaiters();
    this.unsubscribeRegistry?.();
    this.unsubscribeRegistry = null;
    if (this.rescanTimer) this.clock.clearInterval(this.rescanTimer);
    if (this.debounceTimer) this.clock.clearTimeout(this.debounceTimer);
    for (const { watcher } of this.watchers) watcher.close();
    this.watchers.length = 0;
    this.projectCheckouts.clear();
    this.observedRoots.clear();
  }

  /** Reconciles mutable Git facts only; never archives missing records. */
  async reconcileGitMetadata(observedRoots?: readonly string[]): Promise<ReconciliationResult> {
    const start = Date.now();
    const changes: ReconciliationChange[] = [];
    const [projects, workspaces] = await Promise.all([
      this.projectRegistry.list(),
      this.workspaceRegistry.listActive(),
    ]);
    const activeProjects = projects.filter((project) => !project.archivedAt);
    const readIdentity = this.createCheckoutReader();
    const projectsToReconcile = observedRoots
      ? await this.projectsForObservedRoots(activeProjects, workspaces, observedRoots, readIdentity)
      : activeProjects;
    const projectIds = new Set(projectsToReconcile.map((project) => project.projectId));
    const workspacesByProject = new Map<string, PersistedWorkspaceRecord[]>();
    const workspaceStates = await mapBounded(
      workspaces.filter(
        (workspace) => !workspace.archivedAt && projectIds.has(workspace.projectId),
      ),
      async (workspace) => ({ workspace, state: await this.inspectDirectory(workspace.cwd) }),
    );
    for (const { workspace, state } of workspaceStates) {
      if (state !== "directory") continue;
      if ((await this.workspaceRegistry.get(workspace.workspaceId))?.archivedAt !== null) continue;
      const siblings = workspacesByProject.get(workspace.projectId) ?? [];
      siblings.push(workspace);
      workspacesByProject.set(workspace.projectId, siblings);
    }
    const projectStates = await mapBounded(projectsToReconcile, async (project) => ({
      project,
      state: await this.inspectDirectory(project.rootPath),
    }));
    await this.reconcileGitMetadataForProjects(
      projectStates.filter(({ state }) => state === "directory").map(({ project }) => project),
      workspacesByProject,
      changes,
      readIdentity,
    );
    if (changes.length > 0) this.onChanges?.(changes);
    return { changesApplied: changes, durationMs: Date.now() - start };
  }

  private async projectsForObservedRoots(
    projects: PersistedProjectRecord[],
    workspaces: PersistedWorkspaceRecord[],
    observedRoots: readonly string[],
    readIdentity: CheckoutIdentityReader,
  ): Promise<PersistedProjectRecord[]> {
    const previousIdentities = observedRoots.map((root) => this.findProjectCheckout(root));
    let scopeUncertain = false;
    const currentIdentities = await mapBounded(observedRoots, async (root) => {
      if (!projects.some((project) => areEquivalentPaths(project.rootPath, root))) return null;
      const state = await this.inspectDirectory(root);
      if (state === "unreadable") scopeUncertain = true;
      if (state !== "directory") return null;
      try {
        return await readIdentity(root);
      } catch {
        // A failed topology read cannot establish which other checkouts are independent.
        scopeUncertain = true;
        return null;
      }
    });
    const identities = [...previousIdentities, ...currentIdentities];
    const commonDirectories = identities.flatMap((identity) =>
      identity?.gitCommonDir ? [identity.gitCommonDir] : [],
    );
    if (scopeUncertain || identities.some(hasUnknownRepository)) return projects;
    const roots = observedRoots.flatMap((root) =>
      checkoutIdentityPaths(root, this.findProjectCheckout(root)?.checkout ?? null),
    );
    for (const identity of currentIdentities) {
      if (identity) roots.push(...checkoutIdentityPaths(identity.checkout.cwd, identity.checkout));
    }
    const affectedWorkspaceProjects = new Set(
      workspaces
        .filter((workspace) => workspaceTouchesRoots(workspace, roots))
        .map((workspace) => workspace.projectId),
    );
    return projects.filter((project) => {
      const previous = this.findProjectCheckout(project.rootPath);
      // New or previously unreachable roots have no established relationship.
      // Read them once rather than assume they are unrelated to this event.
      if (!previous || affectedWorkspaceProjects.has(project.projectId)) return true;
      if (hasUnknownRepository(previous)) return true;
      const previousCommonDirectory = previous.gitCommonDir;
      if (
        previousCommonDirectory &&
        commonDirectories.some((directory) =>
          areEquivalentPaths(directory, previousCommonDirectory),
        )
      )
        return true;
      const relatedPaths = checkoutIdentityPaths(project.rootPath, previous.checkout);
      return roots.some((root) => relatedPaths.some((identity) => pathsTouch(root, identity)));
    });
  }

  private findProjectCheckout(rootPath: string): WorkspaceGitCheckoutIdentity | null {
    for (const [cwd, checkout] of this.projectCheckouts) {
      if (areEquivalentPaths(cwd, rootPath)) return checkout;
    }
    return null;
  }

  async runOnce(): Promise<ReconciliationResult> {
    const start = Date.now();
    const changes: ReconciliationChange[] = [];

    const allProjects = await this.projectRegistry.list();
    const allWorkspaces = await this.workspaceRegistry.listActive();

    const activeProjects = allProjects.filter((p) => !p.archivedAt);
    const activeProjectsById = new Map(
      activeProjects.map((project) => [project.projectId, project]),
    );
    const activeWorkspaces = allWorkspaces.filter((w) => !w.archivedAt);
    const workspaceDirectoryStates = await mapBounded(activeWorkspaces, async (workspace) => ({
      workspace,
      state: await this.inspectDirectory(workspace.cwd),
    }));
    // Read project roots after workspaces: losing a volume can withhold an
    // archive, never turn a workspace's absence into proof of deletion.
    const projectStates = await mapBounded(activeProjects, async (project) => ({
      project,
      state: await this.inspectDirectory(project.rootPath),
    }));
    const reachableProjectIds = new Set(
      projectStates
        .filter(({ state }) => state === "directory")
        .map(({ project }) => project.projectId),
    );

    const workspacesByProject = new Map<string, PersistedWorkspaceRecord[]>();
    for (const { workspace, state } of workspaceDirectoryStates) {
      if (state !== "directory") continue;
      if ((await this.workspaceRegistry.get(workspace.workspaceId))?.archivedAt !== null) continue;
      const list = workspacesByProject.get(workspace.projectId) ?? [];
      list.push(workspace);
      workspacesByProject.set(workspace.projectId, list);
    }

    // 1. Archive workspaces whose directories no longer exist, but only when the
    //    project they belong to is still reachable. A missing project root means the
    //    whole location is unavailable - an unmounted volume, an offline share, a disk
    //    that has not appeared yet - and absence there proves nothing about the
    //    workspace. Projects already persist through that; their workspaces do too.
    const missingWorkspaces = workspaceDirectoryStates
      .filter(
        ({ workspace, state }) =>
          state === "missing" && reachableProjectIds.has(workspace.projectId),
      )
      .map(({ workspace }) => workspace);
    await mapBounded(missingWorkspaces, async (workspace) => {
      const current = await this.workspaceRegistry.get(workspace.workspaceId);
      const project = await this.projectRegistry.get(workspace.projectId);
      if (
        !current ||
        current.archivedAt ||
        current.cwd !== workspace.cwd ||
        current.projectId !== workspace.projectId ||
        !project ||
        project.archivedAt ||
        project.rootPath !== activeProjectsById.get(project.projectId)?.rootPath
      )
        return;
      const timestamp = new Date().toISOString();
      if (!(await this.workspaceRegistry.archive(workspace.workspaceId, timestamp))) return;
      await this.onWorkspaceArchived?.(workspace.workspaceId);
      changes.push({
        kind: "workspace_archived",
        workspaceId: workspace.workspaceId,
        directory: workspace.cwd,
        reason: "directory_missing",
      });
    });

    // 2. Reconcile mutable git metadata without changing identity or membership.
    //    Projects persist until explicitly removed, even when they currently have
    //    zero active workspaces, so they still reconcile their own metadata.
    await this.reconcileGitMetadataForProjects(
      activeProjects.filter((project) => reachableProjectIds.has(project.projectId)),
      workspacesByProject,
      changes,
      this.createCheckoutReader(),
    );

    if (changes.length > 0 && this.onChanges) {
      this.onChanges(changes);
    }

    const result = { changesApplied: changes, durationMs: Date.now() - start };
    if (changes.length > 0) {
      this.logger.info(
        { changeCount: changes.length, durationMs: result.durationMs, changes },
        "Workspace reconciliation applied changes",
      );
    }
    return result;
  }

  /** Runs the boot-time convergence path and publishes every affected workspace. */
  async reconcileNow(): Promise<void> {
    await this.reconcileObservedGitMetadata("full");
  }

  private async reconcileGitMetadataForProjects(
    projectsToReconcile: PersistedProjectRecord[],
    workspacesByProject: Map<string, PersistedWorkspaceRecord[]>,
    changes: ReconciliationChange[],
    readIdentity: CheckoutIdentityReader,
  ): Promise<void> {
    const readCheckout = async (cwd: string) => (await readIdentity(cwd)).checkout;
    const roots: Array<{ rootPath: string; projects: PersistedProjectRecord[] }> = [];
    for (const project of projectsToReconcile) {
      const root = roots.find((candidate) =>
        areEquivalentPaths(candidate.rootPath, project.rootPath),
      );
      if (root) root.projects.push(project);
      else roots.push({ rootPath: project.rootPath, projects: [project] });
    }
    await Promise.all(
      roots.map(async ({ rootPath, projects }) => {
        try {
          const identity = await readIdentity(rootPath);
          const rootGit = identity.checkout;
          if (!this.disposed) this.projectCheckouts.set(rootPath, identity);
          await Promise.all(
            projects.map((project) =>
              this.reconcileProject({
                project,
                siblings: workspacesByProject.get(project.projectId) ?? [],
                currentGit: rootGit,
                readCheckout,
                changes,
              }),
            ),
          );
        } catch (error) {
          this.logger.warn(
            { err: error, rootPath },
            "Skipped workspace reconciliation after Git read failed",
          );
        }
      }),
    );
  }

  private async reconcileProject(input: ProjectReconciliationInput): Promise<void> {
    const { siblings, currentGit, readCheckout, changes } = input;
    const workspaceCheckouts = await Promise.all(
      siblings.map(async (workspace) => {
        const current = await this.workspaceRegistry.get(workspace.workspaceId);
        if (!current || !isStillReconcilable(current, workspace)) return null;
        return { workspace: current, checkout: await readCheckout(current.cwd) };
      }),
    );
    const project = await this.projectRegistry.get(input.project.projectId);
    if (!project || project.archivedAt || project.rootPath !== input.project.rootPath) return;
    const projectUpdates: Partial<Pick<PersistedProjectRecord, "kind" | "projectKey">> = {};
    const mappedKind = deriveProjectKind(currentGit);
    const projectKey = deriveProjectKey({
      rootPath: project.rootPath,
      remoteUrl: currentGit.remoteUrl,
      worktreeRoot: currentGit.worktreeRoot,
      mainRepoRoot: currentGit.mainRepoRoot,
      serverId: this.serverId,
    });

    if (project.kind !== mappedKind) {
      projectUpdates.kind = mappedKind;
    }
    if (project.projectKey !== projectKey) {
      projectUpdates.projectKey = projectKey;
    }

    if (Object.keys(projectUpdates).length > 0) {
      const timestamp = new Date().toISOString();
      let applied = false;
      await this.projectRegistry.update(project.projectId, (current) => {
        if (current.archivedAt || current.rootPath !== project.rootPath) return current;
        applied = true;
        return { ...current, ...projectUpdates, updatedAt: timestamp };
      });
      if (applied)
        changes.push({
          kind: "project_updated",
          projectId: project.projectId,
          directory: project.rootPath,
          fields: projectUpdates,
        });
    }

    await Promise.all(
      workspaceCheckouts.map(async (entry) => {
        if (!entry) return;
        const { workspace, checkout: wsGit } = entry;
        const timestamp = new Date().toISOString();
        if (!reconcileWorkspacePlacement({ workspace, checkout: wsGit, updatedAt: timestamp }))
          return;
        let fields: Partial<MutableWorkspacePlacement> | null = null;
        await this.workspaceRegistry.update(workspace.workspaceId, (current) => {
          // Archive removes a worktree only after archiving its record, so a read
          // that raced the archive may have seen the directory mid-deletion.
          if (!isStillReconcilable(current, workspace)) return current;
          const update = reconcileWorkspacePlacement({
            workspace: current,
            checkout: wsGit,
            updatedAt: timestamp,
          });
          if (!update) return current;
          fields = update.fields;
          return { ...current, ...fields, updatedAt: timestamp };
        });
        if (!fields) return;
        changes.push({
          kind: "workspace_updated",
          workspaceId: workspace.workspaceId,
          directory: workspace.cwd,
          fields,
        });
      }),
    );
  }

  private async syncProjectRootWatches(): Promise<void> {
    if (this.disposed) return;
    const projects = await this.projectRegistry.list();
    if (this.disposed) return;
    const activeProjects = projects.filter((project) => !project.archivedAt);
    for (const rootPath of this.projectCheckouts.keys()) {
      if (!activeProjects.some((project) => areEquivalentPaths(project.rootPath, rootPath))) {
        this.projectCheckouts.delete(rootPath);
      }
    }

    for (let index = this.watchers.length - 1; index >= 0; index -= 1) {
      const target = this.watchers[index]!;
      const stillActive = activeProjects.some((project) =>
        areEquivalentPaths(project.rootPath, target.rootPath),
      );
      if (stillActive) continue;
      target.watcher.close();
      this.watchers.splice(index, 1);
    }

    for (const project of activeProjects) {
      const alreadyWatching = this.watchers.some((target) =>
        areEquivalentPaths(target.rootPath, project.rootPath),
      );
      if (alreadyWatching) continue;
      try {
        let watcher: ProjectRootWatcher;
        watcher = this.watchProjectRoot(
          project.rootPath,
          { recursive: false },
          (_event, filename) => {
            if (filename === null || filename.toString() === ".git") {
              this.scheduleObservedReconciliation(project.rootPath);
            }
          },
          (error) => {
            watcher.close();
            const index = this.watchers.findIndex((target) => target.watcher === watcher);
            if (index >= 0) this.watchers.splice(index, 1);
            this.logger.warn(
              { err: error, rootPath: project.rootPath },
              "Project root watch failed",
            );
          },
        );
        this.watchers.push({ rootPath: project.rootPath, watcher });
      } catch (error) {
        // The periodic reconciliation is the convergence path for roots that
        // are temporarily missing or unwatchable.
        this.logger.debug(
          { err: error, rootPath: project.rootPath },
          "Project root is not watchable yet",
        );
      }
    }
  }

  private scheduleObservedReconciliation(rootPath: string): void {
    if (this.disposed) return;
    this.observedRoots.add(rootPath);
    if (this.debounceTimer) return;
    this.debounceTimer = this.clock.setTimeout(() => {
      this.debounceTimer = null;
      return this.reconcileObservedGitMetadata();
    }, this.debounceMs);
  }

  private async reconcileObservedGitMetadata(
    mode: "metadata" | "full" = "metadata",
  ): Promise<void> {
    if (this.disposed) return;
    if (this.reconciling) {
      if (mode === "full" || this.reconcileQueuedMode === null) {
        this.reconcileQueuedMode = mode;
      }
      return;
    }
    this.reconciling = true;
    const observedRoots = [...this.observedRoots];
    this.observedRoots.clear();
    try {
      await this.syncProjectRootWatches();
      const result =
        mode === "full" ? await this.runOnce() : await this.reconcileGitMetadata(observedRoots);
      const workspaceIds = new Set<string>();
      const projectIds = new Set<string>();
      for (const change of result.changesApplied) {
        if (change.kind === "workspace_updated" || change.kind === "workspace_archived") {
          workspaceIds.add(change.workspaceId);
        }
        if (change.kind === "project_updated") projectIds.add(change.projectId);
      }
      if (projectIds.size > 0) {
        const workspaces = await this.workspaceRegistry.listActive();
        for (const workspaceId of workspaceIdsForProjects(workspaces, projectIds)) {
          workspaceIds.add(workspaceId);
        }
      }
      if (!this.disposed && workspaceIds.size > 0) {
        await this.onWorkspacesChanged?.(Array.from(workspaceIds));
      }
    } catch (error) {
      if (!this.disposed) {
        this.logger.warn({ err: error }, "Workspace reconciliation failed");
      }
    } finally {
      this.reconciling = false;
      if (this.reconcileQueuedMode) {
        const queuedMode = this.reconcileQueuedMode;
        this.reconcileQueuedMode = null;
        void this.reconcileObservedGitMetadata(queuedMode);
      }
    }
  }

  private createCheckoutReader(): CheckoutIdentityReader {
    const reads: CachedCheckoutRead[] = [];
    const limit = pLimit(CHECKOUT_READ_CONCURRENCY);
    return (cwd) => {
      const existing = reads.find((read) => areEquivalentPaths(read.cwd, cwd));
      if (existing) return existing.identity;
      const identity = limit(() => this.readCheckout(cwd));
      reads.push({ cwd, identity });
      return identity;
    };
  }

  private async readCheckout(cwd: string): Promise<WorkspaceGitCheckoutIdentity> {
    if (!this.workspaceGitService) {
      return {
        checkout: {
          cwd,
          isGit: false,
          currentBranch: null,
          remoteUrl: null,
          worktreeRoot: null,
          isPaseoOwnedWorktree: false,
          mainRepoRoot: null,
        },
        gitCommonDir: null,
      };
    }
    // Reconciliation converges in the background; it must not queue ahead of
    // Git work a user is waiting for.
    return this.workspaceGitService.getCheckoutIdentity(cwd, { priority: "background" });
  }

  private wakeInspectionWaiters(): void {
    for (const wake of this.inspectionWaiters) wake();
    this.inspectionWaiters.clear();
  }

  private async inspectDirectory(targetPath: string): Promise<DirectoryState> {
    // A healthy in-flight inspection owns capacity temporarily. Wait for it;
    // only unresolved operations that have all timed out justify skipping paths.
    while (
      !this.disposed &&
      !this.pendingInspections.has(targetPath) &&
      this.pendingInspections.size >= INSPECTION_CONCURRENCY
    ) {
      if (this.timedOutPaths.size === INSPECTION_CONCURRENCY) return "unreadable";
      await new Promise<void>((resolve) => this.inspectionWaiters.add(resolve));
    }
    if (this.disposed) return "unreadable";
    let pending = this.pendingInspections.get(targetPath);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => this.directoryInspection(targetPath))
        .catch((error) => {
          if (isMissingPathError(error)) return "missing" as const;
          this.logger.warn(
            { err: error, targetPath },
            "Skipped workspace reconciliation after directory inspection failed",
          );
          return "unreadable" as const;
        })
        .finally(() => {
          this.pendingInspections.delete(targetPath);
          this.timedOutPaths.delete(targetPath);
          this.wakeInspectionWaiters();
          if (this.inspectionSaturated && this.timedOutPaths.size === 0) {
            this.inspectionSaturated = false;
            this.logger.info(
              {},
              "Timed-out workspace directory inspections drained; reconciliation capacity restored",
            );
          }
        });
      this.pendingInspections.set(targetPath, pending);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<DirectoryState>((resolve) => {
          timer = setTimeout(() => {
            this.timedOutPaths.add(targetPath);
            this.wakeInspectionWaiters();
            if (!this.inspectionSaturated && this.timedOutPaths.size === INSPECTION_CONCURRENCY) {
              this.inspectionSaturated = true;
              this.logger.warn(
                { paths: [...this.timedOutPaths] },
                "Workspace directory inspection saturated; preserving uninspected workspaces",
              );
            }
            this.logger.warn(
              { targetPath },
              "Skipped workspace reconciliation after directory inspection timed out",
            );
            resolve("unreadable");
          }, this.inspectionTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

function hasUnknownRepository(identity: WorkspaceGitCheckoutIdentity | null): boolean {
  return identity?.checkout.isGit === true && identity.gitCommonDir === null;
}

function checkoutIdentityPaths(
  rootPath: string,
  checkout: ProjectCheckoutLitePayload | null,
): string[] {
  const paths = [rootPath];
  if (checkout?.worktreeRoot) paths.push(checkout.worktreeRoot);
  if (checkout?.mainRepoRoot) paths.push(checkout.mainRepoRoot);
  return paths;
}

function pathsTouch(left: string, right: string): boolean {
  return isPathInsideRoot(left, right) || isPathInsideRoot(right, left);
}

function workspaceTouchesRoots(
  workspace: PersistedWorkspaceRecord,
  roots: readonly string[],
): boolean {
  const paths = [workspace.cwd];
  if (workspace.worktreeRoot) paths.push(workspace.worktreeRoot);
  if (workspace.mainRepoRoot) paths.push(workspace.mainRepoRoot);
  return roots.some((root) => paths.some((path) => pathsTouch(root, path)));
}

function isMissingPathError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "ENOENT" || error.code === "ENOTDIR";
}

// Two workers bound admission; yielding also bounds passes whose adapters settle
// immediately (including unavailable paths after both IO slots time out).
async function mapBounded<T, R>(items: readonly T[], visit: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(INSPECTION_CONCURRENCY, items.length) }, async () => {
      let count = 0;
      while (next < items.length) {
        const index = next++;
        results[index] = await visit(items[index]!);
        if (++count % 32 === 0) await yieldToLoop();
      }
    }),
  );
  return results;
}

/** An archived record keeps the placement its restore depends on. */
function isStillReconcilable(
  current: PersistedWorkspaceRecord,
  scanned: PersistedWorkspaceRecord,
): boolean {
  return (
    !current.archivedAt && current.cwd === scanned.cwd && current.projectId === scanned.projectId
  );
}

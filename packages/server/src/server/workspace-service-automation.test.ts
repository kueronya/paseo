import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PaseoConfig } from "@getpaseo/protocol/paseo-config-schema";
import type { WorkspaceScriptPayload } from "@getpaseo/protocol/messages";
import { createTestLogger } from "../test-utils/test-logger.js";
import {
  FileBackedWorkspaceRegistry,
  createPersistedWorkspaceRecord,
} from "./workspace-registry.js";
import { WorkspaceServiceAutomation } from "./workspace-service-automation.js";

describe("workspace service automation", () => {
  let directory: string;
  let registry: FileBackedWorkspaceRegistry;
  let config: PaseoConfig;
  let script: WorkspaceScriptPayload;
  let launches: string[];
  let now: number;
  const logger = createTestLogger();
  const agent = { id: "first", workspaceId: "workspace", labels: {} };
  const createAutomation = () =>
    new WorkspaceServiceAutomation({
      registry,
      logger,
      readConfig: async () => config,
      listScripts: async () => [script],
      launch: async ({ scriptName }) => {
        launches.push(scriptName);
        script.lifecycle = "running";
      },
      now: () => now,
    });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "paseo-service-automation-"));
    registry = new FileBackedWorkspaceRegistry(join(directory, "workspaces.json"), logger);
    await registry.initialize();
    await registry.upsert(
      createPersistedWorkspaceRecord({
        workspaceId: "workspace",
        projectId: "project",
        cwd: directory,
        kind: "worktree",
        displayName: "Feature",
        createdAt: "2026-10-20T10:00:00Z",
        updatedAt: "2026-10-20T10:00:00Z",
      }),
    );
    config = {
      scripts: { payload: { type: "service", command: "npm run dev", startOn: "workspace-ready" } },
    };
    script = {
      scriptName: "payload",
      type: "service",
      hostname: "payload.localhost",
      port: 3000,
      proxyUrl: "http://payload.localhost:6768",
      lifecycle: "stopped",
      health: "healthy",
      exitCode: null,
      terminalId: "terminal",
      links: [{ label: "Admin", path: "/admin", openOn: "first-agent-completed" }],
    };
    config.scripts!.payload.links = script.links;
    launches = [];
    now = 1000;
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("starts only after successful setup and leaves a manually stopped service stopped", async () => {
    const automation = createAutomation();
    await automation.setupStatus("workspace", "running");
    await automation.setupStatus("workspace", "failed");
    await automation.reconcile("workspace");
    expect(launches).toEqual([]);
    await automation.setupStatus("workspace", "completed");
    await automation.setupStatus("workspace", "completed");
    script.lifecycle = "stopped";
    await automation.reconcile("workspace");
    expect(launches).toEqual(["payload"]);
  });

  it("supports first-agent-completed startup and remembers completion before setup finishes", async () => {
    config.scripts!.payload.startOn = "first-agent-completed";
    const automation = createAutomation();
    await automation.observeAgent(agent);
    await automation.observeAgent(agent, true);
    expect(launches).toEqual([]);
    await automation.setupStatus("workspace", "completed");
    expect(launches).toEqual(["payload"]);
  });

  it("ignores subagents, internal helpers, and completion of a later root agent", async () => {
    const automation = createAutomation();
    await automation.setupStatus("workspace", "completed");
    await automation.observeAgent({ ...agent, id: "helper", internal: true }, true);
    await automation.observeAgent(
      { ...agent, id: "child", labels: { "paseo.parent-agent-id": "first" } },
      true,
    );
    await automation.observeAgent(agent);
    await automation.observeAgent({ ...agent, id: "second" }, true);
    expect(await automation.pendingLinks()).toEqual([]);
    await automation.observeAgent(agent, true);
    expect((await automation.pendingLinks()).map((link) => link.path)).toEqual(["/admin"]);
  });

  it("keeps omitted triggers manual and waits for a healthy service before delivering links", async () => {
    delete config.scripts!.payload.startOn;
    const automation = createAutomation();
    await automation.setupStatus("workspace", "completed");
    await automation.observeAgent(agent, true);
    expect(launches).toEqual([]);
    script.lifecycle = "running";
    script.health = null;
    expect(await automation.pendingLinks()).toEqual([]);
    script.health = "unhealthy";
    expect(await automation.pendingLinks()).toEqual([]);
    script.health = "healthy";
    expect((await automation.pendingLinks()).map((link) => link.path)).toEqual(["/admin"]);
    delete script.links![0].openOn;
    expect(await automation.pendingLinks()).toEqual([]);
  });

  it("delivers workspace-ready links independently from service startup", async () => {
    delete config.scripts!.payload.startOn;
    script.lifecycle = "running";
    script.links![0].openOn = "workspace-ready";
    const automation = createAutomation();
    await automation.setupStatus("workspace", "completed");
    expect((await automation.pendingLinks()).map((link) => link.path)).toEqual(["/admin"]);
    expect(launches).toEqual([]);
  });

  it("reuses a service that was manually started before its automatic trigger", async () => {
    script.lifecycle = "running";
    const automation = createAutomation();
    await automation.setupStatus("workspace", "completed");
    expect(launches).toEqual([]);
    expect(script.terminalId).toBe("terminal");
  });

  it("resumes configured services from durable readiness after a daemon restart", async () => {
    await createAutomation().setupStatus("workspace", "completed");
    expect(launches).toEqual(["payload"]);
    script.lifecycle = "stopped";
    registry = new FileBackedWorkspaceRegistry(join(directory, "workspaces.json"), logger);
    await registry.initialize();
    await createAutomation().restore();
    expect(launches).toEqual(["payload", "payload"]);
  });

  it("persists pending and completed links across daemon restarts and arbitrates client claims", async () => {
    let automation = createAutomation();
    await automation.setupStatus("workspace", "completed");
    await automation.observeAgent(agent, true);
    registry = new FileBackedWorkspaceRegistry(join(directory, "workspaces.json"), logger);
    await registry.initialize();
    automation = createAutomation();
    const [link] = await automation.pendingLinks();
    const claim = { workspaceId: "workspace", key: link.key, token: "desktop-a" };
    const competing = await Promise.all([
      automation.updateLink({ ...claim, action: "claim" }),
      automation.updateLink({ ...claim, token: "desktop-b", action: "claim" }),
    ]);
    expect(competing).toEqual([true, false]);
    expect(await automation.updateLink({ ...claim, token: "desktop-b", action: "complete" })).toBe(
      false,
    );
    expect(await automation.updateLink({ ...claim, action: "complete" })).toBe(true);
    registry = new FileBackedWorkspaceRegistry(join(directory, "workspaces.json"), logger);
    await registry.initialize();
    expect(await createAutomation().pendingLinks()).toEqual([]);
  });

  it("retries failed deliveries and recovers a disconnected client's expired claim", async () => {
    const automation = createAutomation();
    await automation.setupStatus("workspace", "completed");
    await automation.observeAgent(agent, true);
    const [link] = await automation.pendingLinks();
    const claim = { workspaceId: "workspace", key: link.key, token: "desktop" };
    await automation.updateLink({ ...claim, action: "claim" });
    expect(await automation.pendingLinks()).toEqual([]);
    await automation.updateLink({ ...claim, action: "release" });
    expect((await automation.pendingLinks()).map((entry) => entry.key)).toEqual([link.key]);
    await automation.updateLink({ ...claim, action: "claim" });
    now += 120_001;
    expect((await automation.pendingLinks()).map((entry) => entry.key)).toEqual([link.key]);
  });

  it("does not start services or open links for archived or untrusted workspaces", async () => {
    const automation = createAutomation();
    await registry.update("workspace", (record) => ({
      ...record,
      untrustedSource: {
        kind: "change_request",
        forge: "github",
        number: 123,
        headRepository: "outside/repo",
      },
    }));
    await automation.setupStatus("workspace", "completed");
    await automation.observeAgent(agent, true);
    expect(launches).toEqual([]);
    expect(await automation.pendingLinks()).toEqual([]);
    await registry.archive("workspace", "2026-10-20T12:00:00Z");
    await automation.restore();
    expect(launches).toEqual([]);
  });
});

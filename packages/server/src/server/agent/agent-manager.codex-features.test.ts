import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import type { AgentClient, AgentPersistenceHandle, AgentSessionConfig } from "./agent-sdk-types.js";
import {
  CodexAppServerAgentClient,
  CodexAppServerAgentSession,
} from "./providers/codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  type FakeCodexAppServerHandler,
} from "./providers/codex/test-utils/fake-app-server.js";
import { wrapSessionProvider } from "./provider-registry.js";

interface HarnessOptions {
  provider?: string;
  modelListHandler?: FakeCodexAppServerHandler;
}

async function createHarness(
  model: string | undefined,
  { provider = "codex", modelListHandler }: HarnessOptions = {},
) {
  const cwd = await mkdtemp(path.join(tmpdir(), "codex-feature-persistence-"));
  const logger = createTestLogger();
  const storage = new AgentStorage(path.join(cwd, "agents"), logger);
  const servers: ReturnType<typeof createFakeCodexAppServer>[] = [];
  const sessions: CodexAppServerAgentSession[] = [];
  let catalogReads = 0;

  async function createSession(config: AgentSessionConfig, handle: AgentPersistenceHandle | null) {
    const server = createFakeCodexAppServer({
      "config/read": () => ({
        config: { model: "gpt-6-astra", model_reasoning_effort: "high" },
      }),
      "collaborationMode/list": () => ({
        data: [
          { name: "Code", mode: "code" },
          { name: "Plan", mode: "plan" },
        ],
      }),
      "model/list":
        modelListHandler ??
        (() => ({
          data: [
            { id: "gpt-6-astra", additionalSpeedTiers: ["fast"] },
            { id: "gpt-5.4-mini", additionalSpeedTiers: [] },
          ],
        })),
    });
    const session = new CodexAppServerAgentSession(
      { ...config, provider: "codex" },
      handle,
      logger,
      async () => server.child,
    );
    servers.push(server);
    sessions.push(session);
    await session.connect();
    return provider === "codex" ? session : wrapSessionProvider(provider, session);
  }

  const client: AgentClient = {
    provider,
    capabilities: new CodexAppServerAgentClient(logger).capabilities,
    isAvailable: async () => true,
    fetchCatalog: async () => {
      catalogReads += 1;
      const models = catalogReads === 1 ? [] : [{ provider, id: "gpt-6-astra", isDefault: true }];
      return { models, modes: [] };
    },
    createSession: (config) => createSession(config, null),
    resumeSession: (handle, config) => createSession({ provider, cwd, ...config }, handle),
  };
  const manager = new AgentManager({
    clients: { [provider]: client },
    registry: storage,
    logger,
    paseoToolsEnabled: false,
  });
  onTestFinished(async () => {
    for (const session of sessions) await session.close();
    await manager.flush();
    for (const server of servers) server.assertNoErrors();
    await rm(cwd, { recursive: true, force: true });
  });
  const agent = await manager.createAgent(
    {
      provider,
      cwd,
      model,
      thinkingOptionId: "high",
      modeId: "auto",
      featureValues: { fast_mode: true, plan_mode: true },
    },
    undefined,
    { workspaceId: undefined },
  );
  return { manager, storage, agent, servers, logger, cwd };
}

test.each([
  {
    name: "catalog errors",
    response: { __jsonRpcError: { code: -32603, message: "Catalog unavailable" } },
  },
  { name: "missing catalog entries", response: { data: [] } },
  { name: "missing speed metadata", response: { data: [{ id: "gpt-6-astra" }] } },
])(
  "preserves requested Fast through $name, model reselection, and recovery",
  async ({ response }) => {
    let catalogResponse: unknown = response;
    const { manager, storage, agent, servers } = await createHarness("gpt-6-astra", {
      modelListHandler: () => catalogResponse,
    });

    expect(agent.features?.map((feature) => feature.id)).toEqual(["plan_mode"]);
    expect((await storage.get(agent.id))?.config?.featureValues).toEqual({
      fast_mode: true,
      plan_mode: true,
    });
    await expect(servers[0].waitForRequest("thread/start")).resolves.toMatchObject({
      serviceTier: null,
    });

    await manager.setAgentModel(agent.id, "gpt-6-astra");
    await manager.flush();
    expect((await storage.get(agent.id))?.config?.featureValues).toEqual({
      fast_mode: true,
      plan_mode: true,
    });

    catalogResponse = { data: [{ id: "gpt-6-astra", serviceTiers: [{ id: "priority" }] }] };
    const reloaded = await manager.reloadAgentSession(agent.id);
    expect(reloaded.features).toContainEqual(
      expect.objectContaining({ id: "fast_mode", value: true }),
    );
    expect((await storage.get(agent.id))?.config?.featureValues).toEqual({
      fast_mode: true,
      plan_mode: true,
    });
    if (!reloaded.session) throw new Error("Expected a live reloaded session");
    await reloaded.session.startTurn("hello after catalog recovery");
    await expect(servers[1].waitForTurnStart()).resolves.toMatchObject({ serviceTier: "fast" });
  },
);

test("preserves Fast while resolving the configured default and reloading", async () => {
  const { manager, storage, agent, servers } = await createHarness(undefined);

  expect(agent.features).toContainEqual(expect.objectContaining({ id: "fast_mode", value: true }));
  expect((await storage.get(agent.id))?.config?.featureValues).toEqual({
    fast_mode: true,
    plan_mode: true,
  });
  const reloaded = await manager.reloadAgentSession(agent.id);
  expect(reloaded.features).toContainEqual(
    expect.objectContaining({ id: "fast_mode", value: true }),
  );
  expect((await storage.get(agent.id))?.config?.featureValues).toEqual({
    fast_mode: true,
    plan_mode: true,
  });
  if (!reloaded.session) throw new Error("Expected a live reloaded session");
  await reloaded.session.startTurn("hello with the configured default");
  await expect(servers[1].waitForTurnStart()).resolves.toMatchObject({
    model: "gpt-6-astra",
    serviceTier: "fast",
  });
});

test.each(["codex", "custom-codex"])(
  "persists %s fast mode resets across model switches and session reload",
  async (provider) => {
    const { manager, storage, agent, servers } = await createHarness("gpt-6-astra", { provider });

    await manager.setAgentModel(agent.id, "gpt-5.4-mini");
    await manager.flush();
    expect((await storage.get(agent.id))?.config?.featureValues).toEqual({
      fast_mode: false,
      plan_mode: true,
    });

    await manager.setAgentModel(agent.id, "gpt-6-astra");
    const reloaded = await manager.reloadAgentSession(agent.id);
    expect(reloaded.features).toEqual([
      expect.objectContaining({ id: "fast_mode", value: false }),
      expect.objectContaining({ id: "plan_mode", value: true }),
    ]);
    expect((await storage.get(agent.id))?.config?.featureValues).toEqual({
      fast_mode: false,
      plan_mode: true,
    });
    expect(servers).toHaveLength(2);
    if (!reloaded.session) throw new Error("Expected a live reloaded session");
    await reloaded.session.startTurn("hello after reload");
    await expect(servers[1].waitForTurnStart()).resolves.toMatchObject({ serviceTier: null });
  },
);

test("persists catalog-rejected fast mode before restoring an agent from disk", async () => {
  const { manager, storage, agent, servers, logger, cwd } = await createHarness("gpt-5.4-mini");

  expect(agent.features).toEqual([expect.objectContaining({ id: "plan_mode", value: true })]);
  expect((await storage.get(agent.id))?.config?.featureValues).toEqual({
    fast_mode: false,
    plan_mode: true,
  });
  await manager.setAgentModel(agent.id, "gpt-6-astra");
  await manager.closeAgent(agent.id);
  await manager.flush();

  const restored = await ensureAgentLoaded(agent.id, {
    agentManager: manager,
    agentStorage: new AgentStorage(path.join(cwd, "agents"), logger),
    logger,
  });
  expect(restored.config.featureValues).toEqual({ fast_mode: false, plan_mode: true });
  expect(restored.features).toEqual([
    expect.objectContaining({ id: "fast_mode", value: false }),
    expect.objectContaining({ id: "plan_mode", value: true }),
  ]);
  expect(servers).toHaveLength(2);
  if (!restored.session) throw new Error("Expected a live restored session");
  await restored.session.startTurn("hello after restoring");
  await expect(servers[1].waitForTurnStart()).resolves.toMatchObject({ serviceTier: null });
});

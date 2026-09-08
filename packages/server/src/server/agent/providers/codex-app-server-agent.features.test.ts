import pino from "pino";
import { describe, expect, onTestFinished, test } from "vitest";

import type { AgentSession, AgentSessionConfig } from "../agent-sdk-types.js";
import { CodexAppServerAgentSession } from "./codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  type FakeCodexAppServer,
  type FakeCodexAppServerHandler,
} from "./codex/test-utils/fake-app-server.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { withTimeout } from "../../../utils/promise-timeout.js";

const CODEX_PROVIDER = "codex";

interface CollaborationModeRecord {
  name: string;
  mode?: string | null;
  model?: string | null;
  reasoning_effort?: string | null;
  developer_instructions?: string | null;
}

const TEST_COLLABORATION_MODES: CollaborationModeRecord[] = [
  {
    name: "Code",
    mode: "code",
    developer_instructions: "Built-in code mode",
  },
  {
    name: "Plan",
    mode: "plan",
    developer_instructions: "Built-in plan mode",
  },
];

type CodexFeaturesTestSession = AgentSession;

interface SessionHarnessOptions {
  logger?: pino.Logger;
  appServerHandlers?: Record<string, FakeCodexAppServerHandler>;
  resumeHandle?: { sessionId: string };
}

interface CapturedLogEntry {
  level?: number;
  msg?: string;
  [key: string]: unknown;
}

function createCapturedLogger(): { logger: pino.Logger; entries: CapturedLogEntry[] } {
  const entries: CapturedLogEntry[] = [];
  const logger = pino(
    { level: "debug" },
    {
      write(line: string) {
        entries.push(JSON.parse(line) as CapturedLogEntry);
      },
    },
  );
  return { logger, entries };
}

function createConfig(overrides: Partial<AgentSessionConfig> = {}): AgentSessionConfig {
  return {
    provider: CODEX_PROVIDER,
    cwd: "/tmp/codex-fast-mode-test",
    modeId: "auto",
    model: "gpt-5.4",
    ...overrides,
  };
}

function createSessionHarness(
  configOverrides: Partial<AgentSessionConfig> = {},
  options: SessionHarnessOptions = {},
): {
  session: CodexFeaturesTestSession;
  appServer: FakeCodexAppServer;
} {
  const config = createConfig(configOverrides);
  const appServer = createFakeCodexAppServer({
    "collaborationMode/list": () => ({ data: TEST_COLLABORATION_MODES }),
    ...options.appServerHandlers,
  });
  const session = new CodexAppServerAgentSession(
    { ...config, provider: CODEX_PROVIDER },
    options.resumeHandle ?? null,
    options.logger ?? createTestLogger(),
    async () => appServer.child,
  ) as CodexFeaturesTestSession;
  onTestFinished(async () => {
    await session.close();
    appServer.assertNoErrors();
  });
  return { session, appServer };
}

async function createConnectedSession(
  configOverrides: Partial<AgentSessionConfig> = {},
  options: SessionHarnessOptions = {},
): Promise<{
  session: CodexFeaturesTestSession;
  appServer: FakeCodexAppServer;
}> {
  const harness = createSessionHarness(configOverrides, options);
  await harness.session.connect();
  harness.appServer.assertNoErrors();
  return harness;
}

describe("Codex app-server provider features", () => {
  test.each([
    {
      action: "turning Fast off",
      disable: async (session: AgentSession) => session.setFeature?.("fast_mode", false),
    },
    {
      action: "switching through an unsupported model",
      disable: async (session: AgentSession) => {
        await session.setModel("gpt-5.4-mini");
        await session.setModel("gpt-6-astra");
      },
    },
  ])("clears native priority after a completed Fast turn and $action", async ({ disable }) => {
    const turns: unknown[] = [];
    const { session, appServer } = await createConnectedSession(
      { model: "gpt-6-astra", thinkingOptionId: "high", featureValues: { fast_mode: true } },
      {
        appServerHandlers: {
          "model/list": () => ({
            data: [
              { id: "gpt-6-astra", serviceTiers: [{ id: "priority" }] },
              { id: "gpt-5.4-mini", serviceTiers: [] },
            ],
          }),
          "turn/start": (params) => {
            turns.push(params);
            return {};
          },
        },
      },
    );

    await session.startTurn("first turn with Fast");
    appServer.completeTurn();
    await disable(session);
    await session.startTurn("second turn without Fast");
    expect(turns).toEqual([
      expect.objectContaining({ serviceTier: "fast" }),
      expect.objectContaining({ serviceTier: null }),
    ]);
    expect(session.featureValues).toEqual({ fast_mode: false });
  });

  test("clears a resumed native tier when the catalog rejects restored Fast", async () => {
    const { session, appServer } = await createConnectedSession(
      { model: "gpt-5.4-mini", thinkingOptionId: "high", featureValues: { fast_mode: true } },
      {
        resumeHandle: { sessionId: "thread-1" },
        appServerHandlers: {
          "model/list": () => ({ data: [{ id: "gpt-5.4-mini", serviceTiers: [] }] }),
        },
      },
    );

    await expect(appServer.waitForRequest("thread/resume")).resolves.toMatchObject({
      serviceTier: null,
    });
    await session.startTurn("hello after resume");
    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: null });
    expect(session.featureValues).toEqual({ fast_mode: false });
  });

  test.each([true, false])(
    "resolves restored Fast after resume (supported: %s)",
    async (supported) => {
      const { session, appServer } = await createConnectedSession(
        { model: undefined, thinkingOptionId: "high", featureValues: { fast_mode: true } },
        {
          resumeHandle: { sessionId: "thread-1" },
          appServerHandlers: {
            "model/list": () => ({
              data: [{ id: "gpt-6-astra", serviceTiers: supported ? [{ id: "priority" }] : [] }],
            }),
            "thread/resume": () => ({ model: "gpt-6-astra" }),
          },
        },
      );

      expect(session.features?.find((feature) => feature.id === "fast_mode")?.value).toBe(
        supported ? true : undefined,
      );
      expect(session.featureValues).toEqual({ fast_mode: supported });
      await session.startTurn("hello after default-model resume");
      await expect(appServer.waitForTurnStart()).resolves.toMatchObject({
        model: "gpt-6-astra",
        serviceTier: supported ? "fast" : null,
      });
    },
  );

  test.each([
    { supported: true, enabled: true },
    { supported: true, enabled: false },
    { supported: false, enabled: true },
  ])("resolves the default before starting a thread: %j", async ({ supported, enabled }) => {
    const { session, appServer } = await createConnectedSession(
      { model: undefined, thinkingOptionId: "high", featureValues: { fast_mode: enabled } },
      {
        appServerHandlers: {
          "config/read": () => ({ config: { model: "gpt-6-astra" } }),
          "model/list": () => ({
            data: [{ id: "gpt-6-astra", serviceTiers: supported ? [{ id: "priority" }] : [] }],
          }),
        },
      },
    );

    await session.getRuntimeInfo();
    expect(session.featureValues).toEqual({ fast_mode: supported && enabled });
    await expect(appServer.waitForRequest("thread/start")).resolves.toMatchObject({
      model: "gpt-6-astra",
      serviceTier: supported && enabled ? "fast" : null,
    });
    await session.startTurn("hello with the configured default");
    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({
      model: "gpt-6-astra",
      serviceTier: supported && enabled ? "fast" : null,
    });
  });

  test.each([
    {
      slowFirstPage: false,
      model: "gpt-5.4",
      expectedRequests: [{ includeHidden: true }],
    },
    {
      slowFirstPage: true,
      model: "gpt-6-astra",
      expectedRequests: [{ includeHidden: true }, { includeHidden: true, cursor: "page-2" }],
    },
  ])(
    "bounds catalog discovery across all pages (slow first page: $slowFirstPage)",
    async ({ slowFirstPage, model, expectedRequests }) => {
      const requests: unknown[] = [];
      let resolveLatePage!: (value: unknown) => void;
      const latePage = new Promise<unknown>((resolve) => {
        resolveLatePage = resolve;
      });
      const { session, appServer } = createSessionHarness(
        { model, thinkingOptionId: "high", featureValues: { fast_mode: true } },
        {
          appServerHandlers: {
            "model/list": async (params) => {
              requests.push(params);
              if (slowFirstPage && requests.length === 1) {
                await new Promise((resolve) => setTimeout(resolve, 4_000));
                return {
                  data: [{ id: model, serviceTiers: [{ id: "priority" }] }],
                  nextCursor: "page-2",
                };
              }
              return latePage;
            },
          },
        },
      );

      await expect(
        withTimeout(session.connect(), 7_000, "Catalog discovery blocked session startup"),
      ).resolves.toBeUndefined();
      expect(requests).toEqual(expectedRequests);
      resolveLatePage({ data: [{ id: model, additionalSpeedTiers: [] }] });
      await session.startTurn("hello after catalog timeout");
      expect(session.features).toContainEqual(
        expect.objectContaining({ id: "fast_mode", value: true }),
      );
      await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: "fast" });
    },
  );

  test.each([undefined, []])(
    "restores Fast from current service tiers with legacy speed tiers %j",
    async (additionalSpeedTiers) => {
      const { session, appServer } = await createConnectedSession(
        { model: "gpt-6-astra", featureValues: { fast_mode: true } },
        {
          appServerHandlers: {
            "model/list": () => ({
              data: [
                {
                  id: "gpt-6-astra",
                  additionalSpeedTiers,
                  serviceTiers: [{ id: "priority", description: "Native priority description" }],
                },
              ],
            }),
          },
        },
      );

      expect(session.features).toContainEqual(
        expect.objectContaining({
          id: "fast_mode",
          value: true,
          description: "Native priority description",
        }),
      );
      await session.startTurn("hello");
      await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: "fast" });
    },
  );

  test("current service tiers take precedence over legacy Fast support", async () => {
    const { session } = await createConnectedSession(
      { featureValues: { fast_mode: true } },
      {
        appServerHandlers: {
          "model/list": () => ({
            data: [{ id: "gpt-5.4", additionalSpeedTiers: ["fast"], serviceTiers: [] }],
          }),
        },
      },
    );

    expect(session.features?.map((feature) => feature.id)).toEqual(["plan_mode"]);
    expect(session.featureValues).toEqual({ fast_mode: false });
  });

  test("restores Astra fast mode from the catalog and sends the fast service tier", async () => {
    const { session, appServer } = await createConnectedSession(
      { model: "gpt-6-astra", featureValues: { fast_mode: true } },
      {
        appServerHandlers: {
          "model/list": () => ({
            data: [
              {
                id: "gpt-6-astra",
                hidden: true,
                additionalSpeedTiers: ["fast"],
                serviceTiers: [
                  { id: "priority", name: "Fast", description: "2x speed, increased usage" },
                ],
              },
            ],
          }),
        },
      },
    );

    expect(session.features).toContainEqual({
      type: "toggle",
      id: "fast_mode",
      label: "Fast",
      description: "2x speed, increased usage",
      tooltip: "Toggle fast mode",
      icon: "zap",
      value: true,
    });
    await expect(appServer.waitForRequest("model/list")).resolves.toEqual({ includeHidden: true });
    await session.startTurn("hello");
    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: "fast" });
  });

  test("features returns fast and plan toggles when supported", async () => {
    const { session } = await createConnectedSession();

    expect(session.features).toEqual([
      {
        type: "toggle",
        id: "fast_mode",
        label: "Fast",
        description: "Priority inference at 2x usage",
        tooltip: "Toggle fast mode",
        icon: "zap",
        value: false,
      },
      {
        type: "toggle",
        id: "plan_mode",
        label: "Plan",
        description: "Switch Codex into planning-only collaboration mode",
        tooltip: "Toggle plan mode",
        icon: "list-todo",
        value: false,
      },
    ]);

    await session.setFeature?.("fast_mode", true);
    await session.setFeature?.("plan_mode", true);

    expect(session.features).toEqual([
      {
        type: "toggle",
        id: "fast_mode",
        label: "Fast",
        description: "Priority inference at 2x usage",
        tooltip: "Toggle fast mode",
        icon: "zap",
        value: true,
      },
      {
        type: "toggle",
        id: "plan_mode",
        label: "Plan",
        description: "Switch Codex into planning-only collaboration mode",
        tooltip: "Toggle plan mode",
        icon: "list-todo",
        value: true,
      },
    ]);
  });

  test.each([
    {
      model: "gpt-6-astra",
      serviceTiers: [{ id: "priority" }],
      enabled: true,
      serviceTier: "fast",
      features: ["fast_mode", "plan_mode"],
    },
    {
      model: "gpt-5.4-mini",
      serviceTiers: [],
      enabled: false,
      serviceTier: null,
      features: ["plan_mode"],
    },
  ])(
    "retains $model speed metadata when a later catalog page fails",
    async ({ model, serviceTiers, enabled, serviceTier, features }) => {
      const requests: unknown[] = [];
      const { session, appServer } = await createConnectedSession(
        { model, thinkingOptionId: "high", featureValues: { fast_mode: true } },
        {
          appServerHandlers: {
            "model/list": (params) => {
              requests.push(params);
              return requests.length === 1
                ? { data: [{ id: model, serviceTiers }], nextCursor: "page-2" }
                : { __jsonRpcError: { code: -32603, message: "Second page unavailable" } };
            },
          },
        },
      );

      expect(session.features?.map((feature) => feature.id)).toEqual(features);
      expect(session.featureValues).toEqual({ fast_mode: enabled });
      await session.startTurn("hello after a partial catalog response");
      await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier });
      expect(requests).toEqual([
        { includeHidden: true },
        { includeHidden: true, cursor: "page-2" },
      ]);
    },
  );

  test("finds fast mode on later catalog pages", async () => {
    const requests: unknown[] = [];
    const { session } = await createConnectedSession(
      { model: "gpt-6-astra" },
      {
        appServerHandlers: {
          "model/list": (params) => {
            requests.push(params);
            return requests.length === 1
              ? { data: [{ id: "gpt-5.4-mini", additionalSpeedTiers: [] }], nextCursor: "page-2" }
              : {
                  data: [{ id: "gpt-6-astra", additionalSpeedTiers: ["fast"] }],
                  nextCursor: null,
                };
          },
        },
      },
    );

    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "fast_mode", value: false }),
    );
    expect(requests).toEqual([{ includeHidden: true }, { includeHidden: true, cursor: "page-2" }]);
  });

  test.each(["gpt-5.4-mini", "gpt-5.3-codex-spark"])(
    "disables restored fast mode when %s explicitly has no fast tier",
    async (model) => {
      const { session, appServer } = await createConnectedSession(
        { model, thinkingOptionId: "high", featureValues: { fast_mode: true } },
        {
          appServerHandlers: {
            "model/list": () => ({
              data: [{ id: model, additionalSpeedTiers: [], serviceTiers: [] }],
            }),
          },
        },
      );

      expect(session.features?.map((feature) => feature.id)).toEqual(["plan_mode"]);
      await expect(session.setFeature?.("fast_mode", true)).rejects.toThrow(
        `Codex fast mode is not available for model '${model}'`,
      );
      await session.startTurn("hello");
      await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: null });
    },
  );

  test.each([
    { name: "older catalogs without speed metadata", response: { data: [{ id: "gpt-5.4" }] } },
    { name: "catalogs without the configured model", response: { data: [] } },
    {
      name: "unavailable catalogs",
      response: { __jsonRpcError: { code: -32603, message: "Catalog unavailable" } },
    },
  ])("preserves legacy fast mode for $name", async ({ response }) => {
    const { session, appServer } = await createConnectedSession(
      { thinkingOptionId: "high", featureValues: { fast_mode: true } },
      { appServerHandlers: { "model/list": () => response } },
    );

    expect(session.features).toContainEqual(
      expect.objectContaining({
        id: "fast_mode",
        description: "Priority inference at 2x usage",
        value: true,
      }),
    );
    await session.startTurn("hello");
    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: "fast" });
  });

  test("applies preserved Fast when switching from unknown availability to a supported model", async () => {
    const { session, appServer } = await createConnectedSession(
      { model: "gpt-6-astra", thinkingOptionId: "high", featureValues: { fast_mode: true } },
      {
        appServerHandlers: {
          "model/list": () => ({
            data: [{ id: "gpt-5.6-sol", serviceTiers: [{ id: "priority" }] }],
          }),
        },
      },
    );

    await session.getRuntimeInfo();
    expect(session.featureValues).toEqual({ fast_mode: true });
    await session.setModel("gpt-5.6-sol");
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "fast_mode", value: true }),
    );
    await session.startTurn("hello with a supported model");
    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: "fast" });
  });

  test.each([
    { name: "a model missing from the catalog", model: "custom-model" },
    { name: "an unresolved default", model: null },
  ])("preserves requested Fast while switching through $name", async ({ model }) => {
    const turns: unknown[] = [];
    const { session, appServer } = await createConnectedSession(
      { model: "gpt-6-astra", thinkingOptionId: "high", featureValues: { fast_mode: true } },
      {
        appServerHandlers: {
          "model/list": () => ({
            data: [{ id: "gpt-6-astra", serviceTiers: [{ id: "priority" }] }],
          }),
          "turn/start": (params) => {
            turns.push(params);
            return {};
          },
        },
      },
    );

    await session.startTurn("first turn with Fast");
    appServer.completeTurn();
    await session.setModel(model);
    expect(session.features?.map((feature) => feature.id)).toEqual(["plan_mode"]);
    expect(session.featureValues).toEqual({ fast_mode: true });
    await session.startTurn("second turn while Fast availability is unknown");
    appServer.completeTurn();
    await session.setModel("gpt-6-astra");
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "fast_mode", value: true }),
    );
    await session.startTurn("third turn with Fast restored");
    expect(turns).toEqual([
      expect.objectContaining({ serviceTier: "fast" }),
      expect.objectContaining({ serviceTier: null }),
      expect.objectContaining({ serviceTier: "fast" }),
    ]);
  });

  test("uses the loaded catalog when switching models and toggling fast mode", async () => {
    const requests: unknown[] = [];
    const { session, appServer } = await createConnectedSession(
      { thinkingOptionId: "high", featureValues: { fast_mode: true } },
      {
        appServerHandlers: {
          "model/list": (params) => {
            requests.push(params);
            return {
              data: [
                { id: "gpt-5.4", additionalSpeedTiers: ["fast"] },
                {
                  id: "gpt-6-astra",
                  additionalSpeedTiers: ["fast"],
                  serviceTiers: [{ id: "priority", description: "2x speed, increased usage" }],
                },
                { id: "gpt-5.4-mini", additionalSpeedTiers: [] },
              ],
            };
          },
        },
      },
    );

    await session.setModel("gpt-6-astra");
    expect(session.features).toContainEqual(
      expect.objectContaining({
        id: "fast_mode",
        description: "2x speed, increased usage",
        value: true,
      }),
    );
    await session.setModel("gpt-5.4-mini");
    expect(session.features?.map((feature) => feature.id)).toEqual(["plan_mode"]);
    await session.setModel("gpt-6-astra");
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "fast_mode", value: false }),
    );
    await session.setFeature?.("fast_mode", true);
    await session.startTurn("hello");
    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: "fast" });
    expect(requests).toEqual([{ includeHidden: true }]);
  });

  test("keeps fast mode disabled across reconnect after switching through an unsupported model", async () => {
    const handlers: Record<string, FakeCodexAppServerHandler> = {
      "collaborationMode/list": () => ({ data: TEST_COLLABORATION_MODES }),
      "model/list": () => ({
        data: [
          { id: "gpt-6-astra", additionalSpeedTiers: ["fast"] },
          { id: "gpt-5.4-mini", additionalSpeedTiers: [] },
        ],
      }),
    };
    const initialServer = createFakeCodexAppServer(handlers);
    const reconnectedServer = createFakeCodexAppServer(handlers);
    const pendingServers = [initialServer, reconnectedServer];
    const session = new CodexAppServerAgentSession(
      createConfig({ model: "gpt-6-astra", thinkingOptionId: "high" }),
      null,
      createTestLogger(),
      async () => {
        const appServer = pendingServers.shift();
        if (!appServer) throw new Error("Unexpected Codex app-server spawn");
        return appServer.child;
      },
    );
    onTestFinished(async () => {
      await session.close();
      initialServer.assertNoErrors();
      reconnectedServer.assertNoErrors();
    });

    await session.connect();
    await session.setFeature("fast_mode", true);
    await session.setFeature("plan_mode", true);
    await session.setModel("gpt-5.4-mini");
    await session.setModel("gpt-6-astra");
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "fast_mode", value: false }),
    );

    initialServer.disconnect();
    await session.connect();

    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "fast_mode", value: false }),
    );
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "plan_mode", value: true }),
    );
    await session.startTurn("hello after reconnect");
    await expect(reconnectedServer.waitForTurnStart()).resolves.toMatchObject({
      serviceTier: null,
    });
  });

  test("keeps restored fast mode disabled after catalog rejection, model change, and reconnect", async () => {
    const handlers: Record<string, FakeCodexAppServerHandler> = {
      "collaborationMode/list": () => ({ data: TEST_COLLABORATION_MODES }),
      "model/list": () => ({
        data: [
          { id: "gpt-6-astra", additionalSpeedTiers: ["fast"] },
          { id: "gpt-5.4-mini", additionalSpeedTiers: [] },
        ],
      }),
    };
    const initialServer = createFakeCodexAppServer(handlers);
    const reconnectedServer = createFakeCodexAppServer(handlers);
    const pendingServers = [initialServer, reconnectedServer];
    const session = new CodexAppServerAgentSession(
      createConfig({
        model: "gpt-5.4-mini",
        thinkingOptionId: "high",
        featureValues: { fast_mode: true, plan_mode: true },
      }),
      { sessionId: "thread-1" },
      createTestLogger(),
      async () => {
        const appServer = pendingServers.shift();
        if (!appServer) throw new Error("Unexpected Codex app-server spawn");
        return appServer.child;
      },
    );
    onTestFinished(async () => {
      await session.close();
      initialServer.assertNoErrors();
      reconnectedServer.assertNoErrors();
    });

    await session.connect();
    expect(session.features.map((feature) => feature.id)).toEqual(["plan_mode"]);
    await session.setModel("gpt-6-astra");
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "fast_mode", value: false }),
    );

    initialServer.disconnect();
    await session.connect();

    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "fast_mode", value: false }),
    );
    expect(session.features).toContainEqual(
      expect.objectContaining({ id: "plan_mode", value: true }),
    );
    await session.startTurn("hello after reconnect");
    await expect(reconnectedServer.waitForTurnStart()).resolves.toMatchObject({
      serviceTier: null,
    });
  });

  test("features returns only plan toggle when model does not support fast mode", async () => {
    const { session } = await createConnectedSession({ model: "gpt-3.5-turbo" });

    expect(session.features).toEqual([
      {
        type: "toggle",
        id: "plan_mode",
        label: "Plan",
        description: "Switch Codex into planning-only collaboration mode",
        tooltip: "Toggle plan mode",
        icon: "list-todo",
        value: false,
      },
    ]);
  });

  test("constructor ignores restored fast mode when model does not support it", async () => {
    const { session, appServer } = await createConnectedSession({
      model: "gpt-3.5-turbo",
      featureValues: { fast_mode: true },
    });

    expect(session.features).toEqual([
      {
        type: "toggle",
        id: "plan_mode",
        label: "Plan",
        description: "Switch Codex into planning-only collaboration mode",
        tooltip: "Toggle plan mode",
        icon: "list-todo",
        value: false,
      },
    ]);

    await session.startTurn("hello");
    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: null });
  });

  test("setFeature('fast_mode', true) sets serviceTier to fast", async () => {
    const { session, appServer } = await createConnectedSession();

    await session.setFeature?.("fast_mode", true);
    await session.startTurn("hello");

    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({
      serviceTier: "fast",
    });
  });

  test("setFeature('fast_mode', false) clears serviceTier to null", async () => {
    const { session, appServer } = await createConnectedSession({
      featureValues: { fast_mode: true },
    });

    await session.setFeature?.("fast_mode", false);
    await session.startTurn("hello");

    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: null });
  });

  test("setFeature('fast_mode', true) rejects models that do not support fast mode", async () => {
    const { session } = await createConnectedSession({ model: "gpt-3.5-turbo" });

    await expect(session.setFeature?.("fast_mode", true)).rejects.toThrow(
      "Codex fast mode is not available for model 'gpt-3.5-turbo'",
    );
  });

  test("setFeature invalidates runtime info", async () => {
    const { session } = await createConnectedSession();

    await expect(session.getRuntimeInfo()).resolves.not.toMatchObject({
      extra: { collaborationMode: "Plan" },
    });

    await session.setFeature?.("plan_mode", true);

    await expect(session.getRuntimeInfo()).resolves.toMatchObject({
      extra: { collaborationMode: "Plan" },
    });
  });

  test("setFeature throws for unknown feature ids", async () => {
    const { session } = createSessionHarness();

    await expect(session.setFeature?.("unknown_feature", true)).rejects.toThrow(
      "Unknown Codex feature: unknown_feature",
    );
  });

  test("constructor restores feature flags from config.featureValues", async () => {
    const { session, appServer } = await createConnectedSession({
      featureValues: { fast_mode: true, plan_mode: true },
    });

    expect(session.features).toEqual([
      {
        type: "toggle",
        id: "fast_mode",
        label: "Fast",
        description: "Priority inference at 2x usage",
        tooltip: "Toggle fast mode",
        icon: "zap",
        value: true,
      },
      {
        type: "toggle",
        id: "plan_mode",
        label: "Plan",
        description: "Switch Codex into planning-only collaboration mode",
        tooltip: "Toggle plan mode",
        icon: "list-todo",
        value: true,
      },
    ]);

    await session.startTurn("hello");
    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({
      serviceTier: "fast",
      collaborationMode: expect.objectContaining({
        mode: "plan",
      }),
    });
  });

  test("startTurn includes serviceTier when fast mode is enabled", async () => {
    const { session, appServer } = await createConnectedSession();

    await session.setFeature?.("fast_mode", true);
    await session.startTurn("hello");

    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({
      serviceTier: "fast",
    });
  });

  test("startTurn logs a sanitized turn/start summary for fast mode observability", async () => {
    const capture = createCapturedLogger();
    const prompt = "secret prompt text should not be logged";
    const { session } = await createConnectedSession(
      { featureValues: { fast_mode: true } },
      { logger: capture.logger },
    );

    await session.startTurn(prompt);

    const entry = capture.entries.find(
      (candidate) => candidate.msg === "Starting Codex app-server turn",
    );
    expect(entry).toMatchObject({
      level: 30,
      msg: "Starting Codex app-server turn",
      model: "gpt-5.4",
      modeId: "auto",
      serviceTier: "fast",
      cwd: "/tmp/codex-fast-mode-test",
    });
    expect(JSON.stringify(entry)).not.toContain(prompt);
  });

  test("setModel clears fast mode when switching to an unsupported model", async () => {
    const { session, appServer } = await createConnectedSession();

    await session.setFeature?.("fast_mode", true);
    await session.setModel("gpt-3.5-turbo");

    expect(session.features).toEqual([
      {
        type: "toggle",
        id: "plan_mode",
        label: "Plan",
        description: "Switch Codex into planning-only collaboration mode",
        tooltip: "Toggle plan mode",
        icon: "list-todo",
        value: false,
      },
    ]);
    await session.startTurn("hello");

    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({ serviceTier: null });
  });

  test("startTurn switches collaboration mode when plan mode is enabled", async () => {
    const { session, appServer } = await createConnectedSession();

    await session.setFeature?.("plan_mode", true);
    await session.startTurn("hello");

    await expect(appServer.waitForTurnStart()).resolves.toMatchObject({
      collaborationMode: expect.objectContaining({
        mode: "plan",
      }),
    });
  });
});

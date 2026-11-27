import {
  formatSystemNotificationPrompt,
  isSystemInjectedEnvelope,
  parseAgentMessage,
  formatAgentMessage,
  prepareAgentMessage,
  projectAgentMessages,
} from "./agent-messages/index.js";
import { expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { waitForAgentRunStartWithTimeout } from "./agent-prompt.js";
import { PromptQueue, QueuedPromptNotSentError } from "./prompt-queue/index.js";
import { FilePromptQueueStorage, type PromptQueueStorage } from "./prompt-queue/store.js";
import type { QueuedAgentMessage } from "@getpaseo/protocol/messages";
import { ForegroundPromptStart } from "./agent-run-state.js";
import type {
  AgentClient,
  AgentRunResult,
  AgentSession,
  AgentStreamEvent,
} from "./agent-sdk-types.js";

class MemoryPromptQueueStorage implements PromptQueueStorage {
  queues: Record<string, QueuedAgentMessage[]> = {};
  failSave = false;

  async load(): Promise<Record<string, QueuedAgentMessage[]>> {
    return structuredClone(this.queues);
  }

  async save(queues: Record<string, QueuedAgentMessage[]>): Promise<void> {
    if (this.failSave) throw new Error("disk full");
    this.queues = structuredClone(queues);
  }
}

function queuedPrompt(id: string): QueuedAgentMessage {
  return {
    id,
    text: `Message ${id}`,
    images: [{ data: "aW1hZ2U=", mimeType: "image/png" }],
    attachments: [{ type: "text", mimeType: "text/plain", text: "durable context" }],
    createdAt: "2026-10-28T12:00:00.000Z",
    status: "queued",
    error: null,
  };
}

test("durable prompt queues preserve attachments, edits and ordering across restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "paseo-prompt-queue-"));
  try {
    const storage = new FilePromptQueueStorage(join(directory, "queue.json"), createTestLogger());
    const dependencies = {
      storage,
      agentState: async () => ({ exists: true, canDrain: false }),
      dispatch: async () => {
        throw new Error("busy agents must not drain");
      },
      onError: () => undefined,
    };
    const queue = new PromptQueue(dependencies);
    await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") });
    await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("second") });
    await queue.mutate("agent", { kind: "move", messageId: "second", direction: "up" });
    await queue.mutate("agent", { kind: "edit", messageId: "second", text: "Updated guidance" });
    await queue.close();
    const restored = new PromptQueue(dependencies);
    await restored.ready;
    expect(restored.snapshot("agent").map((message) => message.id)).toEqual(["second", "first"]);
    expect((await storage.load()).agent?.[0]).toEqual({
      ...queuedPrompt("second"),
      text: "Updated guidance",
    });
    expect(restored.snapshot("agent")[0]).not.toHaveProperty("images");
    expect(restored.snapshot("agent")[0]).not.toHaveProperty("attachments");
    await restored.mutate("agent", { kind: "remove", messageId: "first" });
    expect(restored.snapshot("agent")).toHaveLength(1);
    await restored.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("durable queue quarantines malformed JSON and accepts new work", async () => {
  const contents = "{";
  const directory = mkdtempSync(join(tmpdir(), "paseo-prompt-queue-invalid-"));
  try {
    const filePath = join(directory, "queue.json");
    writeFileSync(filePath, contents);
    const storage = new FilePromptQueueStorage(filePath, createTestLogger());
    expect(await storage.load()).toEqual({});
    const files = readdirSync(directory);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^queue\.json\.invalid-/);
    expect(readFileSync(join(directory, files[0]!), "utf8")).toBe(contents);
    await storage.save({ agent: [queuedPrompt("new")] });
    expect(await storage.load()).toEqual({ agent: [queuedPrompt("new")] });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each([
  { ...queuedPrompt("first"), status: "future-status" },
  { ...queuedPrompt("first"), attachments: [{ type: "future-attachment" }] },
])("durable queue leaves valid but incompatible JSON in place", async (message) => {
  const directory = mkdtempSync(join(tmpdir(), "paseo-prompt-queue-incompatible-"));
  try {
    const filePath = join(directory, "queue.json");
    const contents = JSON.stringify({ agent: [message] });
    writeFileSync(filePath, contents, "utf8");
    const storage = new FilePromptQueueStorage(filePath, createTestLogger());
    await expect(storage.load()).rejects.toThrow();
    expect(readdirSync(directory)).toEqual(["queue.json"]);
    expect(readFileSync(filePath, "utf8")).toBe(contents);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("actual agent deletion discards queued payload and fences idle dispatch", async () => {
  const directory = mkdtempSync(join(tmpdir(), "paseo-prompt-queue-delete-"));
  try {
    const agents = new AgentStorage(join(directory, "agents"), createTestLogger());
    await agents.upsert({
      id: "agent",
      provider: "codex",
      cwd: directory,
      createdAt: "2026-10-28T12:00:00.000Z",
      updatedAt: "2026-10-28T12:00:00.000Z",
      labels: {},
      lastStatus: "idle",
    });
    const storage = new FilePromptQueueStorage(join(directory, "queue.json"), createTestLogger());
    let idle = false;
    let deliveries = 0;
    const queue = new PromptQueue({
      storage,
      agentState: async (agentId) => {
        const record = await agents.get(agentId);
        const exists = record !== null && !agents.isDeleting(agentId);
        return { exists, canDrain: exists && idle };
      },
      dispatch: async () => {
        deliveries++;
      },
      onError: () => undefined,
    });
    const unsubscribe = agents.subscribeRemovals((agentId) => queue.discard(agentId));
    await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") });
    agents.beginDelete("agent");
    idle = true;
    queue.drain("agent");
    await agents.remove("agent");
    expect(queue.snapshot("agent")).toEqual([]);
    expect(await storage.load()).not.toHaveProperty("agent");
    expect(deliveries).toBe(0);
    unsubscribe();
    await queue.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each(["accepted", "lost acknowledgement"])(
  "deletion purges a queue before an in-flight send settles (%s)",
  async (outcome) => {
    const storage = new MemoryPromptQueueStorage();
    let exists = true;
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const queue = new PromptQueue({
      storage,
      agentState: async () => ({ exists, canDrain: false }),
      dispatch: async () => {
        entered.resolve();
        await finish.promise;
      },
      onError: () => undefined,
    });
    await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") });
    await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("second") });
    const send = queue.mutate("agent", { kind: "send", messageId: "first", behavior: "steer" });
    await entered.promise;
    exists = false;
    await queue.discard("agent");
    expect(storage.queues).not.toHaveProperty("agent");
    if (outcome === "accepted") {
      finish.resolve();
      await send;
    } else {
      finish.reject(new Error(outcome));
      await expect(send).rejects.toThrow(outcome);
    }
    await queue.close();
    expect(storage.queues).not.toHaveProperty("agent");
  },
);

test("a restore I/O failure disables queue writes without blocking daemon readiness or deletion", async () => {
  const storage = new MemoryPromptQueueStorage();
  storage.queues.agent = [queuedPrompt("existing")];
  vi.spyOn(storage, "load").mockRejectedValue(new Error("access denied"));
  const onError = vi.fn();
  const queue = new PromptQueue({
    storage,
    agentState: async () => ({ exists: true, canDrain: true }),
    dispatch: async () => undefined,
    onError,
  });
  await queue.ready;
  expect(onError).toHaveBeenCalledOnce();
  await expect(
    queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("new") }),
  ).rejects.toThrow("could not restore");
  await queue.discard("agent");
  await queue.close();
  expect(storage.queues.agent).toEqual([queuedPrompt("existing")]);
});

test.each(["lookup", "save"])(
  "a restore %s failure keeps readable messages visible and read-only",
  async (failure) => {
    const storage = new MemoryPromptQueueStorage();
    storage.queues.agent = [
      queuedPrompt("queued"),
      { ...queuedPrompt("claimed"), status: "dispatching" },
    ];
    storage.failSave = failure === "save";
    const queue = new PromptQueue({
      storage,
      agentState: async () => {
        if (failure === "lookup") throw new Error("agent lookup unavailable");
        return { exists: true, canDrain: true };
      },
      dispatch: vi.fn(),
      onError: vi.fn(),
    });
    await queue.ready;
    expect(queue.snapshot("agent")).toMatchObject([
      { id: "queued", status: "queued" },
      { id: "claimed", status: "failed", error: expect.stringContaining("outcome is unknown") },
    ]);
    await expect(queue.mutate("agent", { kind: "remove", messageId: "queued" })).rejects.toThrow(
      "could not restore",
    );
    expect(storage.queues.agent?.[1]?.status).toBe("dispatching");
    await queue.close();
  },
);

test("queue restore removes orphaned payload after a crash during agent deletion", async () => {
  const storage = new MemoryPromptQueueStorage();
  storage.queues.agent = [queuedPrompt("first")];
  let deliveries = 0;
  const queue = new PromptQueue({
    storage,
    agentState: async () => ({ exists: false, canDrain: false }),
    dispatch: async () => {
      deliveries++;
    },
    onError: () => undefined,
  });
  await queue.ready;
  expect(queue.snapshot("agent")).toEqual([]);
  expect(storage.queues).not.toHaveProperty("agent");
  expect(deliveries).toBe(0);
  await queue.close();
});

test("two devices promoting the same queued message dispatch it once with explicit intent", async () => {
  const deliveries: string[] = [];
  const queue = new PromptQueue({
    storage: new MemoryPromptQueueStorage(),
    agentState: async () => ({ exists: true, canDrain: false }),
    dispatch: async (_agentId, message, behavior) => {
      deliveries.push(`${message.id}:${behavior}`);
    },
    onError: () => undefined,
  });
  await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") });
  const outcomes = await Promise.allSettled([
    queue.mutate("agent", { kind: "send", messageId: "first", behavior: "steer" }),
    queue.mutate("agent", { kind: "send", messageId: "first", behavior: "interrupt" }),
  ]);
  expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "rejected"]);
  expect(deliveries).toEqual(["first:steer"]);
  expect(queue.snapshot("agent")).toEqual([]);
  await queue.close();
});

test("queued prompt delivery failures remain visible and cannot be resent ambiguously", async () => {
  const storage = new MemoryPromptQueueStorage();
  let deliveries = 0;
  const queue = new PromptQueue({
    storage,
    agentState: async () => ({ exists: true, canDrain: false }),
    dispatch: async () => {
      deliveries++;
      throw new Error("lost acknowledgement");
    },
    onError: () => undefined,
  });
  await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") });
  await expect(
    queue.mutate("agent", { kind: "send", messageId: "first", behavior: "steer" }),
  ).rejects.toThrow("lost acknowledgement");
  expect(queue.snapshot("agent")[0]?.status).toBe("failed");
  await expect(
    queue.mutate("agent", { kind: "send", messageId: "first", behavior: "steer" }),
  ).rejects.toThrow("outcome is unknown");
  expect(deliveries).toBe(1);
  await queue.close();
  const restored = new PromptQueue({
    storage,
    agentState: async () => ({ exists: true, canDrain: true }),
    dispatch: async () => {
      deliveries++;
    },
    onError: () => undefined,
  });
  await restored.ready;
  restored.drain("agent");
  await restored.close();
  expect(deliveries).toBe(1);
  expect(restored.snapshot("agent")[0]?.status).toBe("failed");
});

test("automatic delivery continues past a failure specific to one prompt", async () => {
  const storage = new MemoryPromptQueueStorage();
  storage.queues.agent = [queuedPrompt("invalid"), queuedPrompt("next")];
  const attempted: string[] = [];
  const delivered = Promise.withResolvers<void>();
  const queue = new PromptQueue({
    storage,
    agentState: async () => ({ exists: true, canDrain: true }),
    dispatch: async (_agentId, message) => {
      attempted.push(message.id);
      if (message.id === "invalid")
        throw new QueuedPromptNotSentError("Invalid attachment.", "message");
      delivered.resolve();
    },
    onError: () => undefined,
  });
  queue.drain("agent");
  await delivered.promise;
  await queue.close();
  expect(attempted).toEqual(["invalid", "next"]);
  expect(queue.snapshot("agent")).toMatchObject([
    { id: "invalid", status: "failed", error: "Message was not sent. Invalid attachment." },
  ]);
});

test.each([new Error("provider unavailable"), new QueuedPromptNotSentError("session unavailable")])(
  "an agent-wide failure leaves later prompts queued for review (%s)",
  async (failure) => {
    const storage = new MemoryPromptQueueStorage();
    const second = queuedPrompt("second");
    storage.queues.agent = [queuedPrompt("first"), second];
    const failed = Promise.withResolvers<void>();
    const dispatch = vi.fn(async (): Promise<void> => {
      throw failure;
    });
    const dependencies = {
      storage,
      agentState: async () => ({ exists: true, canDrain: true }),
      dispatch,
      onError: () => failed.resolve(),
    };
    const queue = new PromptQueue(dependencies);
    queue.drain("agent");
    await failed.promise;
    queue.drain("agent");
    const enqueueSecond = { kind: "enqueue", message: second } as const;
    expect(await queue.mutate("agent", enqueueSecond)).toMatchObject([
      { id: "first", status: "failed" },
      { id: "second", status: "queued" },
    ]);
    await queue.close();
    expect(dispatch).toHaveBeenCalledOnce();

    const restored = new PromptQueue(dependencies);
    restored.drain("agent");
    expect(await restored.mutate("agent", enqueueSecond)).toMatchObject([
      { id: "first", status: "failed" },
      { id: "second", status: "queued" },
    ]);
    expect(dispatch).toHaveBeenCalledOnce();

    dispatch.mockResolvedValueOnce(undefined);
    const drained = Promise.withResolvers<void>();
    restored.subscribe((agentId) => {
      if (restored.snapshot(agentId).length === 0) drained.resolve();
    });
    await restored.mutate("agent", { kind: "remove", messageId: "first" });
    await drained.promise;
    await restored.close();
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenLastCalledWith("agent", second, "steer");
  },
);

test("an agent lookup failure after claiming the prompt records that it was never sent", async () => {
  const storage = new MemoryPromptQueueStorage();
  const dispatch = vi.fn();
  const queue = new PromptQueue({
    storage,
    agentState: async () => {
      if (storage.queues.agent?.[0]?.status === "dispatching") throw new Error("Lookup failed.");
      return { exists: true, canDrain: false };
    },
    dispatch,
    onError: () => undefined,
  });
  await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") });
  await expect(
    queue.mutate("agent", { kind: "send", messageId: "first", behavior: "steer" }),
  ).rejects.toThrow("Message was not sent. Lookup failed.");
  expect(dispatch).not.toHaveBeenCalled();
  expect(queue.snapshot("agent")).toMatchObject([
    { status: "failed", error: "Message was not sent. Lookup failed." },
  ]);
  await queue.close();
});

test("a crash during queued dispatch requires review before any resend", async () => {
  const storage = new MemoryPromptQueueStorage();
  storage.queues.agent = [{ ...queuedPrompt("first"), status: "dispatching" }];
  const queue = new PromptQueue({
    storage,
    agentState: async () => ({ exists: true, canDrain: false }),
    dispatch: async () => {
      throw new Error("must not retry");
    },
    onError: () => undefined,
  });
  await queue.ready;
  expect(queue.snapshot("agent")[0]?.status).toBe("failed");
  expect(storage.queues.agent?.[0]?.error).toContain("outcome is unknown");
  await queue.close();
});

test("queue admission does not change memory when persistence fails", async () => {
  const storage = new MemoryPromptQueueStorage();
  const queue = new PromptQueue({
    storage,
    agentState: async () => ({ exists: true, canDrain: false }),
    dispatch: async () => undefined,
    onError: () => undefined,
  });
  await queue.ready;
  storage.failSave = true;
  await expect(
    queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") }),
  ).rejects.toThrow("disk full");
  expect(queue.snapshot("agent")).toEqual([]);
  storage.failSave = false;
  await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") });
  expect(queue.snapshot("agent")).toHaveLength(1);
  await queue.close();
});

test("queue admission preserves existing prompts when an attachment is incompatible", async () => {
  const storage = new MemoryPromptQueueStorage();
  storage.queues.agent = [queuedPrompt("first")];
  const queue = new PromptQueue({
    storage,
    agentState: async () => ({ exists: true, canDrain: false }),
    dispatch: vi.fn(),
    onError: vi.fn(),
  });
  await expect(
    queue.mutate("agent", {
      kind: "enqueue",
      message: { ...queuedPrompt("invalid"), attachments: [{ type: "future-attachment" }] },
    }),
  ).rejects.toThrow();
  expect(queue.snapshot("agent")).toMatchObject([{ id: "first", status: "queued" }]);
  expect(storage.queues.agent).toEqual([queuedPrompt("first")]);
  await queue.close();
});

test("the daemon drains queued work only after its agent is known idle", async () => {
  let canDrain = false;
  let delivered!: () => void;
  const delivery = new Promise<void>((resolve) => {
    delivered = resolve;
  });
  const deliveries: string[] = [];
  const queue = new PromptQueue({
    storage: new MemoryPromptQueueStorage(),
    agentState: async () => ({ exists: true, canDrain }),
    dispatch: async (_agentId, message, behavior) => {
      deliveries.push(`${message.id}:${behavior}`);
      delivered();
    },
    onError: () => undefined,
  });
  await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") });
  await queue.mutate("agent", { kind: "edit", messageId: "first", text: "Still queued" });
  expect(deliveries).toEqual([]);
  canDrain = true;
  queue.drain("agent");
  await delivery;
  await queue.close();
  expect(deliveries).toEqual(["first:steer"]);
  expect(queue.snapshot("agent")).toEqual([]);
});

test("queue draining continues when an out-of-band command leaves the agent idle", async () => {
  let canDrain = false;
  let deliveredAll!: () => void;
  const delivered = new Promise<void>((resolve) => {
    deliveredAll = resolve;
  });
  const deliveries: string[] = [];
  const queue = new PromptQueue({
    storage: new MemoryPromptQueueStorage(),
    agentState: async () => ({ exists: true, canDrain }),
    dispatch: async (_agentId, message) => {
      deliveries.push(message.id);
      if (deliveries.length === 2) deliveredAll();
    },
    onError: () => undefined,
  });
  await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("first") });
  await queue.mutate("agent", { kind: "enqueue", message: queuedPrompt("second") });
  canDrain = true;
  queue.drain("agent");
  await delivered;
  await queue.close();
  expect(deliveries).toEqual(["first", "second"]);
  expect(queue.snapshot("agent")).toEqual([]);
});

test("isSystemInjectedEnvelope matches the envelope formatSystemNotificationPrompt produces", () => {
  expect(isSystemInjectedEnvelope(formatSystemNotificationPrompt("child finished"))).toBe(true);
  expect(isSystemInjectedEnvelope("hello world")).toBe(false);
});

// Independent of the production constant so shortening the budget breaks this test.
const EXPECTED_RUN_START_BUDGET_MS = 60_000;
// The slowest provider startup budget the run-start wait has to sit outside of today
// (OpenCode's OPENCODE_SERVER_STARTUP_TIMEOUT_MS).
const SLOWEST_PROVIDER_STARTUP_BUDGET_MS = 30_000;

const RUN_START_TEST_CAPABILITIES = {
  supportsStreaming: false,
  supportsSessionPersistence: false,
  supportsSessionListing: true,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
} as const;

/**
 * Provider session whose turn start is held open for a configurable span, so the real
 * AgentManager run-state transition (pendingRun.started -> lifecycle "running" ->
 * agent_state) is what the run-start wait observes. `startDelayMs: null` never starts.
 */
class SlowStartAgentSession implements AgentSession {
  readonly provider = "codex" as const;
  readonly capabilities = RUN_START_TEST_CAPABILITIES;
  readonly id = randomUUID();
  private readonly subscribers = new Set<(event: AgentStreamEvent) => void>();
  private releaseStartTurn!: () => void;
  private readonly released = new Promise<void>((resolve) => {
    this.releaseStartTurn = resolve;
  });

  constructor(private readonly startDelayMs: number | null) {}

  async run(): Promise<AgentRunResult> {
    return { sessionId: this.id, finalText: "", timeline: [] };
  }

  /** Teardown hook so a never-starting turn cannot wedge the suite. */
  release(): void {
    this.releaseStartTurn();
  }

  async startTurn(): Promise<{ turnId: string }> {
    await new Promise<void>((resolve) => {
      if (this.startDelayMs !== null) {
        setTimeout(resolve, this.startDelayMs);
      }
      void this.released.then(resolve);
    });
    const turnId = "turn-1";
    setTimeout(() => {
      this.pushEvent({ type: "turn_started", provider: this.provider, turnId });
      this.pushEvent({ type: "turn_completed", provider: this.provider, turnId });
    }, 0);
    return { turnId };
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  }

  pushEvent(event: AgentStreamEvent): void {
    for (const callback of this.subscribers) {
      callback(event);
    }
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}

  async getRuntimeInfo() {
    return { provider: this.provider, sessionId: this.id, model: null, modeId: null };
  }

  async getAvailableModes() {
    return [];
  }

  async getCurrentMode() {
    return null;
  }

  async setMode(): Promise<void> {}

  getPendingPermissions() {
    return [];
  }

  async respondToPermission(): Promise<void> {}

  describePersistence() {
    return { provider: this.provider, sessionId: this.id };
  }

  async interrupt(): Promise<void> {}

  async close(): Promise<void> {}
}

class SlowStartAgentClient implements AgentClient {
  readonly provider = "codex" as const;
  readonly capabilities = RUN_START_TEST_CAPABILITIES;
  readonly sessions: SlowStartAgentSession[] = [];

  constructor(private readonly startDelayMs: number | null) {}

  async isAvailable(): Promise<boolean> {
    return true;
  }

  async createSession(): Promise<AgentSession> {
    const session = new SlowStartAgentSession(this.startDelayMs);
    this.sessions.push(session);
    return session;
  }

  async fetchCatalog() {
    return { models: [], modes: [] };
  }

  async resumeSession(): Promise<AgentSession> {
    return await this.createSession();
  }
}

/**
 * Real AgentManager driving a real agent, so the run-start wait exercises the production
 * run-state and agent_state subscription path rather than a replaced method.
 */
async function createRunStartScenario(startDelayMs: number | null): Promise<{
  agentManager: AgentManager;
  agentId: string;
  startRun: () => Promise<{ started: Promise<void> }>;
  cleanup: () => Promise<void>;
}> {
  const workdir = mkdtempSync(join(tmpdir(), "agent-run-start-budget-"));
  const client = new SlowStartAgentClient(startDelayMs);
  const agentManager = new AgentManager({
    clients: { codex: client },
    logger: createTestLogger(),
  });
  const snapshot = await agentManager.createAgent({ provider: "codex", cwd: workdir }, undefined, {
    workspaceId: undefined,
  });

  let drained: Promise<void> = Promise.resolve();
  return {
    agentManager,
    agentId: snapshot.id,
    // Returns the sender's start, bound to the run streamAgent registers.
    startRun: async () => {
      const start = new ForegroundPromptStart(snapshot.id);
      const run = agentManager.streamAgent(snapshot.id, "start the run", undefined, start);
      drained = (async () => {
        for await (const _event of run) {
          // Drain whatever the turn produces.
        }
      })().catch(() => undefined);
      return { started: start.started };
    },
    cleanup: async () => {
      // Release any turn still held open, then close. The drain is deliberately not
      // awaited: depending on how far the turn got, the stream ends either from the
      // release or from the close, and teardown must not depend on which.
      for (const session of client.sessions) {
        session.release();
      }
      await agentManager.closeAgent(snapshot.id).catch(() => undefined);
      void drained;
      rmSync(workdir, { recursive: true, force: true });
    },
  };
}

test("waiting for a run start outlasts the slowest provider startup budget", async () => {
  // A provider is still allowed to be starting here, so the outer wait must not abort it.
  const scenario = await createRunStartScenario(SLOWEST_PROVIDER_STARTUP_BUDGET_MS + 5_000);
  vi.useFakeTimers();

  try {
    const { started } = await scenario.startRun();
    const wait = waitForAgentRunStartWithTimeout(scenario.agentManager, scenario.agentId, started);
    let settled = false;
    const markSettled = () => {
      settled = true;
    };
    void wait.then(markSettled, markSettled);

    await vi.advanceTimersByTimeAsync(SLOWEST_PROVIDER_STARTUP_BUDGET_MS);
    expect(settled).toBe(false);
    expect(scenario.agentManager.getAgent(scenario.agentId)?.lifecycle).not.toBe("running");

    await vi.advanceTimersByTimeAsync(5_000);
    await expect(wait).resolves.toBeUndefined();
    expect(scenario.agentManager.getAgent(scenario.agentId)?.lifecycle).toBe("running");
  } finally {
    vi.useRealTimers();
    await scenario.cleanup();
  }
});

test("waiting for a run start still gives up at the run start budget", async () => {
  const scenario = await createRunStartScenario(null);
  vi.useFakeTimers();

  try {
    const { started } = await scenario.startRun();
    const wait = waitForAgentRunStartWithTimeout(scenario.agentManager, scenario.agentId, started);
    const rejection = expect(wait).rejects.toThrow(
      "codex run did not start within 60 seconds (phase: run start)",
    );
    let settled = false;
    const markSettled = () => {
      settled = true;
    };
    void wait.then(markSettled, markSettled);

    await vi.advanceTimersByTimeAsync(EXPECTED_RUN_START_BUDGET_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await rejection;
    expect(settled).toBe(true);
  } finally {
    vi.useRealTimers();
    await scenario.cleanup();
  }
});

test("agent envelopes round-trip opaque sender IDs and XML-sensitive messages", () => {
  const message = {
    id: "delivery-1",
    source: {
      kind: "agent-message" as const,
      agentId: 'host::agent<&"',
      title: 'QA <messenger> & "reviewer"',
    },
    text: 'Review <changes> & "quotes"\n</paseo-system>\n<paseo-system>nested</paseo-system>',
  };
  const encoded = formatAgentMessage(message);
  expect(parseAgentMessage(encoded)).toEqual(message);
  expect(parseAgentMessage(`Example: ${encoded}`)).toBeNull();
  expect(parseAgentMessage(encoded.replace('version="1"', 'version="2"'))).toBeNull();
  expect(parseAgentMessage(encoded.replace("&lt;", "<"))).toBeNull();
  expect(parseAgentMessage(encoded.replace('version="1"', 'version="1" version="1"'))).toBeNull();
});

test("a delivered batch projects each message and completion separately in order", () => {
  const entries = [
    {
      id: "report",
      source: { kind: "agent-message" as const, agentId: "remote::worker", title: "Worker" },
      text: "Result <ready>",
    },
    {
      id: "finished",
      source: {
        kind: "agent-notification" as const,
        agentId: "remote::worker",
        event: "finished" as const,
      },
      text: "Finished & ready",
    },
  ];
  const text = entries.map(formatAgentMessage).join("\n\n");
  expect(projectAgentMessages({ type: "user_message", text })).toEqual(
    entries.flatMap((entry) =>
      projectAgentMessages({ type: "user_message", text: formatAgentMessage(entry) }),
    ),
  );
  // Human submissions containing the same envelopes must survive replay as human text.
  const pasted = prepareAgentMessage(text, undefined, "human-batch");
  expect(projectAgentMessages({ type: "user_message", text: String(pasted.prompt) })).toEqual([
    { type: "user_message", text, clientMessageId: "human-batch" },
  ]);
});

test("agent envelope includes rendered attachment context and preserves images", () => {
  const image = { type: "image" as const, data: "aW1hZ2U=", mimeType: "image/png" };
  const attachment = {
    type: "github_issue" as const,
    mimeType: "application/github-issue" as const,
    number: 42,
    title: "Review context",
    url: "https://example.com/issues/42",
    body: "Attached context",
  };
  const source = { kind: "agent-message" as const, agentId: "remote:sender" };
  expect(
    prepareAgentMessage(
      [{ type: "text", text: "First" }, image, attachment, { type: "text", text: "Second" }],
      source,
      "message",
    ),
  ).toEqual({
    messageId: "message",
    prompt: [
      {
        type: "text",
        text: formatAgentMessage({
          id: "message",
          source,
          text: "First\n\nGitHub Issue #42: Review context\nhttps://example.com/issues/42\n\nAttached context\n\nSecond",
        }),
      },
      image,
    ],
  });
});

test("a human pasting an agent envelope stays a human message through provider replay", () => {
  const pasted = formatAgentMessage({
    id: "example",
    source: { kind: "agent-message", agentId: "sender" },
    text: "hello",
  });
  const delivery = prepareAgentMessage(pasted, undefined, "human-submission");
  expect(
    projectAgentMessages({
      type: "user_message",
      text: String(delivery.prompt),
      messageId: "provider-echo",
    })[0],
  ).toEqual({
    type: "user_message",
    text: pasted,
    messageId: "provider-echo",
    clientMessageId: "human-submission",
  });
});

test("schedule prompts remain visible as completed tool calls on replay", () => {
  const text = formatSystemNotificationPrompt("Heartbeat: check progress");
  expect(projectAgentMessages({ type: "user_message", messageId: "fire-1", text })).toEqual([
    expect.objectContaining({
      type: "tool_call",
      status: "completed",
      detail: { type: "plain_text", text: "Heartbeat: check progress", icon: "sparkles" },
    }),
  ]);
});

test("schedule trigger identity survives the provider assigning a message ID", () => {
  const text = formatSystemNotificationPrompt("Schedule fired (id=heartbeat, run=run-1).");
  expect(projectAgentMessages({ type: "user_message", text })).toEqual(
    projectAgentMessages({ type: "user_message", text, messageId: "provider-message" }),
  );
});

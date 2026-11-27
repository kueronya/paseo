import { describe, test, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  createDaemonTestContext,
  DaemonClient,
  type DaemonTestContext,
} from "../test-utils/index.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import type { AgentPromptInput } from "../agent/agent-sdk-types.js";
import type { QueuedAgentMessage, SessionOutboundMessage } from "../messages.js";

function tmpCwd(): string {
  return mkdtempSync(path.join(tmpdir(), "daemon-e2e-"));
}

describe("daemon E2E - persistence", () => {
  let ctx: DaemonTestContext;
  let messages: SessionOutboundMessage[] = [];
  let unsubscribe: (() => void) | null = null;
  let cleaned = false;

  beforeEach(async () => {
    cleaned = false;
    ctx = await createDaemonTestContext();
    messages = [];
    unsubscribe = ctx.client.subscribeRawMessages((message) => {
      messages.push(message);
    });
  });

  afterEach(async () => {
    unsubscribe?.();
    if (!cleaned) {
      await ctx.cleanup();
    }
  }, 60_000);

  test("persists and resumes Codex agent with conversation context", async () => {
    const cwd = tmpCwd();
    try {
      const agent = await ctx.client.createAgent({
        provider: "codex",
        cwd,
        title: "Persistence Test Agent",
        modeId: "full-access",
      });

      messages.length = 0;
      await ctx.client.sendMessage(agent.id, "Say 'state saved' and nothing else");
      const afterMessage = await ctx.client.waitForFinish(agent.id, 5_000);
      expect(afterMessage.status).toBe("idle");
      expect(afterMessage.final?.persistence).toBeTruthy();
      expect(afterMessage.final?.persistence?.provider).toBe("codex");
      expect(afterMessage.final?.persistence?.sessionId).toBeTruthy();
      expect(
        (afterMessage.final?.persistence?.metadata as { conversationId?: string } | undefined)
          ?.conversationId,
      ).toBeTruthy();

      const handle = afterMessage.final!.persistence!;

      await ctx.client.deleteAgent(agent.id);

      const resumed = await ctx.client.resumeAgent(handle);
      expect(resumed.provider).toBe("codex");
      expect(resumed.cwd).toBe(cwd);
      await ctx.client.subscribeAgentTimeline(resumed.id, () => {}).ready;

      messages.length = 0;
      await ctx.client.sendMessage(resumed.id, "What did I ask you to say earlier?");
      const afterResume = await ctx.client.waitForFinish(resumed.id, 5_000);
      expect(afterResume.status).toBe("idle");

      const assistantText = extractAssistantText(messages, resumed.id);
      expect(assistantText.toLowerCase()).toContain("state saved");

      await ctx.client.deleteAgent(resumed.id);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 30_000);

  test("timeline survives daemon restart", async () => {
    const cwd = tmpCwd();
    const paseoHomeRoot = mkdtempSync(path.join(tmpdir(), "paseo-home-root-"));
    try {
      // Start daemon with a stable on-disk home so "restart" can observe persisted timeline.
      await ctx.cleanup();
      ctx = await createDaemonTestContext({ paseoHomeRoot, cleanup: false });
      unsubscribe?.();
      messages = [];
      unsubscribe = ctx.client.subscribeRawMessages((message) => {
        messages.push(message);
      });

      const agent = await ctx.client.createAgent({
        provider: "codex",
        cwd,
        title: "Restart Timeline Test Agent",
        modeId: "full-access",
      });
      const agentId = agent.id;

      messages.length = 0;
      await ctx.client.sendMessage(agentId, "Say 'timeline test' and nothing else");
      const afterMessage = await ctx.client.waitForFinish(agentId, 5_000);
      expect(afterMessage.status).toBe("idle");
      expect(afterMessage.final?.persistence).toBeTruthy();

      await ctx.cleanup();
      ctx = await createDaemonTestContext({ paseoHomeRoot, cleanup: false });
      unsubscribe?.();
      messages = [];
      unsubscribe = ctx.client.subscribeRawMessages((message) => {
        messages.push(message);
      });

      const timeline = await ctx.client.fetchAgentTimeline(agentId, {
        direction: "tail",
        limit: 0,
      });
      const timelineItems = timeline.entries.map((entry) => entry.item);
      expect(timelineItems.length).toBeGreaterThan(0);
      const assistantMessages = timelineItems.filter(
        (item): item is Extract<(typeof timelineItems)[number], { type: "assistant_message" }> =>
          item.type === "assistant_message",
      );
      expect(assistantMessages.length).toBeGreaterThan(0);
      expect(assistantMessages.map((item) => item.text).join("")).toBe("timeline test");
    } finally {
      await ctx.cleanup();
      cleaned = true;
      rmSync(cwd, { recursive: true, force: true });
      rmSync(paseoHomeRoot, { recursive: true, force: true });
    }
  }, 30_000);
});

async function readQueuedSteerImage(input: {
  client: DaemonClient;
  agentId: string;
  turnId: string | undefined;
  messageId: string;
}) {
  const { client, agentId, turnId, messageId } = input;
  const timeline = await client.fetchAgentTimeline(agentId);
  const rows = timeline.entries.filter(
    ({ item }) => item.type === "user_message" && item.clientMessageId === messageId,
  );
  expect(rows).toMatchObject([
    {
      turnId,
      item: { type: "user_message", text: "", messageId, imagePaths: [expect.any(String)] },
    },
  ]);
  const item = rows[0]?.item;
  const imagePath = item?.type === "user_message" ? item.imagePaths?.[0] : undefined;
  if (!imagePath) throw new Error("Expected a daemon image path");
  const file = await client.readFile(path.parse(imagePath).root, imagePath);
  if (file.kind !== "image") throw new Error("Expected a PNG from the daemon");
  return { file, imagePath };
}

test("durable queue synchronizes clients, admits one concurrent steer, and survives daemon restart", async () => {
  const root = path.resolve(mkdtempSync(path.join(tmpdir(), "paseo-durable-queue-")));
  const tempRoot = path.resolve(tmpdir());
  if (path.dirname(root) !== tempRoot || !path.basename(root).startsWith("paseo-durable-queue-")) {
    throw new Error(`Refusing unexpected test directory: ${root}`);
  }
  const cwd = path.join(root, "workspace");
  const staticDir = path.join(root, "static");
  mkdirSync(cwd);
  mkdirSync(staticDir);
  const finish = Promise.withResolvers<void>();
  const startedPrompts: string[] = [];
  const steeredPrompts: AgentPromptInput[] = [];
  let interrupts = 0;
  let context: DaemonTestContext | null = null;
  let observer: DaemonClient | null = null;
  let unsubscribeObserver: (() => void) | null = null;
  const failures: unknown[] = [];
  const clients = () =>
    createTestAgentClients({
      beforeTurnComplete: () => finish.promise,
      onStartTurn: (prompt) => {
        startedPrompts.push(String(prompt));
      },
      steerActiveTurn: async (prompt) => {
        steeredPrompts.push(prompt);
        return { status: "accepted" };
      },
      onInterrupt: () => {
        interrupts += 1;
      },
    });
  try {
    context = await createDaemonTestContext({
      paseoHomeRoot: root,
      staticDir,
      cleanup: false,
      agentClients: clients(),
    });
    expect(context.client.supportsDurableAgentQueue()).toBe(true);
    const agent = await context.client.createAgent({
      provider: "codex",
      cwd,
      title: "Durable queue",
      modeId: "full-access",
    });
    await context.client.sendAgentMessage(agent.id, "Keep working on the main task");
    const running = await context.client.waitForAgentUpsert(
      agent.id,
      (snapshot) => snapshot.status === "running",
      5_000,
    );
    const originalTurnId = running.activeTurn?.turnId;
    expect(originalTurnId).toBeTruthy();

    observer = new DaemonClient({
      url: `ws://127.0.0.1:${context.daemon.port}/ws`,
      appVersion: "0.13.2",
      reconnect: { enabled: false },
    });
    const updates: QueuedAgentMessage[][] = [];
    unsubscribeObserver = observer.subscribeRawMessages((message) => {
      if (
        message.type === "agent_update" &&
        message.payload.kind === "upsert" &&
        message.payload.agent.id === agent.id
      ) {
        updates.push(message.payload.agent.promptQueue ?? []);
      }
    });
    await observer.connect();
    await observer.fetchAgents({ subscribe: {} });
    const image = {
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGNQLDmvWHKeAUIBACRGBZGflvkuAAAAAElFTkSuQmCC",
    };
    const queued: QueuedAgentMessage = {
      id: "queued-steer",
      text: "",
      createdAt: new Date().toISOString(),
      status: "queued",
      error: null,
    };
    const admitted = await context.client.mutateAgentQueue(agent.id, {
      kind: "enqueue",
      message: { ...queued, images: [image] },
    });
    expect(admitted).toEqual([queued]);
    await expect
      .poll(() => updates.at(-1)?.map((message) => message.id), { timeout: 5_000 })
      .toEqual([queued.id]);

    const promotions = await Promise.allSettled([
      context.client.mutateAgentQueue(agent.id, {
        kind: "send",
        messageId: queued.id,
        behavior: "steer",
      }),
      observer.mutateAgentQueue(agent.id, {
        kind: "send",
        messageId: queued.id,
        behavior: "steer",
      }),
    ]);
    expect(promotions.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(promotions.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(steeredPrompts).toEqual([[{ type: "image", ...image }]]);
    expect(startedPrompts).toEqual(["Keep working on the main task"]);
    expect(interrupts).toBe(0);
    expect((await observer.fetchAgent({ agentId: agent.id }))?.agent.activeTurn?.turnId).toBe(
      originalTurnId,
    );
    await expect.poll(() => updates.at(-1), { timeout: 5_000 }).toEqual([]);

    const { imagePath, file } = await readQueuedSteerImage({
      client: observer,
      agentId: agent.id,
      turnId: originalTurnId,
      messageId: queued.id,
    });
    expect(Buffer.from(file.bytes)).toEqual(Buffer.from(image.data, "base64"));

    const remaining: QueuedAgentMessage = {
      id: "after-restart",
      text: "Run the final review",
      createdAt: new Date().toISOString(),
      status: "queued",
      error: null,
    };
    await observer.mutateAgentQueue(agent.id, { kind: "enqueue", message: remaining });
    await expect
      .poll(() => updates.at(-1)?.map((message) => message.id), { timeout: 5_000 })
      .toEqual([remaining.id]);
    unsubscribeObserver();
    unsubscribeObserver = null;
    await observer.close();
    observer = null;
    await context.cleanup();
    context = null;
    await rm(cwd, { recursive: true, maxRetries: 10, retryDelay: 100 });

    context = await createDaemonTestContext({
      paseoHomeRoot: root,
      staticDir,
      cleanup: false,
      agentClients: clients(),
    });
    const restored = await context.client.fetchAgent({ agentId: agent.id });
    expect(restored?.agent.status).toBe("closed");
    expect(restored?.agent.promptQueue).toEqual([remaining]);
    expect(steeredPrompts).toEqual([[{ type: "image", ...image }]]);
    expect(startedPrompts).toEqual(["Keep working on the main task"]);
    await context.client.fetchAgentTimeline(agent.id);
    const restoredFile = await context.client.readFile(path.parse(imagePath).root, imagePath);
    expect(restoredFile).toEqual(file);
    const edited = { ...remaining, text: "Review after restoring the workspace" };
    expect(
      await context.client.mutateAgentQueue(agent.id, {
        kind: "edit",
        messageId: remaining.id,
        text: edited.text,
      }),
    ).toEqual([edited]);
    expect((await context.client.fetchAgent({ agentId: agent.id }))?.agent.promptQueue).toEqual([
      edited,
    ]);
    expect(startedPrompts).toEqual(["Keep working on the main task"]);
    expect(
      await context.client.mutateAgentQueue(agent.id, { kind: "remove", messageId: remaining.id }),
    ).toEqual([]);
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      unsubscribeObserver?.();
      await observer?.close();
    } catch (error) {
      failures.push(error);
    }
    try {
      await context?.cleanup();
    } catch (error) {
      failures.push(error);
    }
    finish.resolve();
    try {
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "Durable queue test and cleanup failed");
}, 30_000);

function extractAssistantText(queue: SessionOutboundMessage[], agentId: string): string {
  const parts: string[] = [];
  for (const m of queue) {
    if (m.type !== "agent_stream") continue;
    if (m.payload.agentId !== agentId) continue;
    if (m.payload.event.type !== "timeline") continue;
    const item = m.payload.event.item;
    if (item.type === "assistant_message") {
      parts.push(item.text);
    }
  }
  return parts.join("");
}

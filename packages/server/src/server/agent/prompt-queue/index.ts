import type { AgentQueueMutation, QueuedAgentMessage } from "@getpaseo/protocol/messages";
import type { PromptQueueStorage } from "./store.js";

export interface PromptQueueAgentState {
  exists: boolean;
  canDrain: boolean;
}

export interface PromptQueueDependencies {
  storage: PromptQueueStorage;
  agentState(agentId: string): Promise<PromptQueueAgentState>;
  dispatch(
    agentId: string,
    message: QueuedAgentMessage,
    behavior: "steer" | "interrupt",
  ): Promise<void>;
  onError(error: unknown, agentId: string): void;
}

const UNKNOWN_DELIVERY =
  "Delivery outcome is unknown. Check the conversation before deleting this message or queuing it again.";
const MAX_QUEUE_PAYLOAD_BYTES = 16 * 1024 * 1024;
const MAX_QUEUE_TEXT_BYTES = 128 * 1024;

function assertQueueCapacity(messages: QueuedAgentMessage[]): void {
  const payloadBytes = Buffer.byteLength(JSON.stringify(messages), "utf8");
  const textBytes = messages.reduce(
    (bytes, message) => bytes + Buffer.byteLength(message.text, "utf8"),
    0,
  );
  if (payloadBytes > MAX_QUEUE_PAYLOAD_BYTES)
    throw new Error(
      "Queued attachments exceed the 16 MB queue limit. Send or remove an existing message first.",
    );
  if (textBytes > MAX_QUEUE_TEXT_BYTES)
    throw new Error(
      "Queued text exceeds the 128 KB queue limit. Send or remove an existing message first.",
    );
}

/** One daemon owns admission and dispatch, independent of connected clients. */
export class PromptQueue {
  readonly ready: Promise<void>;
  private queues: Record<string, QueuedAgentMessage[]> = {};
  private readonly listeners = new Set<(agentId: string) => void>();
  private readonly operations = new Map<string, Promise<unknown>>();
  private saveTail: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly dependencies: PromptQueueDependencies) {
    this.ready = this.restore();
  }

  private async restore(): Promise<void> {
    this.queues = await this.dependencies.storage.load();
    let interrupted = false;
    for (const [agentId, messages] of Object.entries(this.queues)) {
      const state = await this.dependencies.agentState(agentId);
      if (!state.exists) {
        delete this.queues[agentId];
        interrupted = true;
        continue;
      }
      for (const message of messages) {
        if (message.status !== "dispatching") continue;
        message.status = "failed";
        message.error = UNKNOWN_DELIVERY;
        interrupted = true;
      }
    }
    if (interrupted) await this.dependencies.storage.save(this.queues);
  }

  snapshot(agentId: string): QueuedAgentMessage[] {
    return this.messages(agentId).map(({ id, text, createdAt, status, error }) => ({
      id,
      text,
      createdAt,
      status,
      error,
    }));
  }

  private messages(agentId: string): QueuedAgentMessage[] {
    return this.queues[agentId] ?? [];
  }

  subscribe(listener: (agentId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async discard(agentId: string): Promise<void> {
    await this.ready;
    await this.serialize(agentId, () => this.commit(agentId, null));
  }

  async mutate(agentId: string, mutation: AgentQueueMutation): Promise<QueuedAgentMessage[]> {
    await this.ready;
    return this.serialize(agentId, async () => {
      if (this.stopped) throw new Error("The host is shutting down.");
      const state = await this.dependencies.agentState(agentId);
      if (!state.exists) throw new Error("Agent not found.");
      if (mutation.kind === "send") {
        await this.dispatch(agentId, mutation.messageId, mutation.behavior);
        return this.snapshot(agentId);
      }
      const current = this.messages(agentId);
      const next = current.slice();
      if (mutation.kind === "enqueue") {
        const existing = current.find((message) => message.id === mutation.message.id);
        if (existing) {
          if (
            existing.text !== mutation.message.text ||
            JSON.stringify(existing.images) !== JSON.stringify(mutation.message.images) ||
            JSON.stringify(existing.attachments) !== JSON.stringify(mutation.message.attachments)
          ) {
            throw new Error("Queued message identity already belongs to another message.");
          }
          return this.snapshot(agentId);
        }
        if (current.length >= 64) throw new Error("The message queue is full.");
        next.push({ ...mutation.message, status: "queued", error: null });
      } else {
        const index = current.findIndex((message) => message.id === mutation.messageId);
        if (index < 0) throw new Error("The queued message was already changed on another device.");
        const message = next[index]!;
        if (message.status === "dispatching") throw new Error("This message is being sent.");
        if (mutation.kind === "remove") next.splice(index, 1);
        if (mutation.kind === "edit") {
          if (message.status === "failed") throw new Error(UNKNOWN_DELIVERY);
          next[index] = { ...message, text: mutation.text };
        }
        if (mutation.kind === "move") {
          const target = index + (mutation.direction === "up" ? -1 : 1);
          if (target >= 0 && target < next.length) {
            next[index] = next[target]!;
            next[target] = message;
          }
        }
      }
      assertQueueCapacity(next);
      await this.commit(agentId, next);
      this.drain(agentId);
      return this.snapshot(agentId);
    });
  }

  drain(agentId: string): void {
    if (this.stopped) return;
    void this.ready
      .then(() =>
        this.serialize(agentId, async () => {
          if (this.stopped) return;
          const state = await this.dependencies.agentState(agentId);
          const first = this.messages(agentId)[0];
          if (!state.canDrain || first?.status !== "queued") return;
          await this.dispatch(agentId, first.id, "steer");
        }),
      )
      .catch((error) => this.dependencies.onError(error, agentId));
  }

  private async dispatch(
    agentId: string,
    messageId: string,
    behavior: "steer" | "interrupt",
  ): Promise<void> {
    const message = this.messages(agentId).find((item) => item.id === messageId);
    if (!message) throw new Error("The queued message was already sent or removed.");
    if (message.status !== "queued")
      throw new Error(message.error ?? "This message is already being sent.");
    const claimed = { ...message, status: "dispatching" as const };
    await this.commit(
      agentId,
      this.messages(agentId).map((item) => (item.id === messageId ? claimed : item)),
    );
    try {
      const state = await this.dependencies.agentState(agentId);
      if (!state.exists) throw new Error("The agent is being deleted.");
      await this.dependencies.dispatch(agentId, message, behavior);
    } catch (error) {
      const failed = { ...message, status: "failed" as const, error: UNKNOWN_DELIVERY };
      await this.commit(
        agentId,
        this.messages(agentId).map((item) => (item.id === messageId ? failed : item)),
      );
      throw error;
    }
    await this.commit(
      agentId,
      this.messages(agentId).filter((item) => item.id !== messageId),
    );
    this.drain(agentId);
  }

  private commit(agentId: string, messages: QueuedAgentMessage[] | null): Promise<void> {
    const operation = this.saveTail
      .catch(() => undefined)
      .then(async () => {
        const nextQueues = { ...this.queues };
        if (messages === null) delete nextQueues[agentId];
        else nextQueues[agentId] = messages;
        await this.dependencies.storage.save(nextQueues);
        this.queues = nextQueues;
        for (const listener of this.listeners) listener(agentId);
        return undefined;
      });
    this.saveTail = operation;
    return operation;
  }

  private serialize<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.operations.get(agentId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.operations.set(agentId, next);
    void next
      .finally(() => {
        if (this.operations.get(agentId) === next) this.operations.delete(agentId);
      })
      .catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    this.stopped = true;
    await this.ready;
    await Promise.allSettled(this.operations.values());
    await this.saveTail;
    this.listeners.clear();
  }
}

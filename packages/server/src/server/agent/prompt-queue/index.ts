import type { AgentQueueMutation, QueuedAgentMessage } from "@getpaseo/protocol/messages";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import {
  StoredQueuedMessageSchema,
  type PromptQueueStorage,
  type StoredQueuedMessage,
} from "./store.js";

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
  onError(error: unknown, agentId?: string): void;
}

export class QueuedPromptNotSentError extends Error {
  constructor(
    cause: unknown,
    readonly scope: "agent" | "message" = "agent",
  ) {
    super(`Message was not sent. ${getErrorMessage(cause)}`, {
      cause,
    });
  }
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
  private queues: Record<string, StoredQueuedMessage[]> = {};
  private readonly listeners = new Set<(agentId: string) => void>();
  private readonly operations = new Map<string, Promise<unknown>>();
  private saveTail: Promise<void> = Promise.resolve();
  private stopped = false;
  private restoreError: Error | null = null;

  constructor(private readonly dependencies: PromptQueueDependencies) {
    this.ready = this.restore().catch((cause: unknown) => {
      this.restoreError = new Error("The host could not restore the message queue.", { cause });
      this.dependencies.onError(this.restoreError);
    });
  }

  private async restore(): Promise<void> {
    const queues = await this.dependencies.storage.load();
    let needsSave = false;
    for (const messages of Object.values(queues)) {
      for (const message of messages) {
        if (message.status !== "dispatching") continue;
        message.status = "failed";
        message.error = UNKNOWN_DELIVERY;
        delete message.failureScope;
        needsSave = true;
      }
    }
    // Publish readable messages even if reconciliation fails and the queue becomes read-only.
    this.queues = queues;
    for (const agentId of Object.keys(queues)) {
      if ((await this.dependencies.agentState(agentId)).exists) continue;
      delete queues[agentId];
      needsSave = true;
    }
    if (needsSave) await this.dependencies.storage.save(queues);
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

  private messages(agentId: string): StoredQueuedMessage[] {
    return this.queues[agentId] ?? [];
  }

  subscribe(listener: (agentId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async discard(agentId: string): Promise<void> {
    await this.ready;
    if (this.restoreError) return; // Restore prunes deleted agents when storage is readable again.
    await this.commit(agentId, null);
  }

  async mutate(agentId: string, mutation: AgentQueueMutation): Promise<QueuedAgentMessage[]> {
    await this.ready;
    if (this.restoreError) throw this.restoreError;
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
        const queued = StoredQueuedMessageSchema.parse({
          ...mutation.message,
          status: "queued",
          error: null,
          failureScope: undefined,
        });
        const existing = current.find((message) => message.id === queued.id);
        if (existing) {
          if (
            existing.text !== queued.text ||
            JSON.stringify(existing.images) !== JSON.stringify(queued.images) ||
            JSON.stringify(existing.attachments) !== JSON.stringify(queued.attachments)
          ) {
            throw new Error("Queued message identity already belongs to another message.");
          }
          return this.snapshot(agentId);
        }
        if (current.length >= 64) throw new Error("The message queue is full.");
        next.push(queued);
      } else {
        const index = current.findIndex((message) => message.id === mutation.messageId);
        if (index < 0) throw new Error("The queued message was already changed on another device.");
        const message = next[index]!;
        if (message.status === "dispatching") throw new Error("This message is being sent.");
        if (mutation.kind === "remove") next.splice(index, 1);
        if (mutation.kind === "edit") {
          if (message.status === "failed") throw new Error(message.error ?? UNKNOWN_DELIVERY);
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
          if (this.stopped || this.restoreError) return;
          const state = await this.dependencies.agentState(agentId);
          if (!state.canDrain) return;
          const messages = this.messages(agentId);
          if (messages.some((message) => message.status === "failed" && !message.failureScope))
            return;
          const first = messages.find((message) => message.status !== "failed");
          if (first?.status === "queued") await this.dispatch(agentId, first.id, "steer");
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
    let dispatchStarted = false;
    try {
      const state = await this.dependencies.agentState(agentId);
      if (!state.exists) throw new Error("The agent is being deleted.");
      dispatchStarted = true;
      await this.dependencies.dispatch(agentId, message, behavior);
    } catch (cause) {
      const error = dispatchStarted ? cause : new QueuedPromptNotSentError(cause);
      const notSent = error instanceof QueuedPromptNotSentError ? error : null;
      const failed: StoredQueuedMessage = {
        ...message,
        status: "failed",
        error: notSent?.message ?? UNKNOWN_DELIVERY,
        failureScope: notSent?.scope === "message" ? "message" : undefined,
      };
      await this.commit(
        agentId,
        this.messages(agentId).map((item) => (item.id === messageId ? failed : item)),
      );
      if (failed.failureScope === "message") this.drain(agentId);
      throw error;
    }
    await this.commit(
      agentId,
      this.messages(agentId).filter((item) => item.id !== messageId),
    );
    this.drain(agentId);
  }

  private commit(agentId: string, messages: StoredQueuedMessage[] | null): Promise<void> {
    const operation = this.saveTail.then(async () => {
      // Deletion can purge the queue while a provider is acknowledging a send.
      // A later write may create a queue only while the agent still exists.
      if (!this.queues[agentId]) {
        if (!messages?.length) return;
        if (!(await this.dependencies.agentState(agentId)).exists)
          throw new Error("Agent not found.");
      }
      const nextQueues = { ...this.queues };
      if (messages?.length) nextQueues[agentId] = messages;
      else delete nextQueues[agentId];
      await this.dependencies.storage.save(nextQueues);
      this.queues = nextQueues;
      for (const listener of this.listeners) listener(agentId);
      return undefined;
    });
    this.saveTail = operation.catch(() => undefined);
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

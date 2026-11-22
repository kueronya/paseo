/* eslint-disable unicorn/require-post-message-target-origin -- VS Code IPC is not Window.postMessage. */
import { useSyncExternalStore } from "react";
import { Buffer } from "buffer";
import { isWeb } from "@/constants/platform";
import type { EmbeddedEvent, EmbeddedRequest } from "../../../vscode/src/embedded-contract";
import type { ChatEditorState, ViewSnapshot, WebviewMessage } from "../../../vscode/src/messages";
import type {
  WebSocketFactory,
  WebSocketLike,
} from "@getpaseo/client/internal/daemon-client-transport-types";

declare function acquireVsCodeApi(): {
  postMessage(message: EmbeddedRequest | WebviewMessage): void;
  setState(state: ChatEditorState): void;
};
const api = acquireVsCodeApi();
let snapshot: ViewSnapshot | null = null;
const listeners = new Set<() => void>();
const eventListeners = new Set<(event: EmbeddedEvent) => void>();
const storage = new Map<string, string>();
const sockets = new Map<string, EmbeddedSocket>();
const pendingWrites = new Map<string, { resolve(): void; reject(error: Error): void }>();
const storageTasks = new Set<Promise<void>>();
const storageErrors = new Map<string, unknown>();
let initialized: () => void;
const ready = new Promise<void>((resolve) => {
  initialized = resolve;
});

function receive(event: MessageEvent<EmbeddedEvent>): void {
  const message = event.data;
  if (message.type === "embedded.init") {
    for (const [key, value] of Object.entries(message.storage)) storage.set(key, value);
    // This embedded client has one host, configured through VS Code settings.
    // Rebuild its registry from the host hint instead of retaining other hosts.
    storage.delete("@paseo:daemon-registry");
    initialized();
    receiveSnapshot(message.snapshot);
  } else if (message.type === "snapshot") receiveSnapshot(message);
  else if (message.type === "embedded.socket.event")
    sockets.get(message.socketId)?.receive(message);
  else if (message.type === "embedded.storage.result") {
    const pending = pendingWrites.get(message.requestId);
    pendingWrites.delete(message.requestId);
    if (message.error) pending?.reject(new Error(message.error));
    else pending?.resolve();
  } else if (message.type === "embedded.storage.changed") {
    if (message.value === null) storage.delete(message.key);
    else storage.set(message.key, message.value);
  }
  for (const listener of eventListeners) listener(message);
}

function receiveSnapshot(next: ViewSnapshot): void {
  snapshot = next;
  if (next.editor) api.setState(next.editor);
  for (const listener of listeners) listener();
}

export function post(message: EmbeddedRequest | WebviewMessage): void {
  api.postMessage(message);
}
export function onHostEvent(listener: (event: EmbeddedEvent) => void): () => void {
  eventListeners.add(listener);
  return () => {
    eventListeners.delete(listener);
  };
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useEmbeddedSnapshot(): ViewSnapshot | null {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export const embeddedStorage = {
  async getItem(key: string): Promise<string | null> {
    await ready;
    return storage.get(key) ?? null;
  },
  async setItem(key: string, value: string): Promise<void> {
    await writeStorage(key, value);
  },
  async removeItem(key: string): Promise<void> {
    await writeStorage(key, null);
  },
  async getAllKeys(): Promise<string[]> {
    await ready;
    return [...storage.keys()];
  },
  async multiGet(keys: string[]): Promise<[string, string | null][]> {
    return Promise.all(keys.map(async (key) => [key, await embeddedStorage.getItem(key)]));
  },
  async multiSet(entries: [string, string][]): Promise<void> {
    await Promise.all(entries.map(([key, value]) => writeStorage(key, value)));
  },
  async multiRemove(keys: string[]): Promise<void> {
    await Promise.all(keys.map((key) => writeStorage(key, null)));
  },
};
function writeStorage(key: string, value: string | null): Promise<void> {
  const task = commitStorage(key, value).then(
    () => {
      storageErrors.delete(key);
      return;
    },
    (error: unknown) => {
      storageErrors.set(key, error);
      throw error;
    },
  );
  storageTasks.add(task);
  void task.finally(() => storageTasks.delete(task)).catch(() => {});
  return task;
}
export async function flushEmbeddedStorage(): Promise<void> {
  while (storageTasks.size) await Promise.all(storageTasks);
  if (storageErrors.size) throw storageErrors.values().next().value;
}
async function commitStorage(key: string, value: string | null): Promise<void> {
  await ready;
  if (value === null) storage.delete(key);
  else storage.set(key, value);
  const requestId = crypto.randomUUID();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingWrites.delete(requestId);
      reject(
        new Error(
          "VS Code did not confirm saving the draft. Try again before switching workspaces.",
        ),
      );
    }, 10_000);
    pendingWrites.set(requestId, {
      resolve: () => {
        clearTimeout(timer);
        resolve();
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    post({ type: "embedded.storage.set", requestId, key, value });
  });
}

class EmbeddedSocket implements WebSocketLike {
  readonly id = crypto.randomUUID();
  readyState = 0;
  binaryType = "arraybuffer";
  private readonly handlers = new Map<string, Set<(event: unknown) => void>>();
  constructor(url: string) {
    sockets.set(this.id, this);
    post({ type: "embedded.socket.open", socketId: this.id, url });
  }
  addEventListener(event: string, handler: (event: unknown) => void): void {
    const handlers = this.handlers.get(event) ?? new Set();
    handlers.add(handler);
    this.handlers.set(event, handlers);
  }
  removeEventListener(event: string, handler: (event: unknown) => void): void {
    this.handlers.get(event)?.delete(handler);
  }
  send(data: string | Uint8Array | ArrayBuffer): void {
    const binary = typeof data !== "string";
    const text =
      typeof data === "string"
        ? data
        : Buffer.from(
            new Uint8Array(
              data instanceof ArrayBuffer
                ? data
                : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
            ),
          ).toString("base64");
    post({ type: "embedded.socket.send", socketId: this.id, data: text, binary });
  }
  close(): void {
    this.readyState = 2;
    post({ type: "embedded.socket.close", socketId: this.id });
  }
  receive(event: Extract<EmbeddedEvent, { type: "embedded.socket.event" }>): void {
    if (event.event === "open") this.readyState = 1;
    if (event.event === "close") {
      this.readyState = 3;
      sockets.delete(this.id);
    }
    let payload: unknown = {};
    if (event.event === "message") {
      const data = event.data ?? "";
      payload = { data: event.binary ? Uint8Array.from(Buffer.from(data, "base64")).buffer : data };
    }
    for (const handler of this.handlers.get(event.event) ?? []) handler(payload);
  }
}
export const embeddedWebSocketFactory: WebSocketFactory = (url) => new EmbeddedSocket(url);
if (isWeb) window.addEventListener("message", receive);
post({ type: "embedded.ready" });

/* eslint-disable unicorn/require-post-message-target-origin -- VS Code IPC is not Window.postMessage. */
import * as vscode from "vscode";
import { WebSocket } from "ws";
import { readFile } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import {
  EmbeddedRequestSchema,
  type EmbeddedEvent,
  type EmbeddedRequest,
} from "./embedded-contract";
import type { ViewSnapshot } from "./messages";
import { mergeDraftStorage } from "./embedded-storage";

const STORAGE_PREFIX = "paseo.embedded:";
function endpointIdentity(url: URL): string {
  const host = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    ? "loopback"
    : url.hostname;
  return `${url.protocol}//${host}:${url.port}`;
}
// One queue across sidebar and editor views, so concurrent checkpoints merge
// against the latest committed value rather than replacing each other.
let storageWrites: Promise<void> = Promise.resolve();
export interface EmbeddedHostOptions {
  context: vscode.ExtensionContext;
  snapshot(): ViewSnapshot;
  connection(): Promise<{ url: string; password: string | undefined }>;
  action(message: EmbeddedRequest): Promise<void>;
  report(error: unknown): void;
  broadcast(event: EmbeddedEvent, source: vscode.Webview): void;
}
export interface EmbeddedHost extends vscode.Disposable {
  checkpoint(): Promise<void>;
  addSelection(text: string): Promise<void>;
}

export function attachEmbeddedHost(
  webview: vscode.Webview,
  options: EmbeddedHostOptions,
): EmbeddedHost {
  const sockets = new Map<string, WebSocket>();
  let disposed = false;
  let surfaceReady = false;
  const requests = new Map<
    string,
    {
      event: EmbeddedEvent;
      resolve(): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  function request(
    event: Extract<EmbeddedEvent, { type: "embedded.flush" | "embedded.selection" }>,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        requests.delete(event.requestId);
        reject(new Error("Paseo could not save this view. Try again before switching workspaces."));
      }, 15_000);
      requests.set(event.requestId, { event, resolve, reject, timer });
      if (surfaceReady) send(event);
    });
  }
  function send(event: EmbeddedEvent): void {
    if (!disposed) void webview.postMessage(event);
  }
  function closeSockets(): void {
    for (const socket of sockets.values()) socket.close();
    sockets.clear();
  }
  async function writeStorage(
    message: Extract<EmbeddedRequest, { type: "embedded.storage.set" }>,
  ): Promise<void> {
    try {
      const key = STORAGE_PREFIX + message.key;
      const previous = options.context.globalState.get<string>(key);
      const value =
        message.key === "paseo-drafts" && message.value !== null
          ? mergeDraftStorage(previous, message.value)
          : message.value;
      await options.context.globalState.update(key, value ?? undefined);
      if (previous !== value) {
        const event = { type: "embedded.storage.changed", key: message.key, value } as const;
        options.broadcast(event, webview);
        send(event);
      }
      send({ type: "embedded.storage.result", requestId: message.requestId, error: null });
    } catch (error) {
      send({
        type: "embedded.storage.result",
        requestId: message.requestId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  async function openSocket(
    message: Extract<EmbeddedRequest, { type: "embedded.socket.open" }>,
  ): Promise<void> {
    const connection = await options.connection();
    if (disposed) return;
    const requested = new URL(message.url);
    const configured = new URL(connection.url);
    if (endpointIdentity(requested) !== endpointIdentity(configured)) {
      options.report(
        new Error(
          `The embedded view requested a different daemon (${requested.host}). Check paseo.daemonUrl.`,
        ),
      );
      send({ type: "embedded.socket.event", socketId: message.socketId, event: "error" });
      send({ type: "embedded.socket.event", socketId: message.socketId, event: "close" });
      return;
    }
    const headers = connection.password
      ? { Authorization: `Bearer ${connection.password}` }
      : undefined;
    const socket = new WebSocket(connection.url, { headers });
    sockets.get(message.socketId)?.close();
    sockets.set(message.socketId, socket);
    socket.on("open", () =>
      send({ type: "embedded.socket.event", socketId: message.socketId, event: "open" }),
    );
    socket.on("message", (data, binary) => {
      let bytes: Buffer;
      if (Array.isArray(data)) bytes = Buffer.concat(data);
      else if (data instanceof ArrayBuffer) bytes = Buffer.from(data);
      else bytes = data;
      send({
        type: "embedded.socket.event",
        socketId: message.socketId,
        event: "message",
        data: bytes.toString(binary ? "base64" : "utf8"),
        binary,
      });
    });
    socket.on("error", (error) => {
      options.report(error);
      send({ type: "embedded.socket.event", socketId: message.socketId, event: "error" });
    });
    socket.on("close", (code, reason) => {
      if (code !== 1000 && code !== 1005)
        options.report(new Error(`Paseo connection closed (${code}): ${reason.toString()}`));
      if (sockets.get(message.socketId) === socket) sockets.delete(message.socketId);
      send({ type: "embedded.socket.event", socketId: message.socketId, event: "close" });
    });
  }
  async function receive(message: EmbeddedRequest): Promise<void> {
    if (message.type === "embedded.ready") {
      surfaceReady = false;
      closeSockets();
      const storage: Record<string, string> = {};
      for (const key of options.context.globalState.keys()) {
        if (!key.startsWith(STORAGE_PREFIX)) continue;
        const value = options.context.globalState.get<string>(key);
        if (value !== undefined) storage[key.slice(STORAGE_PREFIX.length)] = value;
      }
      send({ type: "embedded.init", snapshot: options.snapshot(), storage });
    } else if (message.type === "embedded.surface.ready") {
      if (!surfaceReady) {
        surfaceReady = true;
        for (const pending of requests.values()) send(pending.event);
      }
    } else if (message.type === "embedded.action.result") {
      const pending = requests.get(message.requestId);
      if (pending) {
        requests.delete(message.requestId);
        clearTimeout(pending.timer);
        if (message.error) pending.reject(new Error(message.error));
        else pending.resolve();
      }
    } else if (message.type === "embedded.socket.open") {
      await openSocket(message);
    } else if (message.type === "embedded.socket.send") {
      const socket = sockets.get(message.socketId);
      if (socket?.readyState === WebSocket.OPEN)
        socket.send(message.binary ? Buffer.from(message.data, "base64") : message.data);
    } else if (message.type === "embedded.socket.close") sockets.get(message.socketId)?.close();
    else if (message.type === "embedded.storage.set") {
      storageWrites = storageWrites.then(() => writeStorage(message));
      await storageWrites;
    } else await options.action(message);
  }
  const subscription = webview.onDidReceiveMessage((raw: unknown) => {
    const parsed = EmbeddedRequestSchema.safeParse(raw);
    if (parsed.success) void receive(parsed.data).catch(options.report);
  });
  const disposable = new vscode.Disposable(() => {
    disposed = true;
    for (const pending of requests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("The Paseo view closed before its draft was saved."));
    }
    requests.clear();
    subscription.dispose();
    closeSockets();
  });
  return {
    dispose: () => disposable.dispose(),
    checkpoint: () => request({ type: "embedded.flush", requestId: randomUUID() }),
    addSelection: (text) => request({ type: "embedded.selection", requestId: randomUUID(), text }),
  };
}

export async function embeddedHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
): Promise<string> {
  const directory = vscode.Uri.joinPath(extensionUri, "dist", "ui");
  const html = await readFile(vscode.Uri.joinPath(directory, "index.html").fsPath, "utf8");
  const base = webview.asWebviewUri(directory).toString() + "/";
  const nonce = randomBytes(24).toString("base64");
  const csp = `default-src 'none'; base-uri ${webview.cspSource}; script-src ${webview.cspSource} 'nonce-${nonce}'; style-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} data: blob: https:; font-src ${webview.cspSource} data:; connect-src ${webview.cspSource} data: blob:; worker-src blob:;`;
  return html
    .replace(
      "<head>",
      `<head><meta http-equiv="Content-Security-Policy" content="${csp}"><base href="${base}">`,
    )
    .replace(/<script\b/g, `<script nonce="${nonce}"`);
}

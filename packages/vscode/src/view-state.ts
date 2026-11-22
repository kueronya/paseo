import path from "node:path";
import type { PaseoWorkspace } from "@getpaseo/client";
import {
  ChatViewStateSchema,
  WorkspaceViewStateSchema,
  type ChatViewState,
  type WorkspaceViewState,
} from "./messages";

export interface StateStorage {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
}

export class ViewStateStore {
  private readonly states = new Map<string, WorkspaceViewState>();
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly storage: StateStorage) {}

  workspace(serverId: string, workspaceId: string): WorkspaceViewState {
    const key = JSON.stringify([serverId, workspaceId]);
    const existing = this.states.get(key);
    if (existing) return existing;
    const parsed = WorkspaceViewStateSchema.safeParse(this.storage.get(key));
    const value = parsed.success ? parsed.data : WorkspaceViewStateSchema.parse({});
    this.states.set(key, value);
    return value;
  }

  chat(serverId: string, workspaceId: string, chatId: string): ChatViewState {
    return this.workspace(serverId, workspaceId).chats[chatId] ?? ChatViewStateSchema.parse({});
  }

  save(serverId: string, workspaceId: string): Promise<void> {
    const key = JSON.stringify([serverId, workspaceId]);
    const snapshot = structuredClone(this.workspace(serverId, workspaceId));
    const write = this.writes.then(() => this.storage.update(key, snapshot));
    // Keep later edits writable after a failure; callers still observe this write's rejection.
    this.writes = write.catch(() => {});
    return write;
  }

  flush(): Promise<void> {
    return this.writes;
  }
}

export function sameDirectory(left: string, right: string, platform = process.platform): boolean {
  const paths = platform === "win32" ? path.win32 : path.posix;
  let a = paths.resolve(left);
  let b = paths.resolve(right);
  if (platform === "win32") {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  return a === b;
}

export function workspaceDirectory(workspace: PaseoWorkspace): string {
  return workspace.workspaceDirectory ?? workspace.projectRootPath;
}

export function selectWorkspace(options: {
  workspaces: PaseoWorkspace[];
  directory: string | null;
  rememberedId: string | null;
}): PaseoWorkspace | null {
  if (!options.directory) return null;
  const matches = options.workspaces.filter((workspace) =>
    sameDirectory(workspaceDirectory(workspace), options.directory!),
  );
  return matches.find((workspace) => workspace.id === options.rememberedId) ?? matches[0] ?? null;
}

import { expect, test } from "vitest";
import { ViewStateStore, sameDirectory } from "./view-state";
import { WorkspaceHandoffs } from "./workspace-windows";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("restores separate chat drafts for same-directory workspaces and different hosts", async () => {
  const saved = new Map<string, unknown>();
  const storage = {
    get: (key: string) => saved.get(key),
    update: async (key: string, value: unknown) => {
      saved.set(key, value);
    },
  };
  const first = new ViewStateStore(storage);
  const workspace = first.workspace("host-a", "workspace-one");
  workspace.selectedAgentId = "chat-b";
  workspace.chats["chat-a"] = {
    draft: "Review the diff",
    messageId: "send-a",
    scrollTop: 215,
    followTail: false,
  };
  workspace.chats["chat-b"] = {
    draft: "Add tests",
    messageId: "send-b",
    scrollTop: 0,
    followTail: true,
  };
  await first.save("host-a", "workspace-one");
  const restored = new ViewStateStore(storage);
  expect(restored.workspace("host-a", "workspace-one")).toEqual(workspace);
  expect(restored.workspace("host-a", "workspace-two").chats).toEqual({});
  expect(restored.workspace("host-b", "workspace-one").chats).toEqual({});
});

test("recognizes Windows paths without conflating separate worktrees", () => {
  expect(sameDirectory("C:\\Projects\\Paseo", "c:/projects/paseo/", "win32")).toBe(true);
  expect(sameDirectory("C:\\Projects\\Paseo", "C:\\Projects\\Paseo-fix", "win32")).toBe(false);
  expect(sameDirectory("/work/Paseo", "/work/paseo", "linux")).toBe(false);
});

test("an already-running window receives new handoffs without reloading its extension host", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-window-handoff-"));
  const source = new WorkspaceHandoffs(directory);
  const destination = new WorkspaceHandoffs(directory);
  const workspace = path.join(directory, "project");
  try {
    expect(await destination.read(workspace)).toBeNull();
    const selection = { serverId: "host", workspaceId: "workspace", agentId: "chat-one" };
    await source.write(workspace, selection);
    const first = await destination.read(path.join(workspace, "."));
    expect(first).toEqual({ ...selection, id: expect.any(String) });
    expect(await destination.read(path.join(directory, "other-worktree"))).toBeNull();
    if (!first) throw new Error("Expected a workspace handoff");
    await source.write(workspace, { ...selection, agentId: "chat-two" });
    await destination.complete(workspace, first.id);
    const second = await destination.read(workspace);
    expect(second).toEqual({ ...selection, agentId: "chat-two", id: expect.any(String) });
    if (!second) throw new Error("Expected the newer handoff");
    await destination.complete(workspace, second.id);
    expect(await destination.read(workspace)).toBeNull();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

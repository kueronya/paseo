import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createPaseoClient } from "@getpaseo/client";
import { PaseoController } from "../../../../vscode/src/controller.js";
import { ViewStateStore } from "../../../../vscode/src/view-state.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";

test("VS Code restores workspace chats and observes another client's messages without owning agent lifetime", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "paseo-vscode-"));
  const daemon = await createTestPaseoDaemon();
  const url = `ws://127.0.0.1:${daemon.port}/ws`;
  const mobile = createPaseoClient({ url, appVersion: "0.9.2" });
  const saved = new Map<string, unknown>();
  const storage = {
    get: (key: string) => saved.get(key),
    update: async (key: string, value: unknown) => {
      saved.set(key, value);
    },
  };
  let remembered: string | null = null;
  const host = {
    directory: () => cwd,
    rememberedWorkspace: () => remembered,
    rememberWorkspace: async (_serverId: string, id: string) => {
      remembered = id;
    },
    changed: () => {},
    log: () => {},
    attention: () => {},
  };
  let controller = new PaseoController(new ViewStateStore(storage), host);
  try {
    await mobile.connect();
    const workspace = await mobile.workspaces.open(cwd);
    const second = await mobile.workspaces.create({
      source: { kind: "directory", path: cwd },
      title: "Separate workspace",
    });
    remembered = workspace.id;
    await controller.connect({ url, version: "0.9.2" });
    expect(controller.serverId).toBe(mobile.getServerInfo()?.serverId);
    expect(controller.workspace?.id).toBe(workspace.id);
    await controller.prepareChat({ provider: "codex/gpt-5.4-mini", modeId: "full-access" });
    await controller.send({
      type: "send",
      workspaceId: workspace.id,
      agentId: null,
      text: "Say hello",
      messageId: "vscode-first",
    });
    const firstAgent = controller.selectedAgentId();
    expect(firstAgent).not.toBeNull();
    if (!firstAgent) throw new Error("Expected created chat");
    await expect
      .poll(() =>
        controller
          .snapshot()
          .timeline.entries.filter((entry) => entry.item.type === "assistant_message")
          .map((entry) => (entry.item.type === "assistant_message" ? entry.item.text : ""))
          .join(""),
      )
      .toBe("Hello world");
    await mobile.agents
      .ref(firstAgent)
      .send("Another device says hello", { messageId: "mobile-first" });
    await expect
      .poll(() =>
        controller
          .snapshot()
          .timeline.entries.filter((entry) => entry.item.type === "user_message")
          .map((entry) => (entry.item.type === "user_message" ? entry.item.text : "")),
      )
      .toEqual(["Say hello", "Another device says hello"]);
    await controller.prepareChat({ provider: "claude/haiku", modeId: "full-access" });
    await controller.send({
      type: "send",
      workspaceId: workspace.id,
      agentId: null,
      text: "Second conversation",
      messageId: "vscode-second",
    });
    const secondAgent = controller.selectedAgentId();
    expect(controller.snapshot().agents.map((agent) => agent.id)).toEqual(
      expect.arrayContaining([firstAgent, secondAgent]),
    );
    await controller.selectChat(firstAgent);
    await controller.saveView({
      type: "saveView",
      workspaceId: workspace.id,
      chatId: firstAgent,
      view: {
        draft: "Unsaved next prompt",
        messageId: "draft-id",
        scrollTop: 120,
        followTail: false,
      },
    });
    controller.page = "workspaces";
    expect(controller.snapshot().page).toBe("workspaces");
    expect(controller.snapshot().workspace?.id).toBe(workspace.id);
    expect(controller.snapshot().activeAgent?.id).toBe(firstAgent);
    expect(controller.snapshot().view.draft).toBe("Unsaved next prompt");
    expect(
      controller.snapshot({
        serverId: controller.serverId!,
        workspaceId: workspace.id,
        target: { kind: "agent", agentId: firstAgent },
      }).page,
    ).toBe("chat");
    controller.matchWorkspace();
    expect(controller.snapshot().page).toBe("workspaces");
    const otherWorkspace = await second.refresh();
    if (!otherWorkspace) throw new Error("Expected second workspace");
    await controller.useWorkspace(otherWorkspace);
    expect(controller.snapshot().page).toBe("workspaces");
    expect(controller.snapshot().agents).toEqual([]);
    expect(
      controller.snapshot({
        serverId: controller.serverId!,
        workspaceId: workspace.id,
        target: { kind: "agent", agentId: firstAgent },
      }).activeAgent,
    ).toBeNull();
    const original = await workspace.refresh();
    if (!original) throw new Error("Expected original workspace");
    await controller.useWorkspace(original);
    expect(controller.snapshot().activeAgent?.id).toBe(firstAgent);
    expect(controller.snapshot().view.draft).toBe("Unsaved next prompt");
    expect(
      controller.snapshot({
        serverId: controller.serverId!,
        workspaceId: workspace.id,
        target: { kind: "agent", agentId: firstAgent },
      }).activeAgent?.id,
    ).toBe(firstAgent);
    expect(
      controller.snapshot({
        serverId: "another-daemon",
        workspaceId: workspace.id,
        target: { kind: "agent", agentId: firstAgent },
      }).activeAgent,
    ).toBeNull();
    const firstDraftId = await controller.createDraft();
    const secondDraftId = await controller.createDraft();
    const firstDraftEditor = {
      serverId: controller.serverId!,
      workspaceId: workspace.id,
      target: { kind: "draft", draftId: firstDraftId } as const,
    };
    expect(controller.snapshot(firstDraftEditor)).toMatchObject({
      surface: "editor",
      page: "chat",
      draftId: firstDraftId,
      activeAgent: null,
      workspace: { id: workspace.id },
    });
    expect(controller.snapshot().draftId).toBe(secondDraftId);
    expect(controller.snapshot().page).toBe("workspaces");
    await controller.selectDraft(firstDraftId);
    expect(controller.snapshot().draftId).toBe(firstDraftId);
    expect(
      controller.snapshot({ ...firstDraftEditor, serverId: "another-host" }).workspace,
    ).toBeNull();
    await controller.selectChat(firstAgent);
    await controller.disconnect();
    expect((await mobile.agents.ref(firstAgent).refresh())?.agent.archivedAt).toBeNull();
    controller = new PaseoController(new ViewStateStore(storage), host);
    await controller.connect({ url, version: "0.9.2" });
    expect(controller.snapshot().page).toBe("workspaces");
    expect(controller.snapshot().activeAgent?.id).toBe(firstAgent);
    expect(controller.snapshot().view).toEqual({
      draft: "Unsaved next prompt",
      messageId: "draft-id",
      scrollTop: 120,
      followTail: false,
    });
    await controller.requireClient().agents.ref(firstAgent).interrupt();
    await controller.perform("Failed send", async () => {
      await controller.send({
        type: "send",
        workspaceId: "wrong-workspace",
        agentId: firstAgent,
        text: "Do not send",
        messageId: "wrong",
      });
    });
    expect(controller.snapshot().error).toBe(
      "The selected workspace changed. Your draft has been kept.",
    );
    expect(controller.snapshot().view.draft).toBe("Unsaved next prompt");
  } finally {
    await controller.disconnect();
    await mobile.close();
    await daemon.close();
    await rm(cwd, { recursive: true, force: true });
  }
}, 60_000);

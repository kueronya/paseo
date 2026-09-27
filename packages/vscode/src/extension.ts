/* eslint-disable unicorn/require-post-message-target-origin -- VS Code's IPC API is not Window.postMessage. */
import * as vscode from "vscode";
import { stat } from "node:fs/promises";
import path from "node:path";
import { PaseoController } from "./controller";
import {
  ChatEditorStateSchema,
  ExtensionError,
  WebviewMessageSchema,
  type ChatEditorState,
  type WebviewMessage,
} from "./messages";
import { WorkspaceHandoffs } from "./workspace-windows";
import { ViewStateStore, workspaceDirectory, sameDirectory } from "./view-state";
import { normalizeDaemonUrl, startService } from "./service";
import { attachEmbeddedHost, embeddedHtml, type EmbeddedHost } from "./embedded-host";

let activeController: PaseoController | null = null;

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Paseo");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 40);
  status.command = "paseo.show";
  const editors = new Map<vscode.WebviewPanel, ChatEditorState>();
  const handoffs = new WorkspaceHandoffs(context.globalStorageUri.fsPath);
  let sidebar: vscode.WebviewView | null = null;
  const embeddedViews = new Map<vscode.Webview, EmbeddedHost>();
  let embeddedEndpoint: string | null = null;
  const controller = new PaseoController(new ViewStateStore(context.workspaceState), {
    directory: currentDirectory,
    rememberedWorkspace: (serverId) =>
      context.workspaceState.get<string>(`paseo.selectedWorkspace:${serverId}`) ?? null,
    rememberWorkspace: async (serverId, workspaceId) => {
      await context.workspaceState.update(`paseo.selectedWorkspace:${serverId}`, workspaceId);
    },
    changed: publish,
    log: (message) => output.appendLine(message),
    attention: (agent) => {
      void vscode.window
        .showInformationMessage(
          `Paseo: ${agent.title ?? agent.provider} needs approval.`,
          "Show chat",
        )
        .then(async (choice) => {
          if (!choice) return;
          if (agent.workspaceId !== controller.workspace?.id) {
            await switchWorkspace(agent.workspaceId, agent.id);
            return;
          }
          await openChat(agent.id);
          return;
        });
    },
  });
  activeController = controller;

  function publish(): void {
    controller.editorAgentIds.clear();
    for (const state of editors.values()) {
      if (state.target.kind === "agent" && state.serverId === controller.serverId)
        controller.editorAgentIds.add(state.target.agentId);
    }
    if (sidebar) {
      const snapshot = controller.snapshot();
      sidebar.title = snapshot.page === "new-workspace" ? "New workspace" : "Workspaces";
      void sidebar.webview.postMessage(snapshot);
    }
    for (const [panel, state] of editors) {
      if (state.target.kind === "agent") {
        panel.title = controller.agents.get(state.target.agentId)?.title ?? "Paseo chat";
      } else panel.title = "New chat";
      void panel.webview.postMessage(editorSnapshot(state, panel));
    }
    const snapshot = controller.snapshot();
    void vscode.commands.executeCommand(
      "setContext",
      "paseo.hasWorkspace",
      Boolean(snapshot.workspace),
    );
    status.text =
      snapshot.connection === "connected"
        ? `$(comment-discussion) Paseo · ${snapshot.activity.running} running`
        : "$(plug) Paseo";
    status.tooltip = snapshot.error ?? `Paseo: ${snapshot.connection}`;
    status.show();
  }

  function config() {
    return vscode.workspace.getConfiguration("paseo");
  }

  function editorSnapshot(state: ChatEditorState | undefined, panel?: vscode.WebviewPanel) {
    return {
      ...controller.snapshot(state),
      visible: panel?.visible ?? true,
      focused: panel?.active ?? true,
    };
  }

  async function connect(): Promise<void> {
    const url = normalizeDaemonUrl(config().get<string>("daemonUrl", "ws://127.0.0.1:6767/ws"));
    const password = await context.secrets.get(`paseo.password:${url}`);
    await controller.connect({ url, password, version: context.extension.packageJSON.version });
    if (embeddedEndpoint && embeddedEndpoint !== url) {
      const views = [...editors.keys()].map((panel) => panel.webview);
      if (sidebar) views.push(sidebar.webview);
      for (const view of views) view.html = await embeddedHtml(view, context.extensionUri);
    }
    embeddedEndpoint = url;
  }

  async function switchWorkspace(id?: string, agentId?: string): Promise<void> {
    controller.requireClient();
    const workspaces = [...controller.workspaces.values()];
    const selection = id
      ? workspaces.find((workspace) => workspace.id === id)
      : (
          await vscode.window.showQuickPick(
            workspaces.map((workspace) => ({
              label: workspace.name,
              description: workspace.projectDisplayName,
              detail: workspaceDirectory(workspace),
              workspace,
            })),
            { title: "Open Paseo workspace", matchOnDescription: true, matchOnDetail: true },
          )
        )?.workspace;
    if (!selection) return;
    await checkpointViews();
    const directory = workspaceDirectory(selection);
    if (!(await stat(directory)).isDirectory())
      throw new ExtensionError(
        "WORKSPACE_MISSING",
        "The workspace directory is unavailable in this VS Code environment.",
      );
    const current = currentDirectory();
    if (current && sameDirectory(current, directory)) {
      await controller.useWorkspace(selection);
      await showWorkspaceChat(agentId);
      return;
    }
    if (!controller.serverId) return;
    await handoffs.write(directory, {
      serverId: controller.serverId,
      workspaceId: selection.id,
      agentId,
    });
    await controller.views.flush();
    // VS Code focuses a matching folder window before considering a new window.
    await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(directory), {
      forceNewWindow: true,
    });
    controller.page = "workspaces";
  }

  async function openWorkspace(): Promise<void> {
    const directory = currentDirectory();
    if (!directory)
      throw new ExtensionError(
        "NO_FOLDER",
        "Open a single folder in VS Code first. Multi-root windows are not supported yet.",
      );
    const handle = await controller.requireClient().workspaces.open(directory);
    const workspace = await handle.refresh();
    if (!workspace)
      throw new ExtensionError(
        "WORKSPACE_MISSING",
        "The daemon did not return the opened workspace.",
      );
    controller.workspaces.set(workspace.id, workspace);
    await controller.useWorkspace(workspace);
    await showWorkspaceChat();
  }

  async function showWorkspaceChat(agentId?: string): Promise<vscode.WebviewPanel> {
    const selected = agentId ?? controller.selectedAgentId();
    if (selected) return openChat(selected);
    const workspace = controller.requireWorkspace();
    const serverId = controller.serverId;
    if (!serverId) throw new ExtensionError("NOT_CONNECTED", "Connect to the Paseo daemon first.");
    const draftId =
      controller.views.workspace(serverId, workspace.id).draftId ??
      (await controller.createDraft());
    return openEditor({ serverId, workspaceId: workspace.id, target: { kind: "draft", draftId } });
  }

  async function openChat(agentId: string): Promise<vscode.WebviewPanel> {
    await checkpointViews();
    controller.requireAgent(agentId);
    await controller.selectChat(agentId);
    const serverId = controller.serverId;
    if (!serverId) throw new ExtensionError("NOT_CONNECTED", "Connect to the Paseo daemon first.");
    return openEditor({
      serverId,
      workspaceId: controller.requireWorkspace().id,
      target: { kind: "agent", agentId },
    });
  }

  function findEditor(state: ChatEditorState): vscode.WebviewPanel | undefined {
    const key = JSON.stringify(state);
    for (const [panel, candidate] of editors) {
      if (JSON.stringify(candidate) === key) return panel;
    }
    return undefined;
  }

  function openEditor(state: ChatEditorState): vscode.WebviewPanel {
    const existing = findEditor(state);
    if (existing) {
      existing.reveal(existing.viewColumn);
      return existing;
    }
    const panel = vscode.window.createWebviewPanel(
      "paseo.chatEditor",
      "Paseo chat",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    attachEditor(panel, state);
    return panel;
  }

  function attachEditor(panel: vscode.WebviewPanel, state: ChatEditorState): void {
    editors.set(panel, state);
    const embedded = initializeWebview(panel.webview, () => editors.get(panel), panel);
    panel.onDidDispose(
      () => {
        embedded.dispose();
        editors.delete(panel);
        publish();
      },
      null,
      context.subscriptions,
    );
    panel.onDidChangeViewState(
      () => {
        const current = editors.get(panel);
        if (
          panel.active &&
          current &&
          current.serverId === controller.serverId &&
          current.workspaceId === controller.workspace?.id
        ) {
          const selection =
            current.target.kind === "agent"
              ? controller.selectChat(current.target.agentId)
              : controller.selectDraft(current.target.draftId);
          void selection.catch((error) => controller.report(error));
        }
        publish();
      },
      null,
      context.subscriptions,
    );
    publish();
  }

  function initializeWebview(
    webview: vscode.Webview,
    editorState: () => ChatEditorState | undefined = () => undefined,
    panel?: vscode.WebviewPanel,
  ): vscode.Disposable {
    webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "dist")],
    };
    const embedded = attachEmbeddedHost(webview, {
      context,
      snapshot: () => editorSnapshot(editorState(), panel),
      connection: async () => {
        const url = normalizeDaemonUrl(config().get<string>("daemonUrl", "ws://127.0.0.1:6767/ws"));
        return { url, password: await context.secrets.get(`paseo.password:${url}`) };
      },
      report: (error) => controller.report(error),
      broadcast: (event, source) => {
        if (sidebar?.webview !== source) void sidebar?.webview.postMessage(event);
        for (const other of editors.keys())
          if (other.webview !== source) void other.webview.postMessage(event);
      },
      action: async (message) => {
        if (message.type === "embedded.notice") {
          void vscode.window.showInformationMessage(message.message);
          return;
        }
        if (message.type === "embedded.log") {
          output.appendLine(message.message);
          return;
        }
        const editor = editorState();
        if (editor && editor.serverId !== controller.serverId) return;
        await controller.perform("Opening chat…", async () => {
          if (message.type === "embedded.select" || message.type === "embedded.retarget") {
            const agent = await controller.requireClient().agents.ref(message.agentId).refresh();
            if (agent) controller.agents.set(agent.agent.id, agent.agent);
            if (message.type === "embedded.retarget" && panel && editor) {
              controller.requireAgent(message.agentId);
              await checkpointViews();
              const next: ChatEditorState = {
                ...editor,
                target: { kind: "agent", agentId: message.agentId },
              };
              const existing = findEditor(next);
              if (existing && existing !== panel) {
                existing.reveal(existing.viewColumn);
                panel.dispose();
              } else editors.set(panel, next);
              await controller.selectChat(message.agentId);
            } else await openChat(message.agentId);
          }
          if (message.type === "embedded.navigate") {
            if (message.serverId !== controller.serverId)
              throw new ExtensionError(
                "WRONG_HOST",
                "Connect VS Code to this workspace's daemon first.",
              );
            const workspace = await controller
              .requireClient()
              .workspaces.ref(message.workspaceId)
              .refresh();
            if (!workspace)
              throw new ExtensionError(
                "WORKSPACE_MISSING",
                "The new workspace is not available yet.",
              );
            controller.workspaces.set(workspace.id, workspace);
            if (message.agentId) {
              const agent = await controller.requireClient().agents.ref(message.agentId).refresh();
              if (agent) controller.agents.set(agent.agent.id, agent.agent);
            }
            await switchWorkspace(message.workspaceId, message.agentId);
          }
        });
      },
    });
    embeddedViews.set(webview, embedded);
    context.subscriptions.push(embedded);
    void embeddedHtml(webview, context.extensionUri)
      .then((html) => {
        webview.html = html;
        return;
      })
      .catch((error) => controller.report(error));
    webview.onDidReceiveMessage(
      (raw: unknown) => {
        const parsed = WebviewMessageSchema.safeParse(raw);
        if (!parsed.success) {
          return;
        }
        const message = parsed.data;
        if (message.type === "ready") {
          void webview.postMessage(editorSnapshot(editorState(), panel));
          return;
        }
        const editor = editorState();
        if (editor && editor.serverId !== controller.serverId) return;
        if (message.type === "saveView") {
          void controller.saveView(message).catch((error) => controller.report(error));
          return;
        }
        if (message.type === "dismissError") {
          controller.error = null;
          publish();
          return;
        }
        void controller.perform(actionLabel(message), () => handleMessage(message, panel));
      },
      null,
      context.subscriptions,
    );
    return new vscode.Disposable(() => {
      embeddedViews.delete(webview);
      embedded.dispose();
    });
  }

  async function checkpointViews(): Promise<void> {
    const visible = [...editors.keys()]
      .filter((panel) => panel.visible)
      .map((panel) => panel.webview);
    if (sidebar?.visible) visible.push(sidebar.webview);
    await Promise.all(visible.map((view) => embeddedViews.get(view)?.checkpoint()));
  }

  async function handleMessage(
    message: WebviewMessage,
    panel?: vscode.WebviewPanel,
  ): Promise<void> {
    switch (message.type) {
      case "command":
        await actions[message.command]();
        break;
      case "selectWorkspace":
        await switchWorkspace(message.workspaceId);
        break;
      case "createWorkspace":
        await checkpointViews();
        controller.newWorkspaceContext = {
          sourceDirectory: message.sourceDirectory,
          projectId: message.projectId,
          displayName: message.displayName,
        };
        controller.page = "new-workspace";
        break;
      case "selectChat": {
        if (message.agentId) await openChat(message.agentId);
        else await actions.newChat();
        break;
      }
      case "collapseChats": {
        const workspace = controller.requireWorkspace();
        if (!controller.serverId) return;
        controller.views.workspace(controller.serverId, workspace.id).chatsCollapsed =
          message.collapsed;
        await controller.views.save(controller.serverId, workspace.id);
        break;
      }
      case "send":
        await controller.send(message);
        break;
      case "interrupt":
        controller.requireAgent(message.agentId);
        await controller.requireClient().agents.ref(message.agentId).interrupt();
        break;
      case "closeEditor":
        await checkpointViews();
        panel?.dispose();
        break;
      case "loadOlder":
        controller.requireAgent(message.agentId);
        await controller.ensureTimeline(message.agentId).loadOlder();
        break;
      case "retryTimeline":
        controller.requireAgent(message.agentId);
        await controller.ensureTimeline(message.agentId).start();
        break;
      case "permission": {
        const agent = controller.requireAgent(message.agentId);
        const request = agent.pendingPermissions.find(
          (permission) => permission.id === message.requestId,
        );
        if (!request)
          throw new ExtensionError(
            "PERMISSION_RESOLVED",
            "This request was already resolved. The chat will update automatically.",
          );
        await controller
          .requireClient()
          .agents.ref(agent.id)
          .respondToPermission({
            requestId: request.id,
            response: {
              behavior: message.behavior,
              selectedActionId: message.selectedActionId,
              ...(message.behavior === "allow" && message.answers
                ? { updatedInput: { answers: message.answers } }
                : {}),
            },
          });
        const refreshed = await controller.requireClient().agents.ref(agent.id).refresh();
        if (refreshed) controller.agents.set(agent.id, refreshed.agent);
        break;
      }
      case "openLink":
        await openLink(message.href);
        break;
    }
  }

  async function openLink(href: string): Promise<void> {
    if (/^https?:\/\//i.test(href)) {
      await vscode.env.openExternal(vscode.Uri.parse(href));
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[a-z]:[/\\]/i.test(href))
      throw new ExtensionError(
        "UNSUPPORTED_LINK",
        "Only web links and workspace files can be opened from chat.",
      );
    const root = workspaceDirectory(controller.requireWorkspace());
    const target = path.resolve(root, href.split("#")[0]);
    const relative = path.relative(root, target);
    if (relative.startsWith("..") || path.isAbsolute(relative))
      throw new ExtensionError("OUTSIDE_WORKSPACE", "This file is outside the active workspace.");
    await vscode.window.showTextDocument(vscode.Uri.file(target));
  }

  const actions = {
    connect: async () => {
      await connect();
      await restoreHandoff();
    },
    startService: async () => {
      const url = await startService({
        command: config().get<string>("cliCommand", "paseo"),
        args: config().get<string[]>("cliArgs", []),
        home: config().get<string>("home", ""),
      });
      await config().update("daemonUrl", url, vscode.ConfigurationTarget.Global);
      await actions.connect();
    },
    switchWorkspace: () => switchWorkspace(),
    showWorkspaces: async () => {
      await checkpointViews();
      controller.page = "workspaces";
      await vscode.commands.executeCommand("paseo.chats.focus");
    },
    openWorkspace,
    createWorkspace: async () => {
      await checkpointViews();
      controller.newWorkspaceContext = {};
      controller.page = "new-workspace";
      await vscode.commands.executeCommand("paseo.chats.focus");
    },
    newChat: async () => {
      await checkpointViews();
      await controller.createDraft();
      await showWorkspaceChat();
    },
    setPassword: async () => {
      const password = await vscode.window.showInputBox({
        title: "Paseo daemon password",
        password: true,
        prompt: "Stored in VS Code Secret Storage. Leave empty to clear.",
      });
      if (password === undefined) return;
      const url = normalizeDaemonUrl(config().get<string>("daemonUrl", "ws://127.0.0.1:6767/ws"));
      if (password) await context.secrets.store(`paseo.password:${url}`, password);
      else await context.secrets.delete(`paseo.password:${url}`);
      await actions.connect();
    },
    showLogs: async () => {
      output.show();
    },
  };
  for (const name of Object.keys(actions) as (keyof typeof actions)[])
    context.subscriptions.push(
      vscode.commands.registerCommand(`paseo.${name}`, () =>
        controller.perform(commandLabel(name), actions[name]),
      ),
    );
  context.subscriptions.push(
    output,
    status,
    vscode.commands.registerCommand("paseo.show", () =>
      controller.perform("Opening chat…", async () => {
        if (controller.workspace) await showWorkspaceChat();
        else await actions.showWorkspaces();
      }),
    ),
    vscode.commands.registerCommand("paseo.sendSelection", () =>
      controller.perform("Add selection", async () => {
        const editor = vscode.window.activeTextEditor;
        if (!editor) return;
        const workspace = controller.requireWorkspace();
        if (!controller.serverId) return;
        const relative = path.relative(workspaceDirectory(workspace), editor.document.uri.fsPath);
        if (relative.startsWith("..") || path.isAbsolute(relative))
          throw new ExtensionError("OUTSIDE_WORKSPACE", "Select code from the current workspace.");
        const text = `\n\n${relative}:${editor.selection.start.line + 1}\n\`\`\`${editor.document.languageId}\n${editor.document.getText(editor.selection)}\n\`\`\`\n`;
        const activeDraft = [...editors].find(
          ([panel, state]) =>
            panel.active &&
            state.target.kind === "draft" &&
            state.workspaceId === workspace.id &&
            state.serverId === controller.serverId,
        );
        const panel = activeDraft?.[0] ?? (await showWorkspaceChat());
        panel.reveal(panel.viewColumn);
        await embeddedViews.get(panel.webview)?.addSelection(text);
      }),
    ),
    vscode.window.registerWebviewViewProvider("paseo.chats", {
      resolveWebviewView(view) {
        sidebar = view;
        const embedded = initializeWebview(view.webview);
        view.onDidDispose(
          () => {
            embedded.dispose();
            sidebar = null;
          },
          null,
          context.subscriptions,
        );
      },
    }),
    vscode.window.registerWebviewPanelSerializer("paseo.chatEditor", {
      async deserializeWebviewPanel(panel, raw: unknown) {
        const saved = ChatEditorStateSchema.safeParse(raw);
        if (!saved.success) {
          panel.dispose();
          return;
        }
        const existing = findEditor(saved.data);
        if (existing) {
          panel.dispose();
          return;
        }
        attachEditor(panel, saved.data);
      },
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => controller.matchWorkspace()),
  );
  let restoring: Promise<void> = Promise.resolve();
  function restoreHandoff(): Promise<void> {
    const task = restoring.then(async () => {
      const directory = currentDirectory();
      if (!directory) return;
      const saved = await handoffs.read(directory);
      if (!saved) return;
      if (controller.snapshot().connection !== "connected") await connect();
      if (saved.serverId !== controller.serverId)
        throw new ExtensionError(
          "WRONG_HOST",
          "Connect this window to the workspace's Paseo daemon first.",
        );
      const workspace = await controller
        .requireClient()
        .workspaces.ref(saved.workspaceId)
        .refresh();
      if (!workspace || !sameDirectory(directory, workspaceDirectory(workspace)))
        throw new ExtensionError(
          "WORKSPACE_MISSING",
          "The requested workspace is unavailable in this window.",
        );
      controller.workspaces.set(workspace.id, workspace);
      await controller.useWorkspace(workspace);
      if (saved.agentId) {
        const agent = await controller.requireClient().agents.ref(saved.agentId).refresh();
        if (agent) controller.agents.set(agent.agent.id, agent.agent);
      }
      await showWorkspaceChat(saved.agentId);
      await handoffs.complete(directory, saved.id);
      return;
    });
    restoring = task.catch((error) => controller.report(error));
    return task;
  }
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) void restoreHandoff().catch((error) => controller.report(error));
    }),
  );
  restoring = (async () => {
    if (config().get<boolean>("autoConnect", true)) await controller.perform("Connecting", connect);
  })();
  void restoreHandoff().catch((error) => controller.report(error));
  publish();
}

export async function deactivate(): Promise<void> {
  await activeController?.views.flush();
  await activeController?.disconnect();
  activeController = null;
}

function currentDirectory(): string | null {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length !== 1) return null;
  return folders[0].uri.fsPath;
}

function actionLabel(message: WebviewMessage): string {
  if (message.type === "send") return "Sending…";
  if (message.type === "command") return commandLabel(message.command);
  return "Updating…";
}

function commandLabel(command: Extract<WebviewMessage, { type: "command" }>["command"]): string {
  return {
    connect: "Connecting…",
    startService: "Starting service…",
    switchWorkspace: "Opening workspace window…",
    showWorkspaces: "Opening workspaces…",
    openWorkspace: "Opening workspace…",
    createWorkspace: "Creating workspace…",
    newChat: "Opening chat…",
    setPassword: "Updating password…",
    showLogs: "Opening logs…",
  }[command];
}

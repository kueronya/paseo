import {
  createPaseoClient,
  type PaseoAgent,
  type PaseoAgentConfig,
  type PaseoClient,
  type PaseoWorkspace,
  type PaseoAgentListResult,
  type PaseoWorkspaceListResult,
} from "@getpaseo/client";
import { randomUUID } from "node:crypto";
import {
  ChatViewStateSchema,
  WorkspaceViewStateSchema,
  errorMessage,
  ExtensionError,
  type ViewSnapshot,
  type WebviewMessage,
  type ChatEditorState,
} from "./messages";
import { Timeline } from "./timeline";
import { ViewStateStore, sameDirectory, selectWorkspace, workspaceDirectory } from "./view-state";

export interface ControllerHost {
  directory(): string | null;
  rememberedWorkspace(serverId: string): string | null;
  rememberWorkspace(serverId: string, workspaceId: string): Promise<void>;
  changed(): void;
  log(message: string): void;
  attention(agent: PaseoAgent): void;
}

export class PaseoController {
  page: "workspaces" | "new-workspace" = "workspaces";
  newWorkspaceContext: ViewSnapshot["newWorkspaceContext"] = {};
  client: PaseoClient | null = null;
  serverId: string | null = null;
  workspace: PaseoWorkspace | null = null;
  readonly workspaces = new Map<string, PaseoWorkspace>();
  readonly agents = new Map<string, PaseoAgent>();
  readonly editorAgentIds = new Set<string>();
  endpoint = "";
  pending: string | null = null;
  error: string | null = null;
  private connection: ViewSnapshot["connection"] = "disconnected";
  private readonly timelines = new Map<string, Timeline>();
  private connectionTimer: ReturnType<typeof setInterval> | null = null;
  private generation = 0;
  private agentRevision = 0;
  private workspaceRevision = 0;
  private agentChanges = new Set<string>();
  private workspaceChanges = new Set<string>();
  private loadingAgents = false;

  constructor(
    readonly views: ViewStateStore,
    private readonly host: ControllerHost,
  ) {}

  changed(): void {
    this.host.changed();
  }

  async perform(label: string, action: () => Promise<void>): Promise<void> {
    if (this.pending) return;
    this.pending = label;
    this.error = null;
    this.changed();
    try {
      await action();
    } catch (error) {
      this.error = errorMessage(error);
      this.host.log(this.error);
    } finally {
      this.pending = null;
      this.changed();
    }
  }

  requireClient(): PaseoClient {
    if (!this.client || this.client.getConnectionState().status !== "connected")
      throw new ExtensionError("NOT_CONNECTED", "Connect to the Paseo daemon first.");
    return this.client;
  }

  requireWorkspace(): PaseoWorkspace {
    if (!this.workspace)
      throw new ExtensionError(
        "NO_WORKSPACE",
        "Select a Paseo workspace or add the current folder.",
      );
    return this.workspace;
  }

  async connect(options: { url: string; password?: string; version: string }): Promise<void> {
    await this.disconnect();
    const generation = this.generation;
    this.endpoint = options.url;
    this.connection = "connecting";
    this.changed();
    const client = createPaseoClient({
      url: options.url,
      password: options.password,
      appVersion: options.version,
      clientId: `vscode-${randomUUID()}`,
      connectTimeoutMs: 8_000,
    });
    this.client = client;
    try {
      let connectTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        // The SDK retries indefinitely; an explicit UI action needs a bounded initial attempt.
        await Promise.race([
          client.connect(),
          new Promise<never>((_resolve, reject) => {
            connectTimer = setTimeout(
              () =>
                reject(
                  new ExtensionError(
                    "DAEMON_UNREACHABLE",
                    "Could not connect to the Paseo daemon. Check its address and password, or start the service, then retry.",
                  ),
                ),
              8_000,
            );
          }),
        ]);
      } finally {
        if (connectTimer) clearTimeout(connectTimer);
      }
      const info = client.getServerInfo();
      if (!info) throw new ExtensionError("NO_SERVER_INFO", "The daemon did not identify itself.");
      this.serverId = info.serverId;
      this.connection = "connected";
      const agents = await client.agents.list({
        filter: { includeArchived: false },
        subscribe: {},
      });
      agents.subscription.subscribe({
        snapshot: (snapshot) => {
          this.agentRevision += 1;
          this.loadingAgents = true;
          this.agentChanges.clear();
          this.agents.clear();
          for (const entry of snapshot.entries) this.agents.set(entry.agent.id, entry.agent);
          void this.loadAgentPages(snapshot, this.agentRevision).catch((error) =>
            this.report(error),
          );
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") {
            this.agentChanges.add(update.agent.id);
            const previous = this.agents.get(update.agent.id);
            this.agents.set(update.agent.id, update.agent);
            const newPermission = update.agent.pendingPermissions.some(
              (permission) => !previous?.pendingPermissions.some((old) => old.id === permission.id),
            );
            if (newPermission) this.host.attention(update.agent);
          } else {
            this.agentChanges.add(update.agentId);
            this.agents.delete(update.agentId);
          }
          this.reconcileSelection();
        },
        error: (error) => this.report(error),
      });
      const workspaces = await client.workspaces.list({ subscribe: {} });
      workspaces.subscription.subscribe({
        snapshot: (snapshot) => {
          this.workspaceRevision += 1;
          this.workspaceChanges.clear();
          this.workspaces.clear();
          for (const workspace of snapshot.entries) this.workspaces.set(workspace.id, workspace);
          void this.loadWorkspacePages(snapshot, this.workspaceRevision).catch((error) =>
            this.report(error),
          );
        },
        update: (message) => {
          if (message.type !== "workspace_update") return;
          const update = message.payload;
          if (update.kind === "upsert") {
            this.workspaceChanges.add(update.workspace.id);
            this.workspaces.set(update.workspace.id, update.workspace);
          } else {
            this.workspaceChanges.add(update.id);
            this.workspaces.delete(update.id);
          }
          this.matchWorkspace();
        },
        error: (error) => this.report(error),
      });
      if (generation !== this.generation) return;
      this.matchWorkspace();
      this.connectionTimer = setInterval(() => {
        const status = client.getConnectionState().status;
        const next = status === "connected" ? "connected" : "disconnected";
        if (next !== this.connection) {
          this.connection = next;
          this.changed();
        }
      }, 1_000);
    } catch (error) {
      await this.disconnect();
      throw error;
    }
  }

  report(error: unknown): void {
    this.error = errorMessage(error);
    this.host.log(this.error);
    this.changed();
  }

  private async loadAgentPages(initial: PaseoAgentListResult, revision: number): Promise<void> {
    let page = initial;
    while (page.pageInfo.hasMore && page.pageInfo.nextCursor) {
      page = await this.requireClient().agents.list({
        filter: { includeArchived: false },
        page: { limit: 200, cursor: page.pageInfo.nextCursor },
      });
      if (revision !== this.agentRevision) return;
      for (const entry of page.entries)
        if (!this.agentChanges.has(entry.agent.id)) this.agents.set(entry.agent.id, entry.agent);
    }
    if (revision !== this.agentRevision) return;
    this.loadingAgents = false;
    this.reconcileSelection();
  }

  private async loadWorkspacePages(
    initial: PaseoWorkspaceListResult,
    revision: number,
  ): Promise<void> {
    let page = initial;
    while (page.pageInfo.hasMore && page.pageInfo.nextCursor) {
      page = await this.requireClient().workspaces.list({
        page: { limit: 200, cursor: page.pageInfo.nextCursor },
      });
      if (revision !== this.workspaceRevision) return;
      for (const workspace of page.entries)
        if (!this.workspaceChanges.has(workspace.id)) this.workspaces.set(workspace.id, workspace);
    }
    this.matchWorkspace();
  }

  matchWorkspace(): void {
    const serverId = this.serverId;
    if (!serverId) return;
    this.workspace = selectWorkspace({
      workspaces: [...this.workspaces.values()],
      directory: this.host.directory(),
      rememberedId: this.host.rememberedWorkspace(serverId),
    });
    this.reconcileSelection();
  }

  private reconcileSelection(): void {
    if (this.workspace && this.serverId && !this.loadingAgents) {
      const view = this.views.workspace(this.serverId, this.workspace.id);
      const agents = this.workspaceAgents();
      if (view.selectedAgentId && !agents.some((agent) => agent.id === view.selectedAgentId))
        view.selectedAgentId = null;
      if (!view.selectedAgentId && !view.newChat && !view.draftId)
        view.selectedAgentId = agents[0]?.id ?? null;
    }
    this.changed();
  }

  workspaceAgents(): PaseoAgent[] {
    return [...this.agents.values()]
      .filter((agent) => agent.workspaceId === this.workspace?.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  selectedAgentId(): string | null {
    if (!this.workspace || !this.serverId) return null;
    return this.views.workspace(this.serverId, this.workspace.id).selectedAgentId;
  }

  ensureTimeline(agentId: string): Timeline {
    const existing = this.timelines.get(agentId);
    if (existing) return existing;
    const timeline = new Timeline(this.requireClient().agents.ref(agentId), () => this.changed());
    this.timelines.set(agentId, timeline);
    void timeline.start();
    return timeline;
  }

  async selectChat(agentId: string | null): Promise<void> {
    const workspace = this.requireWorkspace();
    if (!this.serverId) return;
    if (agentId) this.requireAgent(agentId);
    this.views.workspace(this.serverId, workspace.id).selectedAgentId = agentId;
    await this.views.save(this.serverId, workspace.id);
    this.changed();
  }

  requireAgent(agentId: string): PaseoAgent {
    const agent = this.agents.get(agentId);
    if (!agent || agent.workspaceId !== this.requireWorkspace().id)
      throw new ExtensionError(
        "WRONG_WORKSPACE",
        "This chat is not in the current workspace. Switch to its workspace first.",
      );
    return agent;
  }

  async prepareChat(config: PaseoAgentConfig): Promise<void> {
    const workspace = this.requireWorkspace();
    if (!this.serverId) return;
    const view = this.views.workspace(this.serverId, workspace.id);
    view.newChat = { provider: config.provider, modeId: config.modeId };
    view.selectedAgentId = null;
    await this.views.save(this.serverId, workspace.id);
    this.changed();
  }

  async createDraft(): Promise<string> {
    const draftId = randomUUID();
    await this.selectDraft(draftId);
    return draftId;
  }

  async selectDraft(draftId: string): Promise<void> {
    const workspace = this.requireWorkspace();
    if (!this.serverId)
      throw new ExtensionError("NOT_CONNECTED", "Connect to the Paseo daemon first.");
    const view = this.views.workspace(this.serverId, workspace.id);
    view.selectedAgentId = null;
    view.draftId = draftId;
    await this.views.save(this.serverId, workspace.id);
    this.changed();
  }

  async saveView(message: Extract<WebviewMessage, { type: "saveView" }>): Promise<void> {
    if (!this.serverId || message.workspaceId !== this.workspace?.id) return;
    this.views.workspace(this.serverId, message.workspaceId).chats[message.chatId] = message.view;
    await this.views.save(this.serverId, message.workspaceId);
  }

  async send(message: Extract<WebviewMessage, { type: "send" }>): Promise<void> {
    const client = this.requireClient();
    const workspace = this.requireWorkspace();
    if (!this.serverId || message.workspaceId !== workspace.id)
      throw new ExtensionError(
        "WRONG_WORKSPACE",
        "The selected workspace changed. Your draft has been kept.",
      );
    const serverId = this.serverId;
    const view = this.views.workspace(serverId, workspace.id);
    const chatId = message.agentId ?? "new";
    view.chats[chatId] = {
      ...this.views.chat(serverId, workspace.id, chatId),
      draft: message.text,
      messageId: message.messageId,
    };
    await this.views.save(serverId, workspace.id);
    let agentId = message.agentId;
    if (agentId) {
      this.requireAgent(agentId);
      await client.agents.ref(agentId).send(message.text, { messageId: message.messageId });
    } else {
      if (!view.newChat)
        throw new ExtensionError("NO_PROVIDER", "Choose New chat to select a provider first.");
      const handle = await client.workspaces.ref(workspace).agents.create({
        config: view.newChat,
        prompt: message.text,
        clientMessageId: message.messageId,
        idempotencyKey: message.messageId,
      });
      agentId = handle.id;
      const result = await handle.refresh();
      if (result) this.agents.set(agentId, result.agent);
      view.selectedAgentId = agentId;
      view.newChat = null;
    }
    if (view.chats[chatId].draft === message.text)
      view.chats[chatId] = ChatViewStateSchema.parse({});
    if (!message.agentId) {
      view.chats[agentId] = view.chats[chatId];
      delete view.chats[chatId];
    }
    await this.views.save(serverId, workspace.id);
    await this.ensureTimeline(agentId).refresh();
    this.changed();
  }

  async useWorkspace(workspace: PaseoWorkspace): Promise<void> {
    if (!this.serverId) return;
    await this.host.rememberWorkspace(this.serverId, workspace.id);
    const directory = this.host.directory();
    if (directory && sameDirectory(directory, workspaceDirectory(workspace))) {
      this.workspace = workspace;
      this.page = "workspaces";
      this.reconcileSelection();
    }
  }

  private workspaceView() {
    if (this.workspace && this.serverId)
      return this.views.workspace(this.serverId, this.workspace.id);
    return WorkspaceViewStateSchema.parse({});
  }

  private snapshotAgent(agentId: string | null, expectedServerId?: string): PaseoAgent | null {
    if (!agentId || (expectedServerId && expectedServerId !== this.serverId)) return null;
    const agent = this.agents.get(agentId);
    return agent && agent.workspaceId === this.workspace?.id ? agent : null;
  }

  private chatSelection(editor?: ChatEditorState) {
    const workspace = this.workspace;
    const preferences = this.workspaceView();
    let activeId = preferences.selectedAgentId;
    let draftId = preferences.draftId;
    if (editor) {
      activeId = editor.target.kind === "agent" ? editor.target.agentId : null;
      draftId = editor.target.kind === "draft" ? editor.target.draftId : null;
    }
    const editorWorkspaceMatches = !editor || editor.workspaceId === workspace?.id;
    const activeAgent = editorWorkspaceMatches
      ? this.snapshotAgent(activeId, editor?.serverId)
      : null;
    const editorUnavailable = Boolean(
      editor &&
      (editor.serverId !== this.serverId ||
        !editorWorkspaceMatches ||
        (editor.target.kind === "agent" && !activeAgent)),
    );
    return { activeId, draftId, activeAgent, editorUnavailable };
  }

  snapshot(editor?: ChatEditorState): ViewSnapshot {
    const workspace = this.workspace;
    const preferences = this.workspaceView();
    const { activeId, draftId, activeAgent, editorUnavailable } = this.chatSelection(editor);
    const chatId = activeId ?? "new";
    const chatView =
      workspace && this.serverId
        ? this.views.chat(this.serverId, workspace.id, chatId)
        : ChatViewStateSchema.parse({});
    const page = editor ? "chat" : this.page;
    return {
      type: "snapshot",
      page,
      newWorkspaceContext: this.newWorkspaceContext,
      draftId,
      connection: this.connection,
      endpoint: this.endpoint,
      serverId: this.serverId,
      workspace: editorUnavailable ? null : workspace,
      workspaces: [...this.workspaces.values()],
      agents: this.workspaceAgents(),
      activeAgent,
      newChat: editor ? null : preferences.newChat,
      view: chatView,
      chatId,
      chatsCollapsed: preferences.chatsCollapsed,
      timeline: (activeAgent ? this.timelines.get(activeAgent.id)?.state : null) ?? {
        entries: [],
        hasOlder: false,
        loading: false,
        error: null,
      },
      editorAgentIds: [...this.editorAgentIds],
      surface: editor ? "editor" : "sidebar",
      editor: editor ?? null,
      visible: true,
      focused: true,
      pending: this.pending,
      error:
        this.error ??
        (editorUnavailable && this.connection === "connected"
          ? "This chat is unavailable in the current daemon and workspace. Reconnect to its daemon and workspace to continue."
          : null),
      activity: {
        running: [...this.agents.values()].filter((agent) => agent.status === "running").length,
        permissions: [...this.agents.values()].reduce(
          (sum, agent) => sum + agent.pendingPermissions.length,
          0,
        ),
      },
    };
  }

  async disconnect(): Promise<void> {
    this.generation += 1;
    this.agentRevision += 1;
    this.workspaceRevision += 1;
    if (this.connectionTimer) clearInterval(this.connectionTimer);
    this.connectionTimer = null;
    for (const timeline of this.timelines.values()) timeline.dispose();
    this.timelines.clear();
    const client = this.client;
    this.client = null;
    this.connection = "disconnected";
    this.serverId = null;
    this.workspace = null;
    this.agents.clear();
    this.workspaces.clear();
    if (client) await client.close();
  }
}

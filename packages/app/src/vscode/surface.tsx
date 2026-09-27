import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { Text, View } from "react-native";

import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";

import { ArrowLeft, Plus } from "lucide-react-native";

import { ScreenTitle } from "@/components/headers/screen-title";

import { Combobox } from "@/components/ui/combobox";

import { ComboboxTrigger } from "@/components/ui/combobox-trigger";

import { WorkspaceOverview } from "./workspace-overview";

import { command, dispatch, showWorkspaces } from "./actions";

import { NewWorkspaceScreen } from "@/screens/new-workspace-screen";

import { AgentConversationPanel } from "@/panels/agent-panel";

import {
  PaneProvider,
  PaneFocusProvider,
  createPaneFocusContextValue,
  type PaneContextValue,
} from "@/panels/pane-context";

import { RetainedPanel } from "@/components/retained-panel";

import { useDraftStore } from "@/stores/draft-store";

import { buildDraftStoreKey, buildNewWorkspaceDraftKey } from "@/stores/draft-keys";

import { checkpointDrafts } from "./drafts";

import {
  getHostRuntimeStore,
  useHostRuntimeIsConnected,
  useHostRuntimeClient,
} from "@/runtime/host-runtime";

import { useEmbeddedSnapshot, post, onHostEvent } from "./bridge";

import type { ViewSnapshot } from "../../../vscode/src/messages";

import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

import { useSessionStore } from "@/stores/session-store";

import { mergeDraftRecords } from "../../../vscode/src/embedded-storage";

import { migratePersistedState } from "@/stores/draft-store/migration";

import { ImportSessionSheet } from "@/components/import-session-sheet";

import type { JsonValue } from "@getpaseo/protocol/agent-types";

function newChat() {
  command("newChat");
}

function dismissError() {
  post({ type: "dismissError" });
}

async function receiveDrafts(value: string): Promise<void> {
  const envelope: unknown = JSON.parse(value);

  if (!envelope || typeof envelope !== "object" || !("state" in envelope)) return;

  const incoming = await migratePersistedState(envelope.state, {
    nowMs: Date.now(),

    migrateLegacyImages: async () => [],
  });

  const current = useDraftStore.getState();

  const drafts = mergeDraftRecords(current.drafts, incoming.drafts);

  if (JSON.stringify(drafts) !== JSON.stringify(current.drafts)) useDraftStore.setState({ drafts });
}

function useEmbeddedLifecycle(snapshot: ViewSnapshot | null, draftsHydrated: boolean) {
  const selectedAgentId = snapshot?.activeAgent?.id;

  const serverId = snapshot?.serverId;

  const draftId = selectedAgentId
    ? undefined
    : (snapshot?.draftId ?? `vscode-draft:${snapshot?.workspace?.id ?? ""}`);

  const isNewWorkspace = snapshot?.page === "new-workspace";

  const isConnected = useHostRuntimeIsConnected(serverId ?? "");

  useEffect(() => {
    if (!serverId || !isConnected) return;

    return getHostRuntimeStore().acquireDirectoryDemand(serverId);
  }, [serverId, isConnected]);

  useEffect(() => {
    if (!draftsHydrated) return;
    const unsubscribe = onHostEvent((event) => {
      if (event.type === "embedded.storage.changed" && event.key === "paseo-drafts" && event.value)
        void receiveDrafts(event.value).catch((error) =>
          post({ type: "embedded.log", message: String(error) }),
        );

      if (event.type === "embedded.selection" && serverId) {
        const draftKey = isNewWorkspace
          ? buildNewWorkspaceDraftKey()
          : buildDraftStoreKey({ serverId, agentId: selectedAgentId ?? "", draftId });

        const store = useDraftStore.getState();

        store.editDraftText({
          draftKey,

          text: (store.getDraftInput(draftKey)?.text ?? "") + event.text,
        });
      }

      if (event.type === "embedded.selection" || event.type === "embedded.flush") {
        void checkpointDrafts().then(
          () => post({ type: "embedded.action.result", requestId: event.requestId, error: null }),

          (error: unknown) =>
            post({
              type: "embedded.action.result",

              requestId: event.requestId,

              error: String(error),
            }),
        );
      }
    });

    post({ type: "embedded.surface.ready" });

    return unsubscribe;
  }, [selectedAgentId, serverId, draftId, isNewWorkspace, draftsHydrated]);
}

export function EmbeddedSurface() {
  const snapshot = useEmbeddedSnapshot();
  const draftsHydrated = useSyncExternalStore(
    useDraftStore.persist.onFinishHydration,
    useDraftStore.persist.hasHydrated,
  );

  const [workspaceQuery, setWorkspaceQuery] = useState("");

  useEmbeddedLifecycle(snapshot, draftsHydrated);

  if (!snapshot || !draftsHydrated) return null;

  return (
    <View style={styles.surface}>
      {snapshot.surface === "sidebar" && snapshot.page !== "workspaces" ? (
        <View style={styles.header}>
          <View style={styles.row}>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={ArrowLeft}
              onPress={showWorkspaces}
              testID="vscode-back-workspaces"
              disabled={Boolean(snapshot.pending)}
            >
              Workspaces
            </Button>
            <ScreenTitle>
              {snapshot.page === "new-workspace" ? "New workspace" : snapshot.workspace?.name}
            </ScreenTitle>
          </View>
        </View>
      ) : null}
      {snapshot.error ? (
        <View style={styles.error}>
          <Text style={styles.errorText}>{snapshot.error}</Text>
          <Button variant="ghost" size="xs" onPress={dismissError}>
            Dismiss
          </Button>
        </View>
      ) : null}
      {snapshot.surface === "sidebar" && snapshot.page === "workspaces" && snapshot.workspace ? (
        <ChatPicker snapshot={snapshot} />
      ) : null}
      <View style={styles.content}>
        {snapshot.surface === "sidebar" && snapshot.page === "workspaces" ? (
          <WorkspaceOverview
            snapshot={snapshot}
            query={workspaceQuery}
            onSearch={setWorkspaceQuery}
          />
        ) : (
          <SurfaceContent snapshot={snapshot} />
        )}
      </View>
      {snapshot.pending ? <Text style={styles.pending}>{snapshot.pending}</Text> : null}
    </View>
  );
}

function SurfaceContent({ snapshot }: { snapshot: ViewSnapshot }) {
  if (snapshot.surface === "editor" && !snapshot.workspace)
    return (
      <View style={styles.empty}>
        <Text style={styles.muted}>Reconnect to this chat’s workspace to continue.</Text>
      </View>
    );

  if (snapshot.page === "new-workspace")
    return (
      <NewWorkspaceScreen
        hideHeader
        allowTerminalLaunch={false}
        serverId={snapshot.serverId ?? ""}
        {...snapshot.newWorkspaceContext}
      />
    );

  return snapshot.surface === "editor" ? <Conversation snapshot={snapshot} /> : null;
}

function ChatPicker({ snapshot }: { snapshot: ViewSnapshot }) {
  const anchorRef = useRef<View>(null);

  const [open, setOpen] = useState(false);

  const showPicker = useCallback(() => setOpen(true), []);

  const select = useCallback((agentId: string) => {
    void dispatch({ type: "selectChat", agentId });
  }, []);

  const options = useMemo(
    () =>
      snapshot.agents.map((agent) => {
        let status = agent.provider;
        if (agent.pendingPermissions.length) status = "Needs approval";
        else if (agent.status === "running") status = "Running";
        return {
          id: agent.id,

          label: agent.title ?? `${agent.provider} chat`,

          description: [status, snapshot.editorAgentIds.includes(agent.id) ? "Open in editor" : ""]
            .filter(Boolean)
            .join(" · "),
        };
      }),
    [snapshot.agents, snapshot.editorAgentIds],
  );

  const activeId = snapshot.activeAgent?.id;

  return (
    <View style={styles.chatNavigation}>
      <ComboboxTrigger
        ref={anchorRef}
        onPress={showPicker}
        style={styles.chatTrigger}
        block
        accessibilityRole="button"
        accessibilityLabel="Select chat"
        testID="vscode-chat-picker"
      >
        <Text numberOfLines={1} style={styles.chatTitle}>
          {snapshot.activeAgent?.title ??
            (snapshot.activeAgent ? `${snapshot.activeAgent.provider} chat` : "New chat")}
        </Text>
      </ComboboxTrigger>
      <Combobox
        options={options}
        value={activeId ?? ""}
        onSelect={select}
        anchorRef={anchorRef}
        open={open}
        onOpenChange={setOpen}
        title="Chats"
        searchPlaceholder="Search chats"
        emptyText="No chats yet"
      />
      <Button
        variant="ghost"
        size="sm"
        leftIcon={Plus}
        onPress={newChat}
        disabled={Boolean(snapshot.pending)}
      >
        New chat
      </Button>
    </View>
  );
}

function Conversation({ snapshot }: { snapshot: ViewSnapshot }) {
  const focusedPane = useMemo(
    () =>
      createPaneFocusContextValue({
        isWorkspaceFocused: snapshot.visible,
        isPaneFocused: snapshot.focused,
      }),
    [snapshot.visible, snapshot.focused],
  );
  const active = snapshot.activeAgent;

  const agentId = active?.id;

  const surface = snapshot.surface;

  const serverId = snapshot.serverId ?? "";

  const workspaceId = snapshot.workspace?.id ?? "";

  const isConnected = useHostRuntimeIsConnected(serverId);

  const viewedTimelineSync = useSessionStore(
    (state) => state.sessions[serverId]?.viewedTimelineSync,
  );

  const client = useHostRuntimeClient(serverId);

  const [importOpen, setImportOpen] = useState(false);

  const openImport = useCallback(() => setImportOpen(true), []);

  const closeImport = useCallback(() => setImportOpen(false), []);

  const selectImported = useCallback(
    (id: string) => post({ type: "embedded.select", agentId: id }),
    [],
  );

  const [tabState, setTabState] = useState<JsonValue>();

  const draftId = snapshot.draftId ?? `vscode-draft:${workspaceId}`;

  const target = useMemo<WorkspaceTabTarget>(
    () => (agentId ? { kind: "agent", agentId } : { kind: "draft", draftId }),
    [agentId, draftId],
  );

  const openTarget = useCallback((next: WorkspaceTabTarget) => {
    if (next.kind === "agent") post({ type: "embedded.select", agentId: next.agentId });
    else if (next.kind === "draft") command("newChat");
    else if (next.kind === "file") post({ type: "openLink", href: next.path });
    else
      post({
        type: "embedded.notice",

        message: `Open ${next.kind.replaceAll("_", " ")} using VS Code or the Paseo app.`,
      });
  }, []);

  const retarget = useCallback(
    (next: WorkspaceTabTarget) => {
      if (next.kind === "agent") post({ type: "embedded.retarget", agentId: next.agentId });
      else openTarget(next);
    },
    [openTarget],
  );

  const tabId = active?.id ?? draftId;

  const pane = useMemo<PaneContextValue>(
    () => ({
      serverId,

      workspaceId,

      tabId,

      host: "main",

      target,

      state: tabState,

      openTab: openTarget,

      openPreferredTarget: openTarget,

      retargetCurrentTab: retarget,

      closeCurrentTab: () => void dispatch({ type: "closeEditor" }),

      setCurrentTabState: setTabState,

      openImportSheet: openImport,

      openFileInWorkspace: (request) => post({ type: "openLink", href: request.location.path }),
    }),
    [serverId, workspaceId, tabId, target, openTarget, retarget, tabState, openImport],
  );

  useEffect(() => {
    if (!isConnected) return;

    void getHostRuntimeStore()
      .prepareWorkspaceRoute(serverId, workspaceId)

      .catch((error) => post({ type: "embedded.log", message: String(error) }));
  }, [serverId, workspaceId, isConnected]);

  useEffect(() => {
    if (!viewedTimelineSync) return;

    const key = `vscode:${surface}`;

    const ids = agentId ? [agentId] : [];

    viewedTimelineSync.replaceOpenTabAgentIds(ids);

    viewedTimelineSync.replaceVisibleAgentIds(key, snapshot.visible ? ids : []);

    const focusedId = snapshot.focused ? agentId : null;
    useSessionStore.getState().setFocusedAgentId(serverId, focusedId ?? null);

    return () => {
      viewedTimelineSync.replaceVisibleAgentIds(key, []);

      viewedTimelineSync.replaceOpenTabAgentIds([]);

      useSessionStore.getState().setFocusedAgentId(serverId, null);
    };
  }, [viewedTimelineSync, serverId, agentId, surface, snapshot.visible, snapshot.focused]);

  return (
    <View style={styles.content}>
      <ImportSessionSheet
        visible={importOpen}
        client={client}
        serverId={serverId}
        workspaceId={workspaceId}
        cwd={snapshot.workspace?.workspaceDirectory}
        onClose={closeImport}
        onImportedAgent={selectImported}
      />
      <RetainedPanel active={snapshot.visible} style={styles.content}>
        <PaneProvider value={pane}>
          <PaneFocusProvider value={focusedPane}>
            <AgentConversationPanel key={tabId} />
          </PaneFocusProvider>
        </PaneProvider>
      </RetainedPanel>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  surface: { flex: 1, backgroundColor: theme.colors.surface0 },

  content: { flex: 1, minHeight: 0 },

  header: {
    paddingHorizontal: theme.spacing[3],

    paddingVertical: theme.spacing[2],

    gap: theme.spacing[1],

    borderBottomWidth: 1,

    borderBottomColor: theme.colors.border,
  },

  row: {
    flexDirection: "row",

    alignItems: "center",

    justifyContent: "space-between",

    flexWrap: "wrap",
  },

  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },

  chatNavigation: {
    flexDirection: "row",
    alignItems: "center",
    padding: theme.spacing[2],
    gap: theme.spacing[1],
  },

  chatTrigger: {
    flex: 1,
    minWidth: 0,
    padding: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },

  chatTitle: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.base },

  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: theme.spacing[3] },

  error: { padding: theme.spacing[2], backgroundColor: theme.colors.surface1 },

  errorText: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },

  pending: {
    padding: theme.spacing[2],

    color: theme.colors.foregroundMuted,

    fontSize: theme.fontSize.sm,
  },
}));

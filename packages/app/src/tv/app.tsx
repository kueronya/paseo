import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  memo,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  AppState,
  BackHandler,
  Keyboard,
  Modal,
  ScrollView,
  StatusBar,
  Text,
  View,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
  type LayoutChangeEvent,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { WebView, type WebViewProps } from "react-native-webview";
import { QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import * as SplashScreen from "expo-splash-screen";
import { queryClient } from "@/data/query-client";
import { I18nProvider } from "@/i18n/provider";
import { RootErrorBoundary } from "@/components/root-error-boundary";
import { AppearanceProvider } from "@/appearance/provider";
import {
  getHostRuntimeStore,
  useHostMutations,
  useHostRegistryLoaded,
  useHostRuntimeSnapshot,
  useHosts,
} from "@/runtime/host-runtime";
import { useAggregatedAgents, type AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { useProjects } from "@/hooks/use-projects";
import { useSessionStore, selectAgentTimelineState } from "@/stores/session-store";
import {
  resolveWorkspaceScriptLink,
  resolveWorkspaceScriptQuickLinks,
} from "@/utils/workspace-script-links";
import { dispatchComposerAgentMessage } from "@/composer/actions";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { planTimelineOlderFetch } from "@/timeline/timeline-sync-plan";
import type { StreamItem, TurnSummaryItem } from "@/types/stream";
import { useOverviewSummaryLabel } from "@/tool-calls/detail-level/overview/label";
import { assertUnreachable } from "@/utils/exhaustive";
import { TVButton, TVMenu, TVMenuAction, TVTextInput } from "./controls";
import { TVMarkdown } from "./markdown";
import { TVDraft } from "./draft";
import { TVNewChat, type TVNewChatTarget } from "./new-chat";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { TVFocusContainer } from "./focus-container";
import { TVClientActivity, useTVTimeline } from "./use-timeline";
import { TVDictation } from "./dictation";
import { TVPermission, useTVPermission } from "./permission";
import type { ActiveConnection } from "@/runtime/host-runtime";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentSnapshotPayload, WorkspaceScriptPayload } from "@getpaseo/protocol/messages";

const EMPTY_ITEMS: StreamItem[] = [];
const HISTORY_ANCHOR = { minIndexForVisible: 0 };

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
    padding: theme.spacing[4],
    gap: theme.spacing[3],
  },
  workspace: { paddingVertical: theme.spacing[2], gap: theme.spacing[2] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  heading: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
  },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.lg },
  split: { flex: 1, flexDirection: "row", gap: theme.spacing[4], minHeight: 0 },
  pane: { flex: 1, gap: theme.spacing[2], minWidth: 0, minHeight: 0 },
  grow: { flex: 1, minWidth: 0 },
  chat: { flex: 1, backgroundColor: theme.colors.surface1, borderRadius: theme.borderRadius.lg },
  messages: { padding: theme.spacing[4], gap: theme.spacing[4] },
  message: { gap: theme.spacing[1] },
  userMessage: {
    alignSelf: "flex-end",
    maxWidth: "95%",
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
  },
  messageLabel: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
  messageText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.content,
    lineHeight: Math.round(theme.fontSize.content * 1.45),
  },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: theme.spacing[2] },
  preview: {
    flex: 1,
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    borderWidth: theme.borderWidth[2],
    borderColor: "transparent",
  },
  previewActive: { borderColor: theme.colors.foreground },
  picker: { flex: 1, gap: theme.spacing[3] },
  pickerContent: { gap: theme.spacing[2], paddingVertical: theme.spacing[2] },
  setup: { width: "100%", maxWidth: 640, alignSelf: "center", gap: theme.spacing[3] },
}));

interface PickerOption {
  id: string;
  label: string;
  select(): void;
}
interface Picker {
  title: string;
  options: PickerOption[];
}

export function TVApp() {
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  // Expo's entry holds the splash for its router. This root owns startup on TV.
  useEffect(() => {
    SplashScreen.hide();
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <SafeAreaProvider>
          <StatusBar hidden />
          <RootErrorBoundary key={generation} onReload={reload}>
            <AppearanceProvider>
              <TVScreen />
            </AppearanceProvider>
          </RootErrorBoundary>
        </SafeAreaProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}

function TVScreen() {
  const [projectKey, setProjectKey] = useState<string | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [setupVisible, setSetupVisible] = useState(false);
  const [newChatTarget, setNewChatTarget] = useState<TVNewChatTarget | null>(null);
  const [speakFocusKey, setSpeakFocusKey] = useState<string | null>(null);
  const [previewActive, setPreviewActive] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [previewSelection, setPreviewSelection] = useState<{
    workspaceKey: string;
    id: string;
  } | null>(null);
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const directory = useTVDirectory(projectKey, workspaceId, agentId);
  const {
    hosts,
    registryLoaded,
    projectEntries,
    project,
    workspaceSummary,
    workspace,
    workspaceAgents,
    agent,
    workspaceKey,
    previewOptions,
  } = directory;
  const draftKey = agent ? `${agent.serverId}:${agent.id}` : "";
  const setPrompt = useCallback<Dispatch<SetStateAction<string>>>(
    (value) => {
      if (!draftKey) return;
      setPrompts((current) => ({
        ...current,
        [draftKey]: typeof value === "function" ? value(current[draftKey] ?? "") : value,
      }));
    },
    [draftKey],
  );

  useEffect(() => {
    const runtime = getHostRuntimeStore();
    void runtime.boot().catch((error: unknown) => setBootError(errorText(error)));
    runtime.setAppVisible(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", (state) =>
      runtime.setAppVisible(state === "active"),
    );
    return () => subscription.remove();
  }, []);

  const selectedPreviewId =
    previewSelection?.workspaceKey === workspaceKey ? previewSelection.id : null;
  const previewUrl =
    previewOptions.find((option) => option.id === selectedPreviewId)?.url ??
    previewOptions[0]?.url ??
    null;

  // Pin a selection once directory data arrives so status sorting cannot switch the current chat.
  const resolvedProjectKey = project?.key;
  const resolvedWorkspaceId = workspaceSummary?.id;
  const resolvedAgentId = agent?.id;
  useEffect(() => {
    if (resolvedProjectKey) setProjectKey(resolvedProjectKey);
  }, [resolvedProjectKey]);
  useEffect(() => {
    if (resolvedWorkspaceId) setWorkspaceId(resolvedWorkspaceId);
  }, [resolvedWorkspaceId]);
  useEffect(() => {
    if (resolvedAgentId) setAgentId(resolvedAgentId);
  }, [resolvedAgentId]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (previewActive) {
        setPreviewActive(false);
        return true;
      }
      if (picker) {
        setPicker(null);
        return true;
      }
      if (setupVisible && hosts.length > 0) {
        setSetupVisible(false);
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [hosts.length, picker, previewActive, setupVisible]);

  const choose = useCallback((title: string, options: PickerOption[]) => {
    setSpeakFocusKey(null);
    setPreviewActive(false);
    setPicker({ title, options });
  }, []);
  const chooseProject = useCallback((key: string) => {
    setProjectKey(key);
    setWorkspaceId(null);
    setAgentId(null);
  }, []);
  const closeSetup = useCallback(() => setSetupVisible(false), []);
  const closePicker = useCallback(() => setPicker(null), []);
  const closeNewChat = useCallback(() => setNewChatTarget(null), []);
  const openNewChat = useCallback(() => {
    if (!project || !workspace) return;
    setPreviewActive(false);
    setNewChatTarget({
      serverId: project.serverId,
      workspaceId: workspace.id,
      workspaceTitle: workspace.title ?? workspace.name,
      cwd: workspace.workspaceDirectory,
    });
  }, [project, workspace]);
  const chatCreated = useCallback(
    (created: AgentSnapshotPayload) => {
      if (!newChatTarget) return;
      getHostRuntimeStore().acceptAgentSnapshot(
        newChatTarget.serverId,
        normalizeAgentSnapshot(created, newChatTarget.serverId),
      );
      setAgentId(created.id);
      setSpeakFocusKey(`${newChatTarget.serverId}:${created.id}`);
      setNewChatTarget(null);
    },
    [newChatTarget],
  );
  const consumeSpeakFocus = useCallback(() => setSpeakFocusKey(null), []);
  const activatePreview = useCallback(() => setPreviewActive(true), []);
  const exitPreview = useCallback(() => setPreviewActive(false), []);
  const chooseProjects = useCallback(
    () =>
      choose(
        "Project",
        projectEntries.map((entry) => ({
          id: entry.key,
          label: entry.label,
          select: () => chooseProject(entry.key),
        })),
      ),
    [choose, chooseProject, projectEntries],
  );
  const chooseWorkspaces = useCallback(
    () =>
      choose(
        "Workspace",
        (project?.workspaces ?? []).map((entry) => ({
          id: entry.id,
          label: entry.title ?? entry.name,
          select: () => {
            setWorkspaceId(entry.id);
            setAgentId(null);
          },
        })),
      ),
    [choose, project?.workspaces],
  );
  const chooseChats = useCallback(
    () =>
      choose("Chat", [
        ...(workspace ? [{ id: "new-chat", label: "+ New chat", select: openNewChat }] : []),
        ...workspaceAgents.map((entry) => ({
          id: entry.id,
          label: `${entry.title ?? entry.provider} · ${entry.status}`,
          select: () => setAgentId(entry.id),
        })),
      ]),
    [choose, openNewChat, workspace, workspaceAgents],
  );
  const chooseHosts = useCallback(() => {
    const options = hosts.map((host) => ({
      id: host.serverId,
      label: host.label,
      select: () => {
        const first = projectEntries.find((entry) => entry.serverId === host.serverId);
        if (first) chooseProject(first.key);
      },
    }));
    options.push({ id: "add", label: "Add host", select: () => setSetupVisible(true) });
    choose("Host", options);
  }, [choose, chooseProject, hosts, projectEntries]);
  const choosePreview = useCallback(
    () =>
      choose(
        "Service preview",
        previewOptions.map((option) => ({
          id: option.id,
          label: option.label,
          select: () => setPreviewSelection({ workspaceKey, id: option.id }),
        })),
      ),
    [choose, previewOptions, workspaceKey],
  );

  if (!registryLoaded && !bootError)
    return (
      <View style={styles.root}>
        <Text style={styles.heading}>Connecting to Paseo…</Text>
      </View>
    );
  if (setupVisible || hosts.length === 0)
    return <TVHostSetup onClose={hosts.length ? closeSetup : undefined} />;
  return (
    <>
      <TVWorkspaceView
        directory={directory}
        prompt={prompts[draftKey] ?? ""}
        setPrompt={setPrompt}
        focusSpeak={speakFocusKey !== null && speakFocusKey === draftKey}
        onSpeakFocused={consumeSpeakFocus}
        previewUrl={previewUrl}
        previewActive={previewActive}
        bootError={bootError}
        chooseProjects={chooseProjects}
        chooseWorkspaces={chooseWorkspaces}
        chooseChats={chooseChats}
        openNewChat={openNewChat}
        chooseHosts={chooseHosts}
        activatePreview={activatePreview}
        exitPreview={exitPreview}
        choosePreview={choosePreview}
      />
      <TVPicker picker={picker} onClose={closePicker} />
      {newChatTarget ? (
        <TVNewChat target={newChatTarget} onCreated={chatCreated} onClose={closeNewChat} />
      ) : null}
    </>
  );
}

function TVPicker({ picker, onClose }: { picker: Picker | null; onClose(): void }) {
  if (!picker) return null;
  // Keep the preview mounted beneath the picker so switching chats preserves page state.
  return (
    <Modal visible onRequestClose={onClose}>
      <View style={styles.root}>
        <Text style={styles.heading}>{picker.title}</Text>
        <ScrollView style={styles.grow} contentContainerStyle={styles.pickerContent}>
          {picker.options.length ? (
            picker.options.map((option, index) => (
              <TVPickerItem
                key={option.id}
                option={option}
                preferred={index === 0}
                onClose={onClose}
              />
            ))
          ) : (
            <Text style={styles.hint}>No items available.</Text>
          )}
        </ScrollView>
        <TVButton onPress={onClose}>Back</TVButton>
      </View>
    </Modal>
  );
}

function useTVDirectory(
  projectKey: string | null,
  workspaceId: string | null,
  agentId: string | null,
) {
  const hosts = useHosts();
  const registryLoaded = useHostRegistryLoaded();
  const { projects, isLoading, refetch } = useProjects();
  const { agents } = useAggregatedAgents();
  const projectEntries = useMemo(
    () =>
      projects.flatMap((entry) =>
        entry.hosts.map((host) =>
          Object.assign({}, host, {
            key: `${host.serverId}:${host.projectId}`,
            label: `${host.projectCustomName ?? host.projectName}${hosts.length > 1 ? ` · ${host.serverName}` : ""}`,
          }),
        ),
      ),
    [hosts.length, projects],
  );
  const project = projectEntries.find((entry) => entry.key === projectKey) ?? projectEntries[0];
  const workspaceSummary =
    project?.workspaces.find((entry) => entry.id === workspaceId) ?? project?.workspaces[0];
  const workspace = useSessionStore((state) =>
    project && workspaceSummary
      ? (state.sessions[project.serverId]?.workspaces.get(workspaceSummary.id) ?? null)
      : null,
  );
  const serverId = project?.serverId ?? hosts[0]?.serverId ?? "";
  const runtime = useHostRuntimeSnapshot(serverId);
  const workspaceAgents = useMemo(
    () =>
      agents.filter((agent) => agent.serverId === serverId && agent.workspaceId === workspace?.id),
    [agents, serverId, workspace?.id],
  );
  const agent = workspaceAgents.find((entry) => entry.id === agentId) ?? workspaceAgents[0];
  const workspaceKey = workspace ? `${serverId}:${workspace.id}` : "";
  const previewOptions = useMemo(
    () => buildPreviewOptions(workspace?.scripts ?? [], runtime?.activeConnection ?? null),
    [runtime?.activeConnection, workspace?.scripts],
  );
  return {
    hosts,
    registryLoaded,
    isLoading,
    refetch,
    projectEntries,
    project,
    workspaceSummary,
    workspace,
    workspaceAgents,
    agent,
    runtime,
    workspaceKey,
    previewOptions,
  };
}

function buildPreviewOptions(
  scripts: WorkspaceScriptPayload[],
  activeConnection: ActiveConnection | null,
) {
  const options: { id: string; label: string; url: string }[] = [];
  for (const script of scripts) {
    const targets = resolveWorkspaceScriptLink({ script, activeConnection })
      .targets.filter((target) => {
        try {
          return !new URL(target.url).hostname.endsWith(".localhost");
        } catch {
          return false;
        }
      })
      .sort((left, right) => Number(right.kind === "direct") - Number(left.kind === "direct"));
    for (const target of targets) {
      const id = `${script.scriptName}:${target.kind}`;
      options.push({ id, label: `${script.scriptName} · ${target.kind}`, url: target.url });
      for (const link of resolveWorkspaceScriptQuickLinks({
        baseUrl: target.url,
        links: script.links,
      })) {
        options.push({
          id: `${id}:${link.path}`,
          label: `${script.scriptName} / ${link.label} · ${target.kind}`,
          url: link.url,
        });
      }
    }
  }
  return options;
}

function getConnectionMessage(
  runtime: ReturnType<typeof useHostRuntimeSnapshot>,
  loading: boolean,
) {
  const message =
    runtime?.connectionStatus === "online"
      ? "Connected"
      : (runtime?.lastError ?? "Connecting to host…");
  return loading ? `${message} · Updating workspaces…` : message;
}

function TVPickerItem({
  option,
  preferred,
  onClose,
}: {
  option: PickerOption;
  preferred: boolean;
  onClose(): void;
}) {
  const select = useCallback(() => {
    option.select();
    onClose();
  }, [onClose, option]);
  return (
    <TVButton hasTVPreferredFocus={preferred} onPress={select}>
      {option.label}
    </TVButton>
  );
}

function TVWorkspaceView({
  directory,
  prompt,
  setPrompt,
  focusSpeak,
  onSpeakFocused,
  previewUrl,
  previewActive,
  bootError,
  chooseProjects,
  chooseWorkspaces,
  chooseChats,
  openNewChat,
  chooseHosts,
  activatePreview,
  exitPreview,
  choosePreview,
}: {
  directory: ReturnType<typeof useTVDirectory>;
  prompt: string;
  setPrompt: Dispatch<SetStateAction<string>>;
  focusSpeak: boolean;
  onSpeakFocused(): void;
  previewUrl: string | null;
  previewActive: boolean;
  bootError: string | null;
  chooseProjects(): void;
  chooseWorkspaces(): void;
  chooseChats(): void;
  openNewChat(): void;
  chooseHosts(): void;
  activatePreview(): void;
  exitPreview(): void;
  choosePreview(): void;
}) {
  const { project, workspace, agent, runtime, isLoading, refetch, workspaceKey } = directory;
  const connectionMessage = getConnectionMessage(runtime, isLoading);
  return (
    <View style={[styles.root, styles.workspace]}>
      {project ? (
        <TVClientActivity serverId={project.serverId} agentId={agent?.id ?? null} />
      ) : null}
      <View style={styles.row}>
        <Text style={styles.heading}>Paseo TV</Text>
        <TVButton style={styles.grow} hasTVPreferredFocus onPress={chooseProjects}>
          Project: {project?.label ?? "Choose"}
        </TVButton>
        <TVButton style={styles.grow} onPress={chooseWorkspaces}>
          Workspace: {workspace?.title ?? workspace?.name ?? "Choose"}
        </TVButton>
        <TVButton style={styles.grow} onPress={chooseChats}>
          Chat: {agent?.title ?? agent?.provider ?? "Choose"}
        </TVButton>
        <TVMenu>
          <Text style={styles.hint}>{connectionMessage}</Text>
          <TVMenuAction preferred onSelect={chooseHosts}>
            Hosts
          </TVMenuAction>
          <TVMenuAction onSelect={refetch}>Refresh</TVMenuAction>
        </TVMenu>
      </View>
      {bootError ? <Text style={styles.error}>{bootError}</Text> : null}
      <View style={styles.split}>
        <View style={styles.pane}>
          {agent ? (
            <TVChat
              key={`${agent.serverId}:${agent.id}`}
              agent={agent}
              prompt={prompt}
              setPrompt={setPrompt}
              focusSpeak={focusSpeak}
              onSpeakFocused={onSpeakFocused}
            />
          ) : (
            <View style={styles.messages}>
              <Text style={styles.messageText}>
                {workspace
                  ? "No chats in this workspace yet."
                  : "Choose a workspace to get started."}
              </Text>
              {workspace ? <TVButton onPress={openNewChat}>New chat</TVButton> : null}
            </View>
          )}
        </View>
        <TVPreview
          key={workspaceKey}
          url={previewUrl}
          active={previewActive}
          onActivate={activatePreview}
          onExit={exitPreview}
          onChoose={choosePreview}
        />
      </View>
    </View>
  );
}

function TVHostSetup({ onClose }: { onClose?: () => void }) {
  const { probeAndUpsertDirectConnection } = useHostMutations();
  const [endpoint, setEndpoint] = useState("localhost:6767");
  const [password, setPassword] = useState("");
  const [tls, setTls] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connect = useCallback(async () => {
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      await probeAndUpsertDirectConnection({
        endpoint: endpoint.trim(),
        useTls: tls,
        ...(password ? { password } : {}),
      });
      onClose?.();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }, [endpoint, onClose, password, probeAndUpsertDirectConnection, tls]);
  const toggleTls = useCallback(() => setTls((value) => !value), []);
  const handleConnect = useCallback(() => {
    void connect();
  }, [connect]);
  return (
    <View style={styles.root}>
      <View style={styles.setup}>
        <Text style={styles.messageText}>Connect Paseo TV</Text>
        <Text style={styles.hint}>
          Enter your computer’s Paseo address and port. localhost works when an ADB reverse tunnel
          is configured.
        </Text>
        <Text style={styles.heading}>Host address</Text>
        <TVTextInput
          accessibilityLabel="Host address and port"
          initialValue={endpoint}
          onChangeText={setEndpoint}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
        />
        <Text style={styles.heading}>Host password (if configured)</Text>
        <TVTextInput
          accessibilityLabel="Host password"
          initialValue={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
        />
        <View style={styles.row}>
          <TVButton selected={tls} disabled={busy} onPress={toggleTls}>
            TLS: {tls ? "On" : "Off"}
          </TVButton>
          <TVButton hasTVPreferredFocus disabled={busy || !endpoint.trim()} onPress={handleConnect}>
            {busy ? "Connecting…" : "Connect"}
          </TVButton>
          {onClose ? (
            <TVButton disabled={busy} onPress={onClose}>
              Cancel
            </TVButton>
          ) : null}
        </View>
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
    </View>
  );
}

function TVChat({
  agent,
  prompt,
  setPrompt,
  focusSpeak,
  onSpeakFocused,
}: {
  agent: AggregatedAgent;
  prompt: string;
  setPrompt: Dispatch<SetStateAction<string>>;
  focusSpeak: boolean;
  onSpeakFocused(): void;
}) {
  const { client, connected, owner, status } = useTVTimeline(agent.serverId, agent.id);
  const permission = useTVPermission(agent.serverId, agent.id, client);
  const tail = useSessionStore(
    (state) => state.sessions[agent.serverId]?.agentStreamTail.get(agent.id) ?? EMPTY_ITEMS,
  );
  const head = useSessionStore(
    (state) => state.sessions[agent.serverId]?.agentStreamHead.get(agent.id) ?? EMPTY_ITEMS,
  );
  const hasOlder = useSessionStore(
    (state) => state.sessions[agent.serverId]?.agentTimelineHasOlder.get(agent.id) === true,
  );
  const scrollRef = useRef<ScrollView>(null);
  const scrollPosition = useRef(0);
  const viewportHeight = useRef(240);
  const followLatest = useRef(true);
  const [busy, setBusy] = useState<"send" | "stop" | "older" | null>(null);
  const [dictating, setDictating] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const toggleActivity = useCallback(() => setShowActivity((value) => !value), []);
  const items = useMemo(
    () =>
      [...tail, ...head].filter(
        (item) =>
          showActivity ||
          item.kind === "user_message" ||
          item.kind === "assistant_message" ||
          item.kind === "notification",
      ),
    [head, tail, showActivity],
  );
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = useCallback(async (kind: NonNullable<typeof busy>, action: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
    } catch (failure) {
      if (mounted.current) setError(errorText(failure));
    } finally {
      if (mounted.current) setBusy(null);
    }
  }, []);
  const speak = useCallback(() => setDictating(true), []);
  const closeDictation = useCallback(() => setDictating(false), []);
  const acceptTranscript = useCallback(
    (text: string) => setPrompt((current) => (current ? `${current} ${text}` : text)),
    [setPrompt],
  );
  const send = useCallback(() => {
    void run("send", async () => {
      if (!client || !connected) throw new Error("Host is offline.");
      await dispatchComposerAgentMessage({
        client,
        agentId: agent.id,
        text: prompt.trim(),
        attachments: [],
        submission: createMessageSubmissionWriter(agent.serverId),
        encodeImages: async () => [],
      });
      setPrompt("");
      followLatest.current = true;
      scrollRef.current?.scrollToEnd({ animated: false });
    });
  }, [agent.id, agent.serverId, client, connected, prompt, run, setPrompt]);
  const older = useCallback(() => {
    void run("older", async () => {
      const timeline = selectAgentTimelineState(
        useSessionStore.getState().sessions[agent.serverId],
        agent.id,
      );
      if (timeline.status !== "synced" || !timeline.range) return;
      followLatest.current = false;
      await getHostRuntimeStore().fetchAgentTimeline(
        agent.serverId,
        agent.id,
        planTimelineOlderFetch({ epoch: timeline.range.epoch, seq: timeline.range.startSeq }),
      );
    });
  }, [agent.id, agent.serverId, run]);
  const clearPrompt = useCallback(() => setPrompt(""), [setPrompt]);
  const stop = useCallback(() => {
    void run("stop", async () => {
      if (client) await client.cancelAgent(agent.id);
    });
  }, [agent.id, client, run]);
  const page = useCallback((amount: number) => {
    followLatest.current = false;
    scrollRef.current?.scrollTo({
      y: Math.max(0, scrollPosition.current + amount),
      animated: true,
    });
  }, []);
  const pageUp = useCallback(() => page(-viewportHeight.current * 0.85), [page]);
  const pageDown = useCallback(() => page(viewportHeight.current * 0.85), [page]);
  const latest = useCallback(() => {
    followLatest.current = true;
    scrollRef.current?.scrollToEnd({ animated: false });
  }, []);
  const retry = useCallback(() => owner?.retryVisibleAgentTimeline(agent.id), [agent.id, owner]);
  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    scrollPosition.current = contentOffset.y;
    viewportHeight.current = layoutMeasurement.height;
    followLatest.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 32;
  }, []);
  const handleContentSizeChange = useCallback(() => {
    if (followLatest.current) scrollRef.current?.scrollToEnd({ animated: false });
  }, []);
  const handleHistoryLayout = useCallback((event: LayoutChangeEvent) => {
    viewportHeight.current = event.nativeEvent.layout.height;
  }, []);
  const timelineMessage = getTimelineMessage(connected, owner?.getAgentTimelineError(agent.id));

  if (permission && client)
    return (
      <TVPermission
        key={permission.id}
        serverId={agent.serverId}
        agentId={agent.id}
        request={permission}
        client={client}
        connected={connected}
      />
    );

  return (
    <>
      <View style={styles.row}>
        <Text numberOfLines={1} style={[styles.hint, styles.grow]}>
          {agent.status}
        </Text>
        <TVButton accessibilityLabel="Page up" onPress={pageUp}>
          ↑
        </TVButton>
        <TVButton accessibilityLabel="Page down" onPress={pageDown}>
          ↓
        </TVButton>
        <TVButton onPress={latest}>Latest</TVButton>
        <TVMenu label="⋯" accessibilityLabel="Chat options">
          <TVMenuAction preferred onSelect={toggleActivity}>
            {showActivity ? "Hide activity" : "Show activity"}
          </TVMenuAction>
          <TVMenuAction disabled={!hasOlder || !connected || busy !== null} onSelect={older}>
            Load older messages
          </TVMenuAction>
          <TVMenuAction disabled={busy !== null || !prompt} onSelect={clearPrompt}>
            Clear draft
          </TVMenuAction>
        </TVMenu>
      </View>
      {dictating ? (
        <TVDictation
          serverId={agent.serverId}
          client={client}
          onTranscript={acceptTranscript}
          onClose={closeDictation}
        />
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {status !== "ready" ? (
        <View style={styles.row}>
          <Text style={[styles.hint, styles.grow]}>{timelineMessage}</Text>
          {status === "error" ? <TVButton onPress={retry}>Retry</TVButton> : null}
        </View>
      ) : null}
      <TVFocusContainer active={false} style={styles.chat}>
        <ScrollView
          ref={scrollRef}
          style={styles.grow}
          contentContainerStyle={styles.messages}
          onScroll={handleScroll}
          scrollEventThrottle={100}
          maintainVisibleContentPosition={HISTORY_ANCHOR}
          onLayout={handleHistoryLayout}
          onContentSizeChange={handleContentSizeChange}
        >
          {items.map((item) => (
            <TVMessage
              key={item.id}
              item={item}
              client={client}
              serverId={agent.serverId}
              workspaceRoot={agent.cwd}
            />
          ))}
        </ScrollView>
      </TVFocusContainer>
      <View style={styles.composer}>
        <TVButton
          accessibilityLabel="Speak prompt"
          hasTVPreferredFocus={focusSpeak && connected && busy === null}
          onFocus={onSpeakFocused}
          disabled={!connected || busy !== null}
          onPress={speak}
        >
          Speak
        </TVButton>
        <TVDraft prompt={prompt} onChangeText={setPrompt} disabled={busy === "send"} />
        <TVButton disabled={!connected || busy !== null || !prompt.trim()} onPress={send}>
          {busy === "send" ? "Sending…" : "Send"}
        </TVButton>
        {agent.turn.phase === "open" ? (
          <TVButton disabled={!connected || busy !== null} onPress={stop}>
            Stop
          </TVButton>
        ) : null}
      </View>
    </>
  );
}

function getTimelineMessage(connected: boolean, error: string | null | undefined) {
  if (!connected) return "Reconnecting to host…";
  return error ?? "Updating messages…";
}

function TVTurnSummary({ item }: { item: TurnSummaryItem }) {
  const summary = useOverviewSummaryLabel(item.tools) || "Turn details";
  return (
    <View style={styles.message}>
      <Text style={styles.messageLabel}>Activity</Text>
      <Text style={styles.messageText}>{summary}</Text>
    </View>
  );
}

const TVMessage = memo(function TVMessage({
  item,
  client,
  serverId,
  workspaceRoot,
}: {
  item: StreamItem;
  client: DaemonClient | null;
  serverId: string;
  workspaceRoot: string;
}) {
  let label: string;
  let text: string;
  switch (item.kind) {
    case "user_message":
      label = "You";
      text = item.text;
      break;
    case "assistant_message":
      label = "Assistant";
      text = item.text;
      break;
    case "thought":
      label = "Thinking";
      text = item.text;
      break;
    case "notification":
      label = item.level;
      text = item.message;
      break;
    case "tool_call":
      label = "Tool";
      text = `${item.payload.source === "agent" ? item.payload.data.name : item.payload.data.toolName} · ${item.payload.data.status}`;
      break;
    case "todo_list":
      label = "Tasks";
      text = item.items.map((task) => `${task.completed ? "✓" : "•"} ${task.text}`).join("\n");
      break;
    case "compaction":
      label = "Context";
      text = item.status === "loading" ? "Compacting…" : "Context compacted";
      break;
    case "plugin":
      label = "Plugin";
      text = item.itemKind;
      break;
    case "turn_summary":
      return <TVTurnSummary item={item} />;
    default:
      return assertUnreachable(item);
  }
  if (!text.trim()) return null;
  return (
    <View style={[styles.message, item.kind === "user_message" ? styles.userMessage : null]}>
      <Text style={styles.messageLabel}>{label}</Text>
      {item.kind === "assistant_message" ? (
        <TVMarkdown
          text={text}
          client={client}
          serverId={serverId}
          workspaceRoot={workspaceRoot}
          occurrenceKey={item.id}
        />
      ) : (
        <Text style={styles.messageText}>{text}</Text>
      )}
    </View>
  );
});

function TVPreview({
  url,
  active,
  onActivate,
  onExit,
  onChoose,
}: {
  url: string | null;
  active: boolean;
  onActivate(): void;
  onExit(): void;
  onChoose(): void;
}) {
  const webRef = useRef<WebView>(null);
  const [hasEntered, setHasEntered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const source = useMemo(() => ({ uri: url ?? "about:blank" }), [url]);
  const reload = useCallback(() => {
    setError(null);
    webRef.current?.reload();
  }, []);
  const loadStart = useCallback(() => setLoading(true), []);
  const loadEnd = useCallback(() => setLoading(false), []);
  const handleError = useCallback<NonNullable<WebViewProps["onError"]>>(
    (event) => setError(event.nativeEvent.description),
    [],
  );
  const handleHttpError = useCallback<NonNullable<WebViewProps["onHttpError"]>>(
    (event) => setError(`HTTP ${event.nativeEvent.statusCode}: ${event.nativeEvent.url}`),
    [],
  );
  const shouldLoad = useCallback<NonNullable<WebViewProps["onShouldStartLoadWithRequest"]>>(
    (request) => /^https?:\/\//i.test(request.url) || request.url === "about:blank",
    [],
  );
  useEffect(() => {
    setError(null);
  }, [url]);
  useEffect(() => {
    if (active) {
      setHasEntered(true);
    }
  }, [active]);
  return (
    <View style={styles.pane}>
      <View style={styles.row}>
        <TVButton style={styles.grow} accessibilityLabel="Choose service URL" onPress={onChoose}>
          {loading ? "Loading…" : (url?.replace(/^https?:\/\//i, "") ?? "Choose service")}
        </TVButton>
        <TVButton disabled={!url} onPress={reload}>
          Reload
        </TVButton>
        <TVButton
          hasTVPreferredFocus={hasEntered && !active}
          disabled={!url}
          selected={active}
          onPress={active ? onExit : onActivate}
        >
          {active ? "Leave preview" : "Enter preview"}
        </TVButton>
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <TVFocusContainer
        active={active}
        style={[styles.preview, active ? styles.previewActive : null]}
      >
        {url ? (
          <WebView
            ref={webRef}
            source={source}
            focusable={active}
            javaScriptEnabled
            domStorageEnabled
            onLoadStart={loadStart}
            onLoadEnd={loadEnd}
            onError={handleError}
            onHttpError={handleHttpError}
            onShouldStartLoadWithRequest={shouldLoad}
          />
        ) : (
          <View style={styles.messages}>
            <Text style={styles.messageText}>
              Start a workspace service on your computer, then choose its URL here.
            </Text>
            <Text style={styles.hint}>
              The Shield must be able to reach the service address. A localhost URL needs its own
              ADB reverse tunnel.
            </Text>
          </View>
        )}
      </TVFocusContainer>
    </View>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

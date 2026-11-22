import { useCallback, useMemo, useRef, useState } from "react";
import { Modal, ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMutation } from "@tanstack/react-query";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { materializeAgentProfile, useAgentProfiles, type AgentProfile } from "@/agent-profiles";
import { formatThinkingOptionLabel } from "@/agent-controls/labels";
import {
  buildSelectableProviderSelectorProviders,
  getProviderModelRows,
  type ProviderSelectionModelRow,
  type ProviderSelectorProvider,
} from "@/provider-selection/provider-selection";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { TVButton } from "./controls";

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    padding: theme.spacing[6],
    gap: theme.spacing[3],
    backgroundColor: theme.colors.surface0,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xl,
    fontWeight: theme.fontWeight.medium,
  },
  text: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.lg },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.lg },
  body: { flex: 1, gap: theme.spacing[3] },
  choices: { gap: theme.spacing[2] },
}));

export interface TVNewChatTarget {
  serverId: string;
  workspaceId: string;
  workspaceTitle: string;
  cwd: string;
}

export interface TVChatSelection {
  provider: string;
  modelId: string;
  modeId?: string;
  thinkingOptionId?: string;
  options?: Record<string, unknown>;
  idempotencyKey: string;
}

export function TVNewChat({
  target,
  onCreated,
  onClose,
}: {
  target: TVNewChatTarget;
  onCreated(agent: AgentSnapshotPayload): void;
  onClose(): void;
}) {
  const client = useHostRuntimeClient(target.serverId);
  const connected = useHostRuntimeIsConnected(target.serverId);
  const snapshot = useProvidersSnapshot(target.serverId, { cwd: target.cwd });
  const agentProfiles = useAgentProfiles(target.serverId);
  const providers = useMemo(
    () =>
      buildSelectableProviderSelectorProviders(snapshot.entries, {
        isConnected: connected,
        selectedProvider: null,
      }),
    [snapshot.entries, connected],
  );
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  const { refetchIfStale } = snapshot;
  const retry = useCallback(() => refetchIfStale(), [refetchIfStale]);
  const create = useCallback(
    async (selection: TVChatSelection) => {
      if (!client || !connected) throw new Error("Host disconnected. Reconnect and try again.");
      setBusy(true);
      try {
        const agent = await client.createAgent({
          workspaceId: target.workspaceId,
          idempotencyKey: selection.idempotencyKey,
          config: {
            provider: selection.provider,
            cwd: target.cwd,
            ...(selection.modelId ? { model: selection.modelId } : {}),
            ...(selection.modeId ? { modeId: selection.modeId } : {}),
            ...(selection.thinkingOptionId ? { thinkingOptionId: selection.thinkingOptionId } : {}),
            ...(selection.options ? { providerOptions: selection.options } : {}),
          },
        });
        onCreated(agent);
      } finally {
        setBusy(false);
      }
    },
    [client, connected, onCreated, target.cwd, target.workspaceId],
  );
  let unavailable: string | null = null;
  if (!snapshot.entries && !connected)
    unavailable = "Host disconnected. Reconnect to create a chat.";
  else if (!snapshot.supportsSnapshot)
    unavailable = "Update the host to choose an agent and model.";
  else if (!snapshot.entries) unavailable = snapshot.error ?? "Loading agents…";
  else if (!providers.length) unavailable = "No agents are enabled on this host.";
  return (
    <Modal visible onRequestClose={close}>
      <View style={styles.root}>
        <Text style={styles.title}>New chat · {target.workspaceTitle}</Text>
        {unavailable ? (
          <View style={styles.body}>
            <Text style={styles.text}>{unavailable}</Text>
            {snapshot.error ? <TVButton onPress={retry}>Retry</TVButton> : null}
            <TVButton onPress={close}>Back</TVButton>
          </View>
        ) : (
          <TVNewChatForm
            providers={providers}
            profiles={agentProfiles.isSupported ? agentProfiles.profiles : []}
            connected={connected}
            onCreate={create}
            onClose={close}
          />
        )}
      </View>
    </Modal>
  );
}

export function TVNewChatForm({
  providers,
  profiles,
  connected,
  onCreate,
  onClose,
}: {
  providers: ProviderSelectorProvider[];
  profiles: AgentProfile[] | null;
  connected: boolean;
  onCreate(selection: TVChatSelection): Promise<void>;
  onClose(): void;
}) {
  const [providerId, setProviderId] = useState<string | null>(null);
  const requestIds = useRef(new Map<string, string>());
  const inFlight = useRef(false);
  const creation = useMutation({ mutationFn: onCreate, retry: false });
  const { mutateAsync, reset, isPending, error } = creation;
  const provider = providers.find((entry) => entry.id === providerId);
  const providerProfiles = profiles?.filter((profile) => profile.provider === providerId) ?? [];
  const selectProvider = useCallback(
    (id: string) => {
      reset();
      setProviderId(id);
    },
    [reset],
  );
  const back = useCallback(() => {
    if (inFlight.current) return;
    if (providerId) {
      reset();
      setProviderId(null);
    } else onClose();
  }, [onClose, providerId, reset]);
  const select = useCallback(
    async (choiceId: string, settings: Omit<TVChatSelection, "idempotencyKey">) => {
      if (inFlight.current || !connected) return;
      inFlight.current = true;
      // A profile edited between attempts is a new request, even if its id is unchanged.
      const requestKey = JSON.stringify([choiceId, settings]);
      let idempotencyKey = requestIds.current.get(requestKey);
      if (!idempotencyKey) {
        idempotencyKey = `tv-chat-${globalThis.crypto.randomUUID()}`;
        requestIds.current.set(requestKey, idempotencyKey);
      }
      try {
        await mutateAsync({ ...settings, idempotencyKey });
      } catch {
        // React Query retains the failure for the inline error and an explicit retry.
      } finally {
        inFlight.current = false;
      }
    },
    [connected, mutateAsync],
  );
  const selectModel = useCallback(
    (row: ProviderSelectionModelRow) =>
      select(`model:${row.favoriteKey}`, { provider: row.provider, modelId: row.modelId }),
    [select],
  );
  const selectProfile = useCallback(
    (profile: AgentProfile) => select(`profile:${profile.id}`, materializeAgentProfile(profile)),
    [select],
  );
  return (
    <View style={styles.body}>
      <Text style={styles.text}>{provider ? provider.label : "Choose an agent"}</Text>
      {!connected ? (
        <Text style={styles.error}>Host disconnected. Reconnect to create a chat.</Text>
      ) : null}
      {isPending ? <Text style={styles.text}>Creating chat…</Text> : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          Could not create chat: {error.message}. Select the same model or agent profile to retry.
        </Text>
      ) : null}
      <ScrollView style={styles.body} contentContainerStyle={styles.choices}>
        {provider ? (
          <>
            {profiles === null ? <Text style={styles.text}>Loading agent profiles…</Text> : null}
            {providerProfiles.length > 0 ? <Text style={styles.text}>Agent profiles</Text> : null}
            {providerProfiles.map((profile, index) => (
              <TVProfileChoice
                key={profile.id}
                profile={profile}
                provider={provider}
                preferred={index === 0}
                disabled={isPending || !connected}
                onSelect={selectProfile}
              />
            ))}
            <Text style={styles.text}>Models · Default preset</Text>
            <TVModelChoices
              provider={provider}
              preferred={providerProfiles.length === 0}
              disabled={isPending || !connected}
              onSelect={selectModel}
            />
          </>
        ) : (
          providers.map((entry, index) => (
            <TVProviderChoice
              key={entry.id}
              provider={entry}
              preferred={index === 0}
              onSelect={selectProvider}
            />
          ))
        )}
      </ScrollView>
      <TVButton onPress={back} disabled={isPending}>
        Back
      </TVButton>
    </View>
  );
}

function TVProviderChoice({
  provider,
  preferred,
  onSelect,
}: {
  provider: ProviderSelectorProvider;
  preferred: boolean;
  onSelect(id: string): void;
}) {
  const select = useCallback(() => onSelect(provider.id), [onSelect, provider.id]);
  return (
    <TVButton hasTVPreferredFocus={preferred} onPress={select}>
      {provider.label}
    </TVButton>
  );
}

function TVModelChoices({
  provider,
  preferred: preferModel,
  disabled,
  onSelect,
}: {
  provider: ProviderSelectorProvider;
  preferred: boolean;
  disabled: boolean;
  onSelect(row: ProviderSelectionModelRow): Promise<void>;
}) {
  const selection = provider.modelSelection;
  if (selection.kind === "loading") return <Text style={styles.text}>Loading models…</Text>;
  if (selection.kind === "error") return <Text style={styles.error}>{selection.message}</Text>;
  const preferred = selection.rows.find((row) => row.isDefault) ?? selection.rows[0];
  return selection.rows.map((row) => (
    <TVModelChoice
      key={row.favoriteKey}
      row={row}
      preferred={preferModel && row === preferred}
      disabled={disabled}
      onSelect={onSelect}
    />
  ));
}

function TVProfileChoice({
  profile,
  provider,
  preferred,
  disabled,
  onSelect,
}: {
  profile: AgentProfile;
  provider: ProviderSelectorProvider;
  preferred: boolean;
  disabled: boolean;
  onSelect(profile: AgentProfile): Promise<void>;
}) {
  const select = useCallback(() => {
    void onSelect(profile);
  }, [onSelect, profile]);
  const modelId = profile.model?.trim() ?? "";
  const model = getProviderModelRows(provider).find((row) => row.modelId === modelId);
  const modelLabel = model?.modelLabel ?? (modelId || "Default model");
  const reasoningId = profile.thinkingOptionId?.trim() ?? "";
  const reasoningLabel = reasoningId ? formatThinkingOptionLabel({ id: reasoningId }) : "Default";
  const description = `${modelLabel} · Reasoning: ${reasoningLabel}`;
  return (
    <TVButton
      hasTVPreferredFocus={preferred}
      disabled={disabled}
      onPress={select}
      labelLines={2}
      accessibilityLabel={profile.name}
      accessibilityHint={description}
      description={description}
    >
      {profile.name}
    </TVButton>
  );
}

function TVModelChoice({
  row,
  preferred,
  disabled,
  onSelect,
}: {
  row: ProviderSelectionModelRow;
  preferred: boolean;
  disabled: boolean;
  onSelect(row: ProviderSelectionModelRow): Promise<void>;
}) {
  const select = useCallback(() => {
    void onSelect(row);
  }, [onSelect, row]);
  const label = row.isDefault ? `${row.modelLabel} (default)` : row.modelLabel;
  return (
    <TVButton hasTVPreferredFocus={preferred} disabled={disabled} onPress={select}>
      {label}
    </TVButton>
  );
}

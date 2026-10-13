import { useCallback, useMemo, useRef, useState } from "react";
import { Modal, ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMutation } from "@tanstack/react-query";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  buildSelectableProviderSelectorProviders,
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
  const providers = useMemo(
    () => buildSelectableProviderSelectorProviders(snapshot.entries),
    [snapshot.entries],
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
  connected,
  onCreate,
  onClose,
}: {
  providers: ProviderSelectorProvider[];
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
  const selectModel = useCallback(
    async (row: ProviderSelectionModelRow) => {
      if (inFlight.current || !connected) return;
      inFlight.current = true;
      let idempotencyKey = requestIds.current.get(row.favoriteKey);
      if (!idempotencyKey) {
        idempotencyKey = `tv-chat-${globalThis.crypto.randomUUID()}`;
        requestIds.current.set(row.favoriteKey, idempotencyKey);
      }
      try {
        await mutateAsync({ provider: row.provider, modelId: row.modelId, idempotencyKey });
      } catch {
        // React Query retains the failure for the inline error and an explicit retry.
      } finally {
        inFlight.current = false;
      }
    },
    [connected, mutateAsync],
  );
  return (
    <View style={styles.body}>
      <Text style={styles.text}>
        {provider ? `${provider.label} · Default preset` : "Choose an agent"}
      </Text>
      {!connected ? (
        <Text style={styles.error}>Host disconnected. Reconnect to create a chat.</Text>
      ) : null}
      {isPending ? <Text style={styles.text}>Creating chat…</Text> : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          Could not create chat: {error.message}. Select the model to retry.
        </Text>
      ) : null}
      <ScrollView style={styles.body} contentContainerStyle={styles.choices}>
        {provider ? (
          <TVModelChoices
            provider={provider}
            disabled={isPending || !connected}
            onSelect={selectModel}
          />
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
  disabled,
  onSelect,
}: {
  provider: ProviderSelectorProvider;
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
      preferred={row === preferred}
      disabled={disabled}
      onSelect={onSelect}
    />
  ));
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

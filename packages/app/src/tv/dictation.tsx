import { useCallback } from "react";
import { Modal, ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useDictation } from "@/hooks/use-dictation";
import { useIsDictationReady } from "@/hooks/use-is-dictation-ready";
import {
  useHostRuntimeAgentDirectoryStatus,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { resolveVoiceUnavailableMessage } from "@/utils/server-info-capabilities";
import { TVButton } from "./controls";

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
    padding: theme.spacing[8],
    gap: theme.spacing[4],
  },
  title: { color: theme.colors.foreground, fontSize: theme.fontSize.xl },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.xl },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.lg },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.lg },
  meter: { height: 12, backgroundColor: theme.colors.surface2, overflow: "hidden" },
  level: { height: "100%", backgroundColor: theme.colors.accentBright },
  transcript: { flex: 1 },
  row: { flexDirection: "row", gap: theme.spacing[3] },
}));

interface TVDictationProps {
  serverId: string;
  client: DaemonClient | null;
  onTranscript(text: string): void;
  onClose(): void;
}

export function TVDictation({ serverId, client, onTranscript, onClose }: TVDictationProps) {
  const connected = useHostRuntimeIsConnected(serverId);
  const agentDirectoryStatus = useHostRuntimeAgentDirectoryStatus(serverId);
  const ready = useIsDictationReady({ serverId, isConnected: connected, agentDirectoryStatus });
  const unavailableMessage = useSessionStore((state) =>
    resolveVoiceUnavailableMessage({
      serverInfo: state.sessions[serverId]?.serverInfo,
      mode: "dictation",
    }),
  );
  const acceptTranscript = useCallback(
    (text: string) => {
      onTranscript(text);
      onClose();
    },
    [onClose, onTranscript],
  );
  const canStart = useCallback(() => ready, [ready]);
  const canConfirm = useCallback(() => connected, [connected]);
  const {
    startDictation,
    confirmDictation,
    cancelDictation,
    retryFailedDictation,
    isRecording,
    isProcessing,
    status,
    error,
    duration,
    volume,
    partialTranscript,
  } = useDictation({
    client,
    onTranscript: acceptTranscript,
    canStart,
    canConfirm,
    enableDuration: true,
  });
  const start = useCallback(() => void startDictation(), [startDictation]);
  const finish = useCallback(() => void confirmDictation(), [confirmDictation]);
  const retry = useCallback(() => void retryFailedDictation(), [retryFailedDictation]);
  const cancel = useCallback(() => {
    void cancelDictation().finally(onClose);
  }, [cancelDictation, onClose]);
  const starting = status === "recording" && !isRecording;
  const canRestart = !isRecording && !isProcessing && !starting;
  const volumePercent = Math.round(Math.max(0, Math.min(1, volume)) * 100);
  let message = "Ready to listen. Choose Start listening to try again.";
  if (!ready) message = unavailableMessage ?? "Dictation is unavailable while the host connects.";
  else if (starting) message = "Starting microphone…";
  else if (isProcessing) message = "Transcribing…";
  else if (isRecording) message = `Listening · ${duration}s · Select Finish when you are done.`;

  return (
    <Modal visible onShow={start} onRequestClose={cancel}>
      <View style={styles.root}>
        <Text style={styles.title}>Speak your message</Text>
        <Text style={styles.hint}>{message}</Text>
        <View
          style={styles.meter}
          accessible
          focusable={false}
          accessibilityLabel={`Microphone level ${volumePercent}%`}
        >
          <View style={[styles.level, { width: `${volumePercent}%` }]} />
        </View>
        <ScrollView style={styles.transcript}>
          <Text style={styles.text}>{partialTranscript}</Text>
        </ScrollView>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.row}>
          <TVButton
            hasTVPreferredFocus={isRecording}
            disabled={!isRecording || isProcessing || !connected}
            onPress={finish}
          >
            Finish
          </TVButton>
          {canRestart ? (
            <TVButton disabled={!ready} onPress={status === "failed" ? retry : start}>
              {status === "failed" ? "Retry transcription" : "Start listening"}
            </TVButton>
          ) : null}
          <TVButton onPress={cancel}>Cancel</TVButton>
        </View>
        <Text style={styles.hint}>Finish adds text to your draft. Send it after reviewing.</Text>
      </View>
    </Modal>
  );
}

import { memo, useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { Square } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentBackgroundTask } from "@getpaseo/protocol/agent-background-tasks";
import { ComposerTrackActions, ComposerTrackPill, ComposerTrackRow } from "@/composer/tracks";
import { MenuItem } from "@/components/ui/menu";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import type { AgentBackgroundTasksView } from "./queries";

const ThemedSquare = withUnistyles(Square);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const iconForeground = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export const AgentBackgroundTasksTrack = memo(function AgentBackgroundTasksTrack({
  view,
}: {
  view: AgentBackgroundTasksView;
}) {
  const { t } = useTranslation();
  const label = t("agentBackgroundTasks.count", { count: view.tasks.length });
  const segments = useMemo(() => [{ bucket: null, text: label }], [label]);
  if (!view.visible) return null;
  const error = view.mutation.error ?? view.query.error;
  return (
    <ComposerTrackPill
      testID="agent-background-tasks"
      panelTitle={t("agentBackgroundTasks.title")}
      segments={segments}
    >
      <ComposerTrackActions divided={view.tasks.length > 0}>
        <MenuItem
          onSelect={view.refresh}
          closeOnSelect={false}
          disabled={!view.connected || view.query.isFetching}
          status={view.query.isFetching ? "pending" : "idle"}
          testID="agent-background-tasks-refresh"
        >
          {t("agentBackgroundTasks.refresh")}
        </MenuItem>
        {view.tasks.length > 0 ? (
          <MenuItem
            onSelect={view.stopAll}
            closeOnSelect={false}
            disabled={!view.connected || view.mutation.isPending}
            status={
              view.mutation.isPending && view.mutation.variables?.kind === "clean"
                ? "pending"
                : "idle"
            }
            testID="agent-background-tasks-stop-all"
          >
            {t("agentBackgroundTasks.stopAll")}
          </MenuItem>
        ) : null}
      </ComposerTrackActions>
      {error ? (
        <ComposerTrackRow>
          <Text style={styles.error} accessibilityRole="alert">
            {t("agentBackgroundTasks.failed", { message: error.message })}
          </Text>
        </ComposerTrackRow>
      ) : null}
      {view.tasks.map((task) => (
        <BackgroundTaskRow
          key={task.id}
          task={task}
          stopping={
            view.active &&
            view.mutation.isPending &&
            view.mutation.variables?.kind === "terminate" &&
            view.mutation.variables.taskId === task.id
          }
          disabled={!view.connected || view.mutation.isPending}
          onStop={view.stop}
        />
      ))}
    </ComposerTrackPill>
  );
});

function BackgroundTaskRow({
  task,
  stopping,
  disabled,
  onStop,
}: {
  task: AgentBackgroundTask;
  stopping: boolean;
  disabled: boolean;
  onStop: (taskId: string) => void;
}) {
  const { t } = useTranslation();
  const label = stopping ? t("agentBackgroundTasks.stopping") : t("agentBackgroundTasks.stop");
  const stop = useCallback(() => onStop(task.id), [onStop, task.id]);
  return (
    <ComposerTrackRow>
      <View style={styles.task}>
        <Text style={styles.command} selectable>
          {task.command}
        </Text>
        <Text style={styles.detail} selectable>
          {task.cwd}
        </Text>
        {task.pid !== null && task.pid !== undefined ? (
          <Text style={styles.detail}>{t("agentBackgroundTasks.pid", { pid: task.pid })}</Text>
        ) : null}
      </View>
      <ToolbarButton
        label={label}
        onPress={stop}
        disabled={disabled}
        testID={`agent-background-task-stop-${task.id}`}
      >
        {stopping ? (
          <ThemedLoadingSpinner uniProps={iconForeground} />
        ) : (
          <ThemedSquare size={ICON_SIZE.sm} uniProps={iconForeground} />
        )}
      </ToolbarButton>
    </ComposerTrackRow>
  );
}

const styles = StyleSheet.create((theme) => ({
  task: { flex: 1, minWidth: 0, gap: theme.spacing[1] },
  command: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  detail: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
}));

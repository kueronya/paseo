import type { AgentGoal, AgentGoalUpdate } from "@getpaseo/protocol/agent-goals";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useMutation } from "@tanstack/react-query";
import { CirclePause, CirclePlay, Maximize2, Target, Trash2 } from "lucide-react-native";
import { memo, useCallback } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import { formatDuration } from "@/utils/time";

const ThemedTarget = withUnistyles(Target);
const ThemedTrash = withUnistyles(Trash2);
const ThemedPause = withUnistyles(CirclePause);
const ThemedResume = withUnistyles(CirclePlay);
const ThemedEdit = withUnistyles(Maximize2);
const ThemedSpinner = withUnistyles(LoadingSpinner);
const mutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

type GoalAction = { kind: "set"; update: AgentGoalUpdate } | { kind: "clear" };

export interface AgentGoalControlProps {
  serverId: string;
  agentId: string;
  goal: AgentGoal | null;
  canControl: boolean;
  client: Pick<DaemonClient, "setAgentGoal" | "clearAgentGoal"> | null;
  disabled?: boolean;
}

export interface AgentGoalAttachmentProps extends AgentGoalControlProps {
  onEdit: () => void;
}

export const AgentGoalAttachment = memo(function AgentGoalAttachment({
  agentId,
  goal,
  canControl,
  client,
  onEdit,
  disabled: externallyDisabled = false,
}: AgentGoalAttachmentProps) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const mutation = useMutation({
    mutationFn: async (action: GoalAction) => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      if (action.kind === "clear") return client.clearAgentGoal(agentId);
      return client.setAgentGoal(agentId, action.update);
    },
  });
  const { mutate } = mutation;
  const pause = useCallback(() => mutate({ kind: "set", update: { status: "paused" } }), [mutate]);
  const resume = useCallback(() => mutate({ kind: "set", update: { status: "active" } }), [mutate]);
  const clear = useCallback(() => mutate({ kind: "clear" }), [mutate]);
  if (!goal) return null;

  const statusKey = goalStatusKey(goal.status);
  const statusLabel = statusKey ? t(statusKey) : goal.status;
  const canResume = ["paused", "blocked", "usageLimited", "budgetLimited"].includes(goal.status);
  const disabled = mutation.isPending || client === null || externallyDisabled;
  const error = mutation.error instanceof Error ? mutation.error.message : null;
  const elapsed =
    goal.timeUsedSeconds === undefined ? null : formatDuration(goal.timeUsedSeconds * 1000);

  return (
    <View testID="agent-goal-attachment">
      <View style={[styles.row, isCompact && styles.compactRow]}>
        <ThemedTarget size={14} uniProps={mutedMapping} />
        <Text style={styles.label} numberOfLines={1} testID="agent-goal-track">
          <Text style={styles.status} testID="agent-goal-status">
            {statusLabel}
          </Text>{" "}
          <Text testID="agent-goal-objective">{goal.objective}</Text>
          {elapsed ? <Text testID="agent-goal-elapsed">{` · ${elapsed}`}</Text> : null}
        </Text>
        {mutation.isPending ? (
          <View testID="agent-goal-pending" accessibilityRole="progressbar">
            <ThemedSpinner size="small" uniProps={mutedMapping} />
          </View>
        ) : null}
        {canControl ? (
          <View style={styles.actions}>
            <ToolbarButton
              label={t("agentGoals.clear")}
              compact={isCompact}
              disabled={disabled}
              onPress={clear}
              testID="agent-goal-clear"
            >
              <ThemedTrash size={14} uniProps={mutedMapping} />
            </ToolbarButton>
            {goal.status === "active" ? (
              <ToolbarButton
                label={t("agentGoals.pause")}
                compact={isCompact}
                disabled={disabled}
                onPress={pause}
                testID="agent-goal-pause"
              >
                <ThemedPause size={14} uniProps={mutedMapping} />
              </ToolbarButton>
            ) : null}
            {canResume ? (
              <ToolbarButton
                label={t("agentGoals.resume")}
                compact={isCompact}
                disabled={disabled}
                onPress={resume}
                testID="agent-goal-resume"
              >
                <ThemedResume size={14} uniProps={mutedMapping} />
              </ToolbarButton>
            ) : null}
            <ToolbarButton
              label={t("agentGoals.edit")}
              compact={isCompact}
              disabled={disabled}
              onPress={onEdit}
              testID="agent-goal-edit"
            >
              <ThemedEdit size={14} uniProps={mutedMapping} />
            </ToolbarButton>
          </View>
        ) : null}
      </View>
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </View>
  );
});

function goalStatusKey(status: string) {
  switch (status) {
    case "active":
      return "agentGoals.pursuing" as const;
    case "paused":
      return "agentGoals.paused" as const;
    case "blocked":
      return "agentGoals.blocked" as const;
    case "usageLimited":
      return "agentGoals.usageLimited" as const;
    case "budgetLimited":
      return "agentGoals.budgetLimited" as const;
    case "complete":
    case "completed":
      return "agentGoals.complete" as const;
    default:
      return null;
  }
}

const styles = StyleSheet.create((theme) => ({
  row: {
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[3],
    gap: theme.spacing[2],
  },
  compactRow: { minHeight: 44 },
  label: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  status: { color: theme.colors.foreground },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    gap: theme.spacing[2],
  },
  error: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
}));

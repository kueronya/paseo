import type { AgentGoalUpdate } from "@getpaseo/protocol/agent-goals";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { useIsCompactFormFactor } from "@/constants/layout";
import { openGoalForm } from "./form";
import type { AgentGoalControlProps } from "./track";

export interface AgentGoalEditorProps extends AgentGoalControlProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AgentGoalEditor(props: AgentGoalEditorProps) {
  if (!props.open) return null;
  return <OpenAgentGoalEditor key={`${props.serverId}:${props.agentId}`} {...props} />;
}

function OpenAgentGoalEditor({
  agentId,
  goal,
  client,
  canControl,
  onOpenChange,
  disabled: externallyDisabled = false,
}: AgentGoalEditorProps) {
  const { t } = useTranslation();
  const size = useIsCompactFormFactor() ? "md" : "sm";
  const [model] = useState(() => openGoalForm(goal));
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  useEffect(() => () => model.close(), [model]);
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  const mutation = useMutation({
    mutationFn: async (update: AgentGoalUpdate) => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      return client.setAgentGoal(agentId, update);
    },
    onSuccess: close,
  });
  const { mutate } = mutation;
  const pending = mutation.isPending;
  const disabled = pending || !canControl || client === null || externallyDisabled;
  const error = mutation.error instanceof Error ? mutation.error.message : null;
  const submit = useCallback(() => {
    if (state.submission && !disabled) mutate(state.submission);
  }, [state.submission, disabled, mutate]);
  const requestClose = useCallback(() => {
    if (!pending) close();
  }, [pending, close]);
  const header = useMemo<SheetHeader>(
    () => ({ title: t(goal ? "agentGoals.edit" : "agentGoals.set") }),
    [goal, t],
  );
  const canSave = !disabled && state.submission !== null;
  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Button
          variant="secondary"
          size="md"
          style={styles.footerButton}
          onPress={requestClose}
          disabled={pending}
        >
          {t("common.actions.cancel")}
        </Button>
        <Button
          variant="default"
          size="md"
          style={styles.footerButton}
          onPress={submit}
          disabled={!canSave}
          loading={pending}
          testID="agent-goal-save"
        >
          {t("agentGoals.save")}
        </Button>
      </View>
    ),
    [requestClose, pending, submit, canSave, t],
  );

  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={requestClose}
      footer={footer}
      desktopMaxWidth={440}
      testID="agent-goal-editor"
    >
      <Field label={t("agentGoals.objective")}>
        <FormTextInput
          size={size}
          initialValue={state.objective}
          onChangeText={model.setObjective}
          accessibilityLabel={t("agentGoals.objective")}
          placeholder={t("agentGoals.objective")}
          editable={!disabled}
          multiline
          autoFocus
          testID="agent-goal-objective-input"
        />
      </Field>
      <Field
        label={t("agentGoals.tokenBudget")}
        error={state.invalidBudget ? t("agentGoals.invalidBudget") : null}
      >
        <FormTextInput
          size={size}
          initialValue={state.tokenBudget}
          onChangeText={model.setTokenBudget}
          accessibilityLabel={t("agentGoals.tokenBudget")}
          placeholder={t("agentGoals.unlimited")}
          editable={!disabled}
          keyboardType="number-pad"
          onSubmitEditing={submit}
          testID="agent-goal-budget-input"
        />
      </Field>
      {goal?.tokensUsed !== undefined ? (
        <Text style={styles.metadata}>
          {t("agentGoals.tokensUsed", { count: goal.tokensUsed })}
        </Text>
      ) : null}
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: { flex: 1, flexDirection: "row", gap: theme.spacing[3] },
  footerButton: { flex: 1 },
  metadata: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
}));

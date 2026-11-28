import { useCallback, useEffect } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StyleSheet } from "react-native-unistyles";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import {
  CheckoutMergeConflictError,
  useCheckoutGitActionsStore,
  type CheckoutMergeConflict,
} from "@/git/actions-store";
import { useSettings } from "@/hooks/use-settings";
import { openWorkspaceChanges } from "@/workspace-tabs/open-supporting-view";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";

export function mergeConflictWorkspaceKey(serverId: string, workspaceId?: string | null) {
  return buildWorkspaceTabPersistenceKey({ serverId, workspaceId: workspaceId ?? "" });
}

export function useMergeConflictToast(workspaceKey: string | null) {
  const toast = useToast();

  return useCallback(
    (error: unknown): boolean => {
      if (!workspaceKey || !(error instanceof CheckoutMergeConflictError)) return false;
      const conflict = useCheckoutGitActionsStore.getState().mergeConflictByWorkspace[workspaceKey];
      if (!conflict || conflict.viewed) return true;

      const dismiss = toast.show(<MergeConflictToast workspaceKey={workspaceKey} />, {
        variant: "error",
        durationMs: null,
        onDismiss: () => unsubscribe(),
      });
      // When Changes is opened through any entry point, the inline alert takes over.
      const unsubscribe = useCheckoutGitActionsStore.subscribe((state) => {
        if (state.mergeConflictByWorkspace[workspaceKey] !== conflict) dismiss();
      });
      return true;
    },
    [toast, workspaceKey],
  );
}

function MergeConflictToast({ workspaceKey }: { workspaceKey: string }) {
  const { t } = useTranslation();
  const preferences = useSettings((settings) => settings.openInSidePane);
  const isCompact = useIsCompactFormFactor();
  const handleOpenChanges = useCallback(() => {
    openWorkspaceChanges({ workspaceKey, isCompact, preferences });
  }, [isCompact, preferences, workspaceKey]);

  return (
    <View style={styles.toastContent}>
      <Text style={styles.toastMessage}>{t("workspace.git.mergeConflict.title")}</Text>
      <Button size="sm" variant="outline" onPress={handleOpenChanges}>
        {t("workspace.git.mergeConflict.openChanges")}
      </Button>
    </View>
  );
}

function conflictGuidance(conflict: CheckoutMergeConflict, t: TFunction): string {
  const { baseRef, actionId } = conflict;
  const branch = baseRef.replace(/^(?:refs\/heads\/|(?:refs\/remotes\/)?origin\/)/, "");
  if (actionId === "merge-branch") {
    return t("workspace.git.mergeConflict.intoBase", { baseRef: branch });
  }
  // A fully qualified ref names an exact branch. Only short names use the host's local/origin choice.
  if (/^refs\/(?:heads|remotes)\//.test(baseRef)) {
    return t("workspace.git.mergeConflict.fromBase", { baseRef });
  }
  return t("workspace.git.mergeConflict.fromBranch", { baseRef: branch });
}

export function MergeConflictAlert({
  serverId,
  workspaceId,
  active = true,
}: {
  serverId: string;
  workspaceId?: string | null;
  active?: boolean;
}) {
  const { t } = useTranslation();
  const workspaceKey = mergeConflictWorkspaceKey(serverId, workspaceId);
  const conflict = useCheckoutGitActionsStore((state) =>
    workspaceKey ? state.mergeConflictByWorkspace[workspaceKey] : undefined,
  );
  useEffect(() => {
    if (active && workspaceKey && conflict) {
      useCheckoutGitActionsStore.getState().viewMergeConflict(workspaceKey, conflict);
    }
  }, [active, conflict, workspaceKey]);

  const handleDismiss = useCallback(() => {
    if (workspaceKey && conflict) {
      useCheckoutGitActionsStore.getState().dismissMergeConflict(workspaceKey, conflict);
    }
  }, [conflict, workspaceKey]);

  if (!conflict) return null;
  return (
    <View style={styles.alert}>
      <Alert
        variant="error"
        size="sm"
        title={t("workspace.git.mergeConflict.title")}
        description={conflictGuidance(conflict, t)}
        testID="changes-merge-conflict"
      >
        <Button size="sm" variant="outline" onPress={handleDismiss}>
          {t("common.actions.dismiss")}
        </Button>
      </Alert>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  toastContent: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  toastMessage: {
    flexShrink: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  alert: {
    marginHorizontal: theme.spacing[2],
    marginVertical: theme.spacing[2],
  },
}));

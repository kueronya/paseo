import { useCallback, useReducer } from "react";
import { Text, View } from "react-native";
import { KeyRound } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { getDesktopHost } from "@/desktop/host";
import type { Theme } from "@/styles/theme";
import { BrowserCredentialSuggestions } from "./suggestions";
import {
  getBrowserCredentialPromptId,
  initialBrowserCredentialActionState,
  reduceBrowserCredentialAction,
  useBrowserCredentialPromptStore,
} from "./model";

const ThemedKeyRound = withUnistyles(KeyRound);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function BrowserCredentialPromptBar({
  browserId,
  visible = true,
}: {
  browserId: string;
  visible?: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const prompt = useBrowserCredentialPromptStore(
    (state) => state.promptsByBrowserId[browserId] ?? null,
  );
  const clear = useBrowserCredentialPromptStore((state) => state.clear);
  const [actionState, dispatchAction] = useReducer(
    reduceBrowserCredentialAction,
    initialBrowserCredentialActionState,
  );
  const promptId = prompt ? getBrowserCredentialPromptId(prompt) : null;
  const currentActionState =
    actionState.status !== "idle" && actionState.promptId === promptId
      ? actionState
      : initialBrowserCredentialActionState;
  const pendingAction =
    currentActionState.status === "pending" ? currentActionState.actionId : null;
  const actionError = currentActionState.status === "error" ? currentActionState.message : null;

  const dismiss = useCallback(async () => {
    if (!prompt || !promptId || pendingAction) {
      return;
    }
    dispatchAction({ type: "started", promptId, actionId: "dismiss" });
    try {
      const input = prompt.type === "offer" ? { offerId: promptId } : { requestId: promptId };
      const dismissed = await getDesktopHost()?.browser?.credentials?.dismiss(input);
      if (!dismissed) {
        throw new Error("Browser credential dismissal was rejected");
      }
      clear(browserId, promptId);
      dispatchAction({ type: "finished", promptId });
    } catch {
      dispatchAction({
        type: "failed",
        promptId,
        message: t("workspace.browser.credentials.dismissFailed"),
      });
    }
  }, [browserId, clear, pendingAction, prompt, promptId, t]);

  const save = useCallback(async () => {
    if (!prompt || prompt.type !== "save" || !promptId || pendingAction) {
      return;
    }
    dispatchAction({ type: "started", promptId, actionId: "save" });
    try {
      const saved = await getDesktopHost()?.browser?.credentials?.respondToSave({
        requestId: prompt.requestId,
        save: true,
      });
      if (!saved) {
        throw new Error("Browser credential save request was rejected");
      }
      clear(browserId, promptId);
      dispatchAction({ type: "finished", promptId });
      toast.show(t("workspace.browser.credentials.saved"), { variant: "success" });
    } catch {
      dispatchAction({
        type: "failed",
        promptId,
        message: t("workspace.browser.credentials.saveFailed"),
      });
    }
  }, [browserId, clear, pendingAction, prompt, promptId, t, toast]);

  const fill = useCallback(
    async (credentialId: string) => {
      if (!prompt || prompt.type !== "offer" || !promptId || pendingAction) {
        return;
      }
      dispatchAction({ type: "started", promptId, actionId: credentialId });
      try {
        const filled = await getDesktopHost()?.browser?.credentials?.fillOffer({
          offerId: prompt.offerId,
          credentialId,
        });
        if (!filled) {
          throw new Error("Browser credential fill request was rejected");
        }
        clear(browserId, promptId);
        dispatchAction({ type: "finished", promptId });
      } catch {
        dispatchAction({
          type: "failed",
          promptId,
          message: t("workspace.browser.credentials.fillFailed"),
        });
      }
    },
    [browserId, clear, pendingAction, prompt, promptId, t],
  );

  if (!prompt || !visible) {
    return null;
  }

  if (prompt.type === "offer") {
    return prompt.anchor ? (
      <BrowserCredentialSuggestions
        browserId={browserId}
        anchor={prompt.anchor}
        accounts={prompt.accounts}
        pendingAction={pendingAction}
        error={actionError}
        onFill={fill}
        onDismiss={dismiss}
      />
    ) : null;
  }

  const title = t(
    prompt.isUpdate
      ? "workspace.browser.credentials.updateTitle"
      : "workspace.browser.credentials.saveTitle",
    { username: prompt.username },
  );

  return (
    <View style={styles.container} testID="browser-credential-prompt">
      <View style={styles.content}>
        <View style={styles.iconWrap}>
          <ThemedKeyRound size={16} uniProps={mutedIconMapping} />
        </View>
        <View style={styles.copy}>
          <Text numberOfLines={1} style={styles.title}>
            {title}
          </Text>
          <Text style={styles.scope} numberOfLines={1}>
            {prompt.scopeLabel}
            {prompt.path}
          </Text>
        </View>
        <View style={styles.actions}>
          <Button
            size="sm"
            variant="default"
            loading={pendingAction === "save"}
            disabled={pendingAction !== null}
            onPress={save}
          >
            {t(
              prompt.isUpdate
                ? "workspace.browser.credentials.update"
                : "workspace.browser.credentials.save",
            )}
          </Button>
          <Button size="sm" variant="ghost" disabled={pendingAction !== null} onPress={dismiss}>
            {t("workspace.browser.credentials.notNow")}
          </Button>
        </View>
      </View>
      {actionError ? (
        <Text style={styles.error} accessibilityRole="alert">
          {actionError}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  return {
    container: {
      minHeight: 48,
      gap: theme.spacing[2],
      paddingHorizontal: theme.spacing[3],
      paddingVertical: theme.spacing[2],
      borderBottomWidth: 1,
      borderBottomColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
    },
    content: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[3],
    },
    iconWrap: {
      width: 28,
      height: 28,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: theme.borderRadius.md,
      backgroundColor: theme.colors.surface2,
    },
    copy: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
    },
    scope: {
      color: theme.colors.foregroundMuted,
      fontSize: theme.fontSize.sm,
      marginTop: theme.spacing[1],
    },
    actions: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "flex-end",
      gap: theme.spacing[2],
      flexShrink: 0,
    },
    error: {
      color: theme.colors.statusDanger,
      fontSize: theme.fontSize.sm,
    },
  };
});

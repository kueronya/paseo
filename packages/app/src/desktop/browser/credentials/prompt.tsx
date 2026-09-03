import { useCallback, useReducer } from "react";
import { Text, View } from "react-native";
import { ChevronDown, KeyRound } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { createControlGeometry } from "@/components/ui/control-geometry";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useToast } from "@/contexts/toast-context";
import { getDesktopHost } from "@/desktop/host";
import type { Theme } from "@/styles/theme";
import {
  getBrowserCredentialPromptId,
  initialBrowserCredentialActionState,
  reduceBrowserCredentialAction,
  type BrowserCredentialOfferPrompt,
  useBrowserCredentialPromptStore,
} from "./model";

const ThemedKeyRound = withUnistyles(KeyRound);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function CredentialAccountMenuItem({
  account,
  disabled,
  onFill,
}: {
  account: BrowserCredentialOfferPrompt["accounts"][number];
  disabled: boolean;
  onFill: (credentialId: string) => void;
}) {
  const handleSelect = useCallback(
    () => onFill(account.credentialId),
    [account.credentialId, onFill],
  );
  return (
    <DropdownMenuItem disabled={disabled} onSelect={handleSelect} tooltip={account.username}>
      {account.username}
    </DropdownMenuItem>
  );
}

function CredentialAccountMenu({
  accounts,
  pendingAction,
  onFill,
}: {
  accounts: BrowserCredentialOfferPrompt["accounts"];
  pendingAction: string | null;
  onFill: (credentialId: string) => void;
}) {
  const { t } = useTranslation();
  const disabled = pendingAction !== null;
  const triggerStyle = useCallback(
    ({ open, pressed }: { open: boolean; pressed: boolean }) => [
      styles.accountPickerTrigger,
      open ? styles.accountPickerTriggerOpen : null,
      pressed ? styles.accountPickerTriggerPressed : null,
      disabled ? styles.accountPickerTriggerDisabled : null,
    ],
    [disabled],
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        style={triggerStyle}
        testID="browser-credential-account-picker"
      >
        <Text numberOfLines={1} style={styles.accountPickerTriggerText}>
          {t("common.actions.select")}
        </Text>
        {pendingAction ? (
          <ThemedLoadingSpinner size="small" uniProps={mutedIconMapping} />
        ) : (
          <ThemedChevronDown size={14} uniProps={mutedIconMapping} />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        minWidth={200}
        maxWidth={320}
        maxHeight={280}
        scrollable
        testID="browser-credential-account-menu"
      >
        {accounts.map((account) => (
          <CredentialAccountMenuItem
            key={account.credentialId}
            account={account}
            disabled={disabled}
            onFill={onFill}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function BrowserCredentialPromptBar({ browserId }: { browserId: string }) {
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

  if (!prompt) {
    return null;
  }

  const title =
    prompt.type === "save"
      ? t(
          prompt.isUpdate
            ? "workspace.browser.credentials.updateTitle"
            : "workspace.browser.credentials.saveTitle",
          { username: prompt.username },
        )
      : t("workspace.browser.credentials.offerTitle");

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
          {prompt.type === "save" ? (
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
          ) : (
            <CredentialAccountMenu
              accounts={prompt.accounts}
              pendingAction={pendingAction}
              onFill={fill}
            />
          )}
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
  const geometry = createControlGeometry(theme);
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
    accountPickerTrigger: {
      ...geometry.buttonSm,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: theme.spacing[2],
      borderWidth: 1,
      borderColor: theme.colors.borderAccent,
      backgroundColor: "transparent",
    },
    accountPickerTriggerOpen: {
      backgroundColor: theme.colors.interactionHighlight,
    },
    accountPickerTriggerPressed: {
      opacity: 0.85,
    },
    accountPickerTriggerDisabled: {
      opacity: theme.opacity[50],
    },
    accountPickerTriggerText: {
      color: theme.colors.foreground,
      fontSize: theme.fontSize.base,
      fontWeight: theme.fontWeight.normal,
    },
    error: {
      color: theme.colors.statusDanger,
      fontSize: theme.fontSize.sm,
    },
  };
});

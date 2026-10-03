import { useCallback, useEffect, useReducer, useRef, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { getDesktopHost, type DesktopBrowserCredentialMetadata } from "@/desktop/host";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { reduceBrowserCredentials, type BrowserCredentialRemovalStatus } from "./settings-model";

function CredentialRow({
  credential,
  isFirst,
  removalStatus,
  onRemove,
}: {
  credential: DesktopBrowserCredentialMetadata;
  isFirst: boolean;
  removalStatus: BrowserCredentialRemovalStatus | undefined;
  onRemove: (credential: DesktopBrowserCredentialMetadata) => void;
}) {
  const { t } = useTranslation();
  const remove = useCallback(() => onRemove(credential), [credential, onRemove]);
  const accountLabel = credential.username ?? t("settings.general.browserCredentials.unreadable");
  return (
    <View style={[settingsStyles.row, !isFirst && settingsStyles.rowBorder]}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{accountLabel}</Text>
        <Text style={settingsStyles.rowHint}>
          {credential.scope.label}
          {credential.scope.path}
        </Text>
        {removalStatus === "error" ? (
          <Text style={settingsStyles.rowError} accessibilityRole="alert">
            {t("settings.general.browserCredentials.removeFailed")}
          </Text>
        ) : null}
      </View>
      <Button variant="outline" size="sm" loading={removalStatus === "pending"} onPress={remove}>
        {t("settings.general.browserCredentials.remove")}
      </Button>
    </View>
  );
}

export function BrowserCredentialsSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [state, dispatch] = useReducer(reduceBrowserCredentials, { status: "loading" });
  const loadRequestIdRef = useRef(0);

  const loadCredentials = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;
    dispatch({ type: "loadStarted" });
    const list = getDesktopHost()?.browser?.credentials?.list;
    if (typeof list !== "function") {
      dispatch({ type: "failed" });
      return;
    }
    try {
      const result = await list();
      if (loadRequestIdRef.current === requestId) {
        dispatch({ type: "loaded", result });
      }
    } catch {
      if (loadRequestIdRef.current === requestId) {
        dispatch({ type: "failed" });
      }
    }
  }, []);

  useEffect(() => {
    void loadCredentials();
    return () => {
      loadRequestIdRef.current += 1;
    };
  }, [loadCredentials]);

  const removeCredential = useCallback(
    async (credential: DesktopBrowserCredentialMetadata) => {
      if (state.status !== "ready" || Object.values(state.removalsById).includes("pending")) {
        return;
      }
      const confirmed = await confirmDialog({
        title: t("settings.general.browserCredentials.removeTitle"),
        message: t("settings.general.browserCredentials.removeMessage", {
          username: credential.username ?? t("settings.general.browserCredentials.unreadable"),
          scope: `${credential.scope.label}${credential.scope.path}`,
        }),
        confirmLabel: t("settings.general.browserCredentials.remove"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
      dispatch({ type: "removeStarted", id: credential.id });
      try {
        const removed = await getDesktopHost()?.browser?.credentials?.remove(credential.id);
        if (!removed) {
          throw new Error("Browser credential removal was rejected");
        }
        dispatch({ type: "removeFinished", id: credential.id, removed: true });
        toast.show(t("settings.general.browserCredentials.removed"), { variant: "success" });
      } catch {
        dispatch({ type: "removeFinished", id: credential.id, removed: false });
      }
    },
    [state, t, toast],
  );

  let content: ReactNode;
  if (state.status === "loading") {
    content = (
      <View style={settingsStyles.row}>
        <Text style={settingsStyles.rowHint}>
          {t("settings.general.browserCredentials.loading")}
        </Text>
      </View>
    );
  } else if (state.status === "error") {
    content = (
      <View style={settingsStyles.row}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowError}>
            {t("settings.general.browserCredentials.loadFailed")}
          </Text>
        </View>
        <Button variant="outline" size="sm" onPress={loadCredentials}>
          {t("common.actions.retry")}
        </Button>
      </View>
    );
  } else if (!state.result.available) {
    const unavailableKey =
      state.result.reason === "insecure-linux-store"
        ? "settings.general.browserCredentials.insecureLinux"
        : "settings.general.browserCredentials.encryptionUnavailable";
    content = (
      <>
        <View style={settingsStyles.row}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowTitle}>
              {t("settings.general.browserCredentials.unavailable")}
            </Text>
            <Text style={settingsStyles.rowHint}>{t(unavailableKey)}</Text>
          </View>
        </View>
        {state.result.credentials.map((credential) => (
          <CredentialRow
            key={credential.id}
            credential={credential}
            isFirst={false}
            removalStatus={state.removalsById[credential.id]}
            onRemove={removeCredential}
          />
        ))}
      </>
    );
  } else if (state.result.credentials.length === 0) {
    content = (
      <View style={settingsStyles.row}>
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>
            {t("settings.general.browserCredentials.empty")}
          </Text>
          <Text style={settingsStyles.rowHint}>
            {t("settings.general.browserCredentials.description")}
          </Text>
        </View>
      </View>
    );
  } else {
    content = state.result.credentials.map((credential, index) => (
      <CredentialRow
        key={credential.id}
        credential={credential}
        isFirst={index === 0}
        removalStatus={state.removalsById[credential.id]}
        onRemove={removeCredential}
      />
    ));
  }

  return (
    <SettingsSection title={t("settings.general.browserCredentials.title")}>
      <View style={settingsStyles.card}>{content}</View>
    </SettingsSection>
  );
}

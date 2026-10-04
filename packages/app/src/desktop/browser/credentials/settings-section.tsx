import { useCallback, useEffect, useReducer, useRef, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import {
  getDesktopHost,
  type DesktopBrowserProject,
  type DesktopBrowserCredentialMetadata,
} from "@/desktop/host";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { confirmDialog } from "@/utils/confirm-dialog";
import { reduceBrowserCredentials, type BrowserCredentialActionStatus } from "./settings-model";

function CredentialRow({
  credential,
  isFirst,
  actionStatus,
  onRemove,
  onAssign,
}: {
  credential: DesktopBrowserCredentialMetadata;
  isFirst: boolean;
  actionStatus: BrowserCredentialActionStatus | undefined;
  onRemove: (credential: DesktopBrowserCredentialMetadata) => void;
  onAssign: (credential: DesktopBrowserCredentialMetadata) => void;
}) {
  const { t } = useTranslation();
  const assign = useCallback(() => onAssign(credential), [credential, onAssign]);
  const remove = useCallback(() => onRemove(credential), [credential, onRemove]);
  const accountLabel = credential.username ?? t("settings.general.browserCredentials.unreadable");
  return (
    <View style={[settingsStyles.row, !isFirst && settingsStyles.rowBorder]}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{accountLabel}</Text>
        <Text style={settingsStyles.rowHint}>{credential.scope.path}</Text>
        {actionStatus?.status === "error" ? (
          <Text style={settingsStyles.rowError} accessibilityRole="alert">
            {t(
              actionStatus.kind === "assign"
                ? "settings.general.browserCredentials.assignFailed"
                : "settings.general.browserCredentials.removeFailed",
            )}
          </Text>
        ) : null}
      </View>
      {credential.scope.project === null ? (
        <Button
          variant="outline"
          size="sm"
          loading={actionStatus?.kind === "assign" && actionStatus.status === "pending"}
          disabled={actionStatus?.status === "pending"}
          onPress={assign}
        >
          {t("settings.general.browserCredentials.assign")}
        </Button>
      ) : null}
      <Button
        variant="outline"
        size="sm"
        loading={actionStatus?.kind === "remove" && actionStatus.status === "pending"}
        disabled={actionStatus?.status === "pending"}
        onPress={remove}
      >
        {t("settings.general.browserCredentials.remove")}
      </Button>
    </View>
  );
}

export function BrowserCredentialsSection({ project }: { project: DesktopBrowserProject }) {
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
      const result = await list(project);
      if (loadRequestIdRef.current === requestId) {
        dispatch({ type: "loaded", result });
      }
    } catch {
      if (loadRequestIdRef.current === requestId) {
        dispatch({ type: "failed" });
      }
    }
  }, [project]);

  useEffect(() => {
    void loadCredentials();
    return () => {
      loadRequestIdRef.current += 1;
    };
  }, [loadCredentials]);

  const removeCredential = useCallback(
    async (credential: DesktopBrowserCredentialMetadata) => {
      if (
        state.status !== "ready" ||
        Object.values(state.actionsById).some((action) => action?.status === "pending")
      ) {
        return;
      }
      const confirmed = await confirmDialog({
        title: t("settings.general.browserCredentials.removeTitle"),
        message: t("settings.general.browserCredentials.removeMessage", {
          username: credential.username ?? t("settings.general.browserCredentials.unreadable"),
          scope: credential.scope.path,
        }),
        confirmLabel: t("settings.general.browserCredentials.remove"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
      dispatch({ type: "actionStarted", kind: "remove", id: credential.id });
      try {
        const removed = await getDesktopHost()?.browser?.credentials?.remove(
          project,
          credential.id,
        );
        if (!removed) {
          throw new Error("Browser credential removal was rejected");
        }
        dispatch({ type: "removeFinished", id: credential.id, removed: true });
        toast.show(t("settings.general.browserCredentials.removed"), { variant: "success" });
      } catch {
        dispatch({ type: "removeFinished", id: credential.id, removed: false });
      }
    },
    [project, state, t, toast],
  );

  const assignCredential = useCallback(
    async (credential: DesktopBrowserCredentialMetadata) => {
      if (
        state.status !== "ready" ||
        Object.values(state.actionsById).some((action) => action?.status === "pending")
      )
        return;
      dispatch({ type: "actionStarted", kind: "assign", id: credential.id });
      try {
        const assigned = await getDesktopHost()?.browser?.credentials?.assignProject(
          project,
          credential.id,
        );
        if (!assigned) throw new Error("Browser credential assignment was rejected");
        dispatch({ type: "assignFinished", id: credential.id, assigned: true, project });
        toast.show(t("settings.general.browserCredentials.assigned"), { variant: "success" });
      } catch {
        dispatch({ type: "assignFinished", id: credential.id, assigned: false, project });
      }
    },
    [project, state, t, toast],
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
            actionStatus={state.actionsById[credential.id]}
            onRemove={removeCredential}
            onAssign={assignCredential}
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
        </View>
      </View>
    );
  } else {
    content = state.result.credentials.map((credential, index) => (
      <CredentialRow
        key={credential.id}
        credential={credential}
        isFirst={index === 0}
        actionStatus={state.actionsById[credential.id]}
        onRemove={removeCredential}
        onAssign={assignCredential}
      />
    ));
  }

  return (
    <>
      <SettingsSection
        title={t("settings.general.browserCredentials.title")}
        info={t("settings.general.browserCredentials.description")}
      >
        <View style={settingsStyles.card}>{content}</View>
      </SettingsSection>
      {state.status === "ready" && state.result.unassigned.length > 0 ? (
        <SettingsSection
          title={t("settings.general.browserCredentials.unassignedTitle")}
          info={t("settings.general.browserCredentials.unassignedDescription")}
        >
          <View style={settingsStyles.card}>
            {state.result.unassigned.map((credential, index) => (
              <CredentialRow
                key={credential.id}
                credential={credential}
                isFirst={index === 0}
                actionStatus={state.actionsById[credential.id]}
                onRemove={removeCredential}
                onAssign={assignCredential}
              />
            ))}
          </View>
        </SettingsSection>
      ) : null}
    </>
  );
}

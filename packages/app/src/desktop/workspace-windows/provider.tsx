import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { getDesktopHost } from "@/desktop/host";
import { useWorkspaceLayoutStore, collectAllTabs } from "@/stores/workspace-layout-store";
import { findPaneById, findPaneContainingTab } from "@/stores/workspace-layout-actions";
import { getPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import { removeResidentBrowserWebview } from "@/desktop/browser/resident-webviews";
import { useBrowserStore } from "@/desktop/browser/store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { loadAppSettingsFromStorage, persistAppSettings } from "@/hooks/use-settings";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  windowIdsInLayout,
  windowForTab,
  windowForPane,
  isWindowDropTargetAvailable,
  hasWindowTabs,
} from "./layout";
import { panelTargetSupportsHostForWorkspaceKey } from "@/plugins/workspace-panels/locations";
import { flushPendingComposerPublications } from "@/composer/after-paint-publication";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import type {
  WorkspaceWindowLocation,
  WorkspaceWindowDropTarget,
  WorkspaceWindowSelection,
} from "../../../../desktop/src/window/workspace-windows/contract";
import type { JsonValue } from "@getpaseo/protocol/agent-types";

export interface WindowMoveRequest {
  tabIds: string[];
  destination: string;
  asPane: boolean;
  location?: WorkspaceWindowLocation;
  dropTarget?: WorkspaceWindowDropTarget;
}

interface WorkspaceWindowsContextValue {
  windowId: string;
  windowIds: string[];
  pending: boolean;
  create: () => void;
  move: (request: WindowMoveRequest) => void;
  open: (windowId: string) => void;
  paneTabIds: (paneId: string) => string[];
  detach: (tabId: string) => void;
  beginDrag: (tabId: string) => void;
  cancelDrag: () => void;
}

type Operation =
  | { kind: "idle" }
  | { kind: "opening" }
  | { kind: "moving"; request: WindowMoveRequest }
  | { kind: "error"; message: string; retry: () => void };
const WorkspaceWindowsContext = createContext<WorkspaceWindowsContextValue | null>(null);

async function confirmBrowserWindowMove(t: TFunction): Promise<boolean> {
  const settings = await loadAppSettingsFromStorage();
  if (!settings.confirmBrowserWindowMove) return true;

  const input = {
    title: t("workspaceWindows.moveBrowserTitle"),
    message: t("workspaceWindows.moveBrowserMessage"),
    confirmLabel: t("workspaceWindows.moveAndReload"),
    cancelLabel: t("common.actions.cancel"),
  };
  const askWithCheckbox = getDesktopHost()?.dialog?.askWithCheckbox;
  if (!askWithCheckbox) return confirmDialog(input);

  const result = await askWithCheckbox(input.message, {
    title: input.title,
    okLabel: input.confirmLabel,
    cancelLabel: input.cancelLabel,
    checkboxLabel: t("workspaceWindows.dontAskAgain"),
  });
  if (result.confirmed && result.dontAskAgain) {
    await persistAppSettings({ confirmBrowserWindowMove: false });
  }
  return result.confirmed;
}

export function useWorkspaceWindows(): WorkspaceWindowsContextValue | null {
  return useContext(WorkspaceWindowsContext);
}

export function WorkspaceWindowsProvider({
  serverId,
  workspaceId,
  workspaceKey,
  active,
  children,
}: {
  serverId: string;
  workspaceId: string;
  workspaceKey: string;
  active: boolean;
  children: ReactNode;
}) {
  const bridge = getDesktopHost()?.workspaceWindows;
  const { t } = useTranslation();
  const [operation, dispatch] = useReducer((_previous: Operation, next: Operation) => next, {
    kind: "idle",
  });
  const operationPending = useRef(false);
  const lastActiveSelection = useRef<WorkspaceWindowSelection | null>(null);
  const activeWorkspace = useRef(workspaceKey);
  activeWorkspace.current = active ? workspaceKey : "";
  useEffect(
    () => () => {
      activeWorkspace.current = "";
    },
    [],
  );
  const dismiss = useCallback(() => dispatch({ kind: "idle" }), []);
  const layout = useWorkspaceLayoutStore((state) => state.layoutByWorkspace[workspaceKey]);
  const idsKey = layout ? windowIdsInLayout(layout).join(",") : "";
  const windowIds = useMemo(() => (idsKey ? idsKey.split(",") : []), [idsKey]);
  const selection = useMemo(
    () => ({ serverId, workspaceId, route: buildHostWorkspaceRoute(serverId, workspaceId) }),
    [serverId, workspaceId],
  );

  const open = useCallback(
    (windowId: string) => {
      if (!bridge) return;
      void bridge.open(windowId, selection).catch((error: unknown) =>
        dispatch({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
          retry: () => open(windowId),
        }),
      );
    },
    [bridge, selection],
  );

  useEffect(() => {
    if (!active) lastActiveSelection.current = null;
    if (!active || !bridge || bridge.windowId !== "main") return;
    const activate = lastActiveSelection.current !== selection;
    lastActiveSelection.current = selection;
    function select() {
      if (!bridge) return;
      void bridge.selectWorkspace(selection, windowIds, { activate }).catch((error: unknown) =>
        dispatch({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
          retry: select,
        }),
      );
    }
    select();
  }, [active, bridge, selection, windowIds]);

  const createWindow = useCallback(
    function createWindow(requestedWindowId?: string) {
      if (!bridge || operationPending.current) return;
      operationPending.current = true;
      dispatch({ kind: "opening" });
      let destination = requestedWindowId;
      void (async () => {
        const current = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
        if (!current) throw new Error(t("workspaceWindows.workspaceUnavailable"));
        const occupied = windowIdsInLayout(current);
        destination ??= String(Math.max(0, ...occupied.map(Number)) + 1);
        await bridge.open(destination, selection, undefined, false);
        if (activeWorkspace.current !== workspaceKey)
          throw new Error(t("workspaceWindows.workspaceUnavailable"));
        const paneId = useWorkspaceLayoutStore.getState().ensureWindow(workspaceKey, destination);
        if (!paneId) throw new Error(t("workspaceWindows.workspaceUnavailable"));
        await bridge.focus(destination);
        dispatch({ kind: "idle" });
      })()
        .catch((error: unknown) =>
          dispatch({
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
            retry: () => createWindow(destination),
          }),
        )
        .finally(() => {
          operationPending.current = false;
        });
    },
    [bridge, selection, workspaceKey, t],
  );
  const create = useCallback(() => createWindow(), [createWindow]);

  const move = useCallback(
    (request: WindowMoveRequest) => {
      if (!bridge || operationPending.current) return;
      operationPending.current = true;
      dispatch({ kind: "moving", request });
      const resumes: Array<() => void> = [];
      void (async () => {
        const store = useWorkspaceLayoutStore.getState();
        const current = store.layoutByWorkspace[workspaceKey];
        if (!current) throw new Error(t("workspaceWindows.workspaceUnavailable"));
        const tabs = collectAllTabs(current.root).filter((tab) =>
          request.tabIds.includes(tab.tabId),
        );
        if (tabs.every((tab) => windowForTab(current, tab.tabId) === request.destination)) {
          dispatch({ kind: "idle" });
          return;
        }
        if (
          !tabs.every((tab) =>
            panelTargetSupportsHostForWorkspaceKey(workspaceKey, tab.target, "main"),
          )
        )
          throw new Error(t("workspaceWindows.unsupportedPanel"));
        const browsers = tabs.filter((tab) => tab.target.kind === "browser");
        if (browsers.length > 0) {
          const confirmed = await confirmBrowserWindowMove(t);
          if (!confirmed) {
            dispatch({ kind: "idle" });
            return;
          }
        }
        const transfers: Record<string, () => JsonValue> = {};
        for (const tab of tabs) {
          const attributes = getPanelInstanceAttributes({
            serverId,
            workspaceId,
            tabId: tab.tabId,
          });
          if (attributes.prepareWindowMove) {
            const transfer = await attributes.prepareWindowMove();
            transfers[tab.tabId] = transfer.snapshot;
            resumes.push(transfer.resume);
          } else if (attributes.modified) throw new Error(t("workspaceWindows.unsavedFile"));
        }
        let destination = request.destination;
        if (destination === "new") {
          const occupied = new Set(windowIdsInLayout(current));
          let number = 1;
          while (occupied.has(String(number))) number += 1;
          destination = String(number);
        }
        await bridge.open(destination, selection, request.location, false);
        if (activeWorkspace.current !== workspaceKey)
          throw new Error(t("workspaceWindows.workspaceUnavailable"));
        const latest = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
        if (!latest || !isWindowDropTargetAvailable(latest, destination, request.dropTarget))
          throw new Error(t("workspaceWindows.workspaceUnavailable"));
        if (!hasWindowTabs(latest, request.tabIds, bridge.windowId))
          throw new Error(t("workspaceWindows.workspaceUnavailable"));
        flushPendingComposerPublications();
        const transferStates = Object.fromEntries(
          Object.entries(transfers).map(([tabId, snapshot]) => [tabId, snapshot()]),
        );
        // A failed window creation leaves every tab in its original pane.
        for (const tab of browsers) {
          if (tab.target.kind !== "browser") continue;
          const record = useBrowserStore.getState().browsersById[tab.target.browserId];
          if (record)
            useBrowserStore.getState().updateBrowser(record.browserId, { isLoading: false });
          removeResidentBrowserWebview(tab.target.browserId);
        }
        useWorkspaceLayoutStore
          .getState()
          .moveTabsToWindow(
            workspaceKey,
            request.tabIds,
            destination,
            request.asPane,
            transferStates,
            request.dropTarget,
          );
        if (
          !hasWindowTabs(
            useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey],
            request.tabIds,
            destination,
          )
        )
          throw new Error(t("workspaceWindows.workspaceUnavailable"));
        resumes.length = 0;
        dispatch({ kind: "idle" });
        await bridge.focus(destination);
      })()
        .catch((error: unknown) => {
          for (const resume of resumes) resume();
          dispatch({
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
            retry: () => move(request),
          });
        })
        .finally(() => {
          operationPending.current = false;
        });
    },
    [bridge, selection, serverId, workspaceId, workspaceKey, t],
  );

  const paneTabIds = useCallback(
    (paneId: string) => {
      const current = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
      return current ? (findPaneById(current.root, paneId)?.tabIds ?? []) : [];
    },
    [workspaceKey],
  );
  const detach = useCallback(
    (tabId: string) => {
      if (!bridge) return;
      void bridge
        .drop()
        .then(({ windowId: destination, location, target, cancelled }) => {
          if (cancelled) return;
          move({
            tabIds: [tabId],
            destination: destination ?? "new",
            asPane: false,
            location: destination ? undefined : location,
            dropTarget: target,
          });
          return undefined;
        })
        .catch((error: unknown) =>
          dispatch({
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
            retry: () => detach(tabId),
          }),
        );
    },
    [bridge, move],
  );
  const beginDrag = useCallback(
    (tabId: string) => {
      const current = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
      const tab = current && collectAllTabs(current.root).find((entry) => entry.tabId === tabId);
      if (tab && panelTargetSupportsHostForWorkspaceKey(workspaceKey, tab.target, "main"))
        bridge?.beginDrag(workspaceKey, tabId);
    },
    [bridge, workspaceKey],
  );
  const cancelDrag = useCallback(() => bridge?.cancelDrag(), [bridge]);
  useEffect(() => () => bridge?.cancelDrag(), [bridge, workspaceKey]);
  const context = useMemo<WorkspaceWindowsContextValue | null>(
    () =>
      bridge
        ? {
            windowId: bridge.windowId,
            windowIds,
            pending: operation.kind === "moving" || operation.kind === "opening",
            create,
            move,
            open,
            paneTabIds,
            detach,
            beginDrag,
            cancelDrag,
          }
        : null,
    [
      bridge,
      windowIds,
      operation.kind,
      create,
      move,
      open,
      paneTabIds,
      detach,
      beginDrag,
      cancelDrag,
    ],
  );

  if (!bridge) return children;
  return (
    <WorkspaceWindowsContext.Provider value={context}>
      <View style={styles.container}>
        {operation.kind === "moving" ? (
          <Alert title={t("workspaceWindows.moving")} testID="workspace-window-moving" />
        ) : null}
        {operation.kind === "error" ? (
          <Alert
            variant="error"
            title={t("workspaceWindows.failed")}
            description={operation.message}
            testID="workspace-window-error"
          >
            <Button size="sm" onPress={operation.retry}>
              {t("common.actions.retry")}
            </Button>
            <Button size="sm" variant="ghost" onPress={dismiss}>
              {t("common.actions.dismiss")}
            </Button>
          </Alert>
        ) : null}
        {children}
      </View>
    </WorkspaceWindowsContext.Provider>
  );
}

export function focusWindowForTab(workspaceKey: string, tabId: string): void {
  const bridge = getDesktopHost()?.workspaceWindows;
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
  if (!bridge || !layout) return;
  const pane = findPaneContainingTab(layout.root, tabId);
  if (!pane) return;
  const windowId = windowForPane(pane);
  if (windowId !== bridge.windowId)
    void bridge
      .focus(windowId)
      .catch((error: unknown) => console.warn("[workspace-windows] Cannot focus tab", error));
}

const styles = StyleSheet.create({ container: { flex: 1, minHeight: 0 } });

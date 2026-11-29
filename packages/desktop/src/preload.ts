import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { BrowserKeyboardPolicy } from "./features/browser-keyboard/index.js";
import type {
  BrowserProxyStatusSnapshot,
  BrowserProxyTarget,
} from "./features/browser-proxy/index.js";
import type { DesktopWindowChromeMode } from "./window/chrome.js";
import type {
  SharedWindowState,
  WorkspaceWindowSelection,
  WorkspaceWindowLocation,
  WorkspaceWindowDragHover,
  WorkspaceWindowsBridge,
} from "./window/workspace-windows/contract.js";
import type { BrowserProject } from "./features/browser-project.js";

// This preload runs in Electron's sandbox and is tsc-compiled (not bundled), so it MUST
// NOT emit any runtime module load other than "electron" — a require() of a local or
// third-party module throws and aborts the preload before exposeInMainWorld runs, leaving
// window.paseoDesktop undefined (the 0.1.108 regression, #2103). Type-only imports are erased.

type EventHandler = (payload: unknown) => void;

function readArgValue(prefix: string): string | undefined {
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function readWindowChromeMode(): DesktopWindowChromeMode {
  const prefix = "--paseo-window-chrome-mode=";
  const value = process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
  if (value === "native-mac" || value === "custom-windows" || value === "custom-linux") {
    return value;
  }
  // COMPAT(windowChromeMode): added in v0.5.3; remove after 2026-11-25.
  if (process.platform === "darwin") return "native-mac";
  return process.platform === "linux" ? "custom-linux" : "custom-windows";
}

interface AttachedBrowserRegistration {
  project: BrowserProject;
  browserId: string;
  workspaceId: string;
  webContentsId: number;
}

function readWorkspaceState(channel: string, ...args: unknown[]): SharedWindowState {
  const reply: { state: SharedWindowState } | { error: string } = ipcRenderer.sendSync(
    channel,
    ...args,
  );
  if ("error" in reply) throw new Error(reply.error);
  return reply.state;
}

let workspaceSelection: WorkspaceWindowSelection | null = null;
ipcRenderer.on(
  "paseo:workspace-windows:workspace",
  (_event, selection: WorkspaceWindowSelection) => {
    workspaceSelection = selection;
  },
);

const workspaceWindows: WorkspaceWindowsBridge = {
  windowId:
    process.argv
      .find((argument) => argument.startsWith("--paseo-workspace-window="))
      ?.split("=")[1] ?? "main",
  readState: (name, seed) => readWorkspaceState("paseo:workspace-windows:read", name, seed),
  commitState: (name, revision, value) =>
    readWorkspaceState("paseo:workspace-windows:commit", name, revision, value),
  onState: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, name: string, state: SharedWindowState) =>
      handler(name, state);
    ipcRenderer.on("paseo:workspace-windows:state", listener);
    return () => ipcRenderer.removeListener("paseo:workspace-windows:state", listener);
  },
  selectWorkspace: (selection, windowIds, options) =>
    ipcRenderer.invoke("paseo:workspace-windows:select", selection, windowIds, options),
  open: (
    windowId: string,
    selection: WorkspaceWindowSelection,
    location?: WorkspaceWindowLocation,
    show?: boolean,
  ) => ipcRenderer.invoke("paseo:workspace-windows:open", windowId, selection, location, show),
  focus: (windowId) => ipcRenderer.invoke("paseo:workspace-windows:focus", windowId),
  reveal: (windowId, selection) =>
    ipcRenderer.invoke("paseo:workspace-windows:reveal", windowId, selection),
  onWorkspace: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, selection: WorkspaceWindowSelection) =>
      handler(selection);
    ipcRenderer.on("paseo:workspace-windows:workspace", listener);
    if (workspaceSelection) handler(workspaceSelection);
    return () => ipcRenderer.removeListener("paseo:workspace-windows:workspace", listener);
  },
  drop: () => ipcRenderer.invoke("paseo:workspace-windows:drop"),
  beginDrag: (workspaceKey, tabId) =>
    ipcRenderer.send("paseo:workspace-windows:drag-begin", workspaceKey, tabId),
  cancelDrag: () => ipcRenderer.send("paseo:workspace-windows:drag-cancel"),
  reportDropTarget: (requestId, target) =>
    ipcRenderer.send("paseo:workspace-windows:drag-target", requestId, target),
  onDragHover: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, hover: WorkspaceWindowDragHover | null) =>
      handler(hover);
    ipcRenderer.on("paseo:workspace-windows:drag-hover", listener);
    return () => ipcRenderer.removeListener("paseo:workspace-windows:drag-hover", listener);
  },
};

contextBridge.exposeInMainWorld("paseoDesktop", {
  platform: process.platform,
  windowChromeMode: readWindowChromeMode(),
  workspaceWindows,
  browserHostLabel: readArgValue("--paseo-browser-host-label="),
  browserHostInstanceId: readArgValue("--paseo-browser-host-instance-id="),
  invoke: (command: string, args?: Record<string, unknown>) =>
    ipcRenderer.invoke("paseo:invoke", command, args),
  getPendingOpenProject: () =>
    ipcRenderer.invoke("paseo:get-pending-open-project") as Promise<string | null>,
  agentNavigation: {
    ready: () =>
      ipcRenderer.invoke("paseo:agent-navigation:ready") as Promise<{
        serverId: string;
        agentId: string;
      } | null>,
  },
  events: {
    on: (event: string, handler: EventHandler): Promise<() => void> => {
      const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
        handler(payload);
      };
      ipcRenderer.on(`paseo:event:${event}`, listener);
      return Promise.resolve(() => {
        ipcRenderer.removeListener(`paseo:event:${event}`, listener);
      });
    },
  },
  window: {
    openNew: (options?: { pendingOpenProjectPath?: string | null }) =>
      ipcRenderer.invoke("paseo:window:openNew", options),
    getCurrentWindow: () => ({
      minimize: () => ipcRenderer.invoke("paseo:window:minimize"),
      close: () => ipcRenderer.invoke("paseo:window:close"),
      toggleMaximize: () => ipcRenderer.invoke("paseo:window:toggleMaximize"),
      isMaximized: () => ipcRenderer.invoke("paseo:window:isMaximized"),
      setFullscreen: (fullscreen: boolean) =>
        ipcRenderer.invoke("paseo:window:setFullscreen", fullscreen),
      isFullscreen: () => ipcRenderer.invoke("paseo:window:isFullscreen"),
      updateChrome: (update: { backgroundColor?: string; trafficLightOffsetY?: number }) =>
        ipcRenderer.invoke("paseo:window:updateChrome", update),
      onResized: (handler: EventHandler): (() => void) => {
        const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
          handler(payload);
        };
        ipcRenderer.on("paseo:window:resized", listener);
        return () => {
          ipcRenderer.removeListener("paseo:window:resized", listener);
        };
      },
      setBadgeCount: (count?: number) => ipcRenderer.invoke("paseo:window:setBadgeCount", count),
    }),
  },
  dialog: {
    ask: (message: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:dialog:ask", message, options),
    askWithCheckbox: (message: string, options: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:dialog:askWithCheckbox", message, options),
    open: (options?: Record<string, unknown>) => ipcRenderer.invoke("paseo:dialog:open", options),
  },
  notification: {
    isSupported: () => ipcRenderer.invoke("paseo:notification:isSupported"),
    sendNotification: (payload: { title: string; body?: string; data?: Record<string, unknown> }) =>
      ipcRenderer.invoke("paseo:notification:send", payload),
  },
  opener: {
    openUrl: (url: string) => ipcRenderer.invoke("paseo:opener:openUrl", url),
    ...(process.platform === "win32"
      ? {
          runExtensions: readArgValue("--paseo-windows-run-extensions=")?.split(",") ?? [],
          runExecutable: (input: { workspacePath: string; filePath: string }) =>
            ipcRenderer.invoke("paseo:opener:runExecutable", input),
        }
      : {}),
  },
  editor: {
    listTargets: (input?: { workspacePath?: string }) =>
      ipcRenderer.invoke("paseo:editor:listTargets", input),
    openTarget: (input: {
      editorId: string;
      workspacePath: string;
      filePath?: string;
      line?: number;
      column?: number;
    }) => ipcRenderer.invoke("paseo:editor:openTarget", input),
    openDefaultApp: (input: { path: string }) =>
      ipcRenderer.invoke("paseo:editor:openDefaultApp", input),
  },
  webUtils: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
  },
  menu: {
    showContextMenu: (input?: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:menu:showContextMenu", input),
    setCapturingShortcut: (capturing: boolean) =>
      ipcRenderer.invoke("paseo:menu:set-capturing-shortcut", capturing),
  },
  browser: {
    setShortcutPolicy: (input: BrowserKeyboardPolicy) =>
      ipcRenderer.invoke("paseo:browser:set-shortcut-policy", input),
    getProfilePartition: (project: BrowserProject, hostRouted?: boolean) =>
      ipcRenderer.invoke("paseo:browser:profile-partition", project, hostRouted) as Promise<string>,
    registerAttachedBrowser: (input: AttachedBrowserRegistration) =>
      ipcRenderer.invoke("paseo:browser:register-attached", input),
    unregisterWorkspaceBrowser: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:unregister-workspace-browser", browserId),
    setWorkspaceActiveBrowser: (input: { workspaceId: string; browserId: string | null }) =>
      ipcRenderer.invoke("paseo:browser:set-workspace-active-browser", input),
    focus: (browserId: string) => ipcRenderer.invoke("paseo:browser:focus", browserId),
    openDevTools: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:open-devtools", browserId),
    clearProfile: (project: BrowserProject) =>
      ipcRenderer.invoke("paseo:browser:clear-profile", project),
    ensureHostProxy: (input: {
      serverId: string;
      target: BrowserProxyTarget;
      forceReconnect?: boolean;
    }) =>
      ipcRenderer.invoke(
        "paseo:browser-proxy:ensure-host",
        input,
      ) as Promise<BrowserProxyStatusSnapshot>,
    updateHostProxyTarget: (input: { serverId: string; target: BrowserProxyTarget }) =>
      ipcRenderer.invoke("paseo:browser-proxy:update-target", input),
    getHostProxyStatus: (serverId: string) =>
      ipcRenderer.invoke(
        "paseo:browser-proxy:get-status",
        serverId,
      ) as Promise<BrowserProxyStatusSnapshot | null>,
    releaseHostProxy: (serverId: string) =>
      ipcRenderer.invoke("paseo:browser-proxy:release-host", serverId),
    deliverProxyTicket: (input: { requestId: string; ticket?: string; error?: string }) =>
      ipcRenderer.invoke("paseo:browser-proxy:deliver-ticket", input),
    executeAutomationCommand: (request: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:browser:execute-automation-command", request),
    acknowledgeFocusGuard: (input: { token: string; composing: boolean }) =>
      ipcRenderer.send("paseo:browser:focus-guard-ready", input),
    captureElement: (
      browserId: string,
      rect: { x: number; y: number; width: number; height: number },
    ) => ipcRenderer.invoke("paseo:browser:capture-element", browserId, rect),
    copyElement: (payload: { text?: string; imageDataUrl?: string }) =>
      ipcRenderer.invoke("paseo:browser:copy-element", payload),
    credentials: {
      fillOffer: (input: { offerId: string; credentialId: string }) =>
        ipcRenderer.invoke("paseo:browser-credentials:fill-offer", input),
      respondToSave: (input: { requestId: string; save: boolean }) =>
        ipcRenderer.invoke("paseo:browser-credentials:respond-save", input),
      dismiss: (input: { offerId: string } | { requestId: string }) =>
        ipcRenderer.invoke("paseo:browser-credentials:dismiss", input),
      list: (project: BrowserProject) =>
        ipcRenderer.invoke("paseo:browser-credentials:list", project),
      remove: (project: BrowserProject, id: string) =>
        ipcRenderer.invoke("paseo:browser-credentials:remove", project, id),
      assignProject: (project: BrowserProject, id: string) =>
        ipcRenderer.invoke("paseo:browser-credentials:assign-project", project, id),
    },
  },
});

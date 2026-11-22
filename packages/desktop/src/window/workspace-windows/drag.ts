import { app, BrowserWindow, ipcMain, screen } from "electron";
import { z } from "zod";
import { WorkspaceDragCursor } from "./drag-cursor.js";
import type {
  WorkspaceWindowDrop,
  WorkspaceWindowDropTarget,
  WorkspaceWindowLocation,
} from "./contract.js";

const targetSchema = z
  .strictObject({
    paneId: z.string().min(1),
    position: z.enum(["center", "left", "right", "top", "bottom"]),
    tabIndex: z.number().int().nonnegative().optional(),
  })
  .nullable();

interface DragSession {
  source: BrowserWindow;
  workspaceKey: string;
  tabId: string;
  cursor: WorkspaceDragCursor;
  timer: ReturnType<typeof setInterval>;
  target: BrowserWindow | null;
  requestId: number;
  point: WorkspaceWindowLocation;
  lastHit: string;
  accepted: boolean;
  finish: ((drop: WorkspaceWindowDrop) => void) | null;
  removeListeners: () => void;
}

export function registerWorkspaceWindowDrag(input: {
  senderWindow: (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => BrowserWindow;
  windows: (source: BrowserWindow) => BrowserWindow[];
  windowId: (window: BrowserWindow) => string;
  workspaceKey: (source: BrowserWindow) => string | null;
}): { cancel: () => void } {
  let session: DragSession | null = null;
  let requestId = 0;

  function clearTarget(drag: DragSession): void {
    if (drag.target && !drag.target.isDestroyed())
      drag.target.webContents.send("paseo:workspace-windows:drag-hover", null);
    drag.target = null;
  }

  function cancel(): void {
    const drag = session;
    if (!drag) return;
    session = null;
    clearInterval(drag.timer);
    clearTarget(drag);
    drag.cursor.destroy();
    drag.removeListeners();
    drag.finish?.({ windowId: null, location: drag.point, cancelled: true });
  }

  function locate(drag: DragSession): void {
    const point = screen.getCursorScreenPoint();
    drag.point = point;
    // DndContext still owns drops inside the source viewport, even when another
    // companion overlaps it underneath. Match that boundary for hover feedback.
    const target = [drag.source, ...input.windows(drag.source)].find((win) => {
      if (win.isDestroyed() || !win.isVisible() || win.isMinimized()) return false;
      const bounds = win.getContentBounds();
      return (
        point.x >= bounds.x &&
        point.x < bounds.x + bounds.width &&
        point.y >= bounds.y &&
        point.y < bounds.y + bounds.height
      );
    });
    if (!target || target === drag.source) {
      clearTarget(drag);
      drag.lastHit = "";
      if (target) drag.cursor.hide();
      else drag.cursor.show(point, "new");
      drag.finish?.({ windowId: null, location: point, ...(target ? { cancelled: true } : {}) });
      return;
    }
    const bounds = target.getContentBounds();
    const zoom = target.webContents.getZoomFactor();
    const client = { x: (point.x - bounds.x) / zoom, y: (point.y - bounds.y) / zoom };
    const hit = `${target.id}:${client.x}:${client.y}`;
    if (hit === drag.lastHit && !drag.finish) return;
    drag.lastHit = hit;
    if (drag.target !== target) {
      clearTarget(drag);
      drag.accepted = false;
    }
    drag.target = target;
    drag.requestId = ++requestId;
    drag.cursor.show(point, drag.accepted ? "move" : "blocked");
    target.webContents.send("paseo:workspace-windows:drag-hover", {
      requestId: drag.requestId,
      workspaceKey: drag.workspaceKey,
      tabId: drag.tabId,
      point: client,
    });
  }

  ipcMain.on("paseo:workspace-windows:drag-begin", (event, rawKey: unknown, rawTabId: unknown) => {
    const source = input.senderWindow(event);
    const workspaceKey = z.string().min(1).parse(rawKey);
    const tabId = z.string().min(1).parse(rawTabId);
    if (input.workspaceKey(source) !== workspaceKey) return;
    cancel();
    const onNavigate = (
      _event: Electron.Event,
      _url: string,
      _inPlace: boolean,
      mainFrame: boolean,
    ) => {
      if (mainFrame) cancel();
    };
    source.once("closed", cancel);
    source.on("blur", cancel);
    source.webContents.on("render-process-gone", cancel);
    source.webContents.on("did-start-navigation", onNavigate);
    const drag: DragSession = {
      source,
      workspaceKey,
      tabId,
      cursor: new WorkspaceDragCursor(),
      timer: setInterval(() => {
        if (!drag.finish) locate(drag);
      }, 16),
      target: null,
      requestId: 0,
      point: screen.getCursorScreenPoint(),
      lastHit: "",
      accepted: false,
      finish: null,
      removeListeners: () => {
        source.removeListener("closed", cancel);
        source.removeListener("blur", cancel);
        source.webContents.removeListener("render-process-gone", cancel);
        source.webContents.removeListener("did-start-navigation", onNavigate);
      },
    };
    session = drag;
    locate(drag);
  });
  ipcMain.on("paseo:workspace-windows:drag-cancel", (event) => {
    if (session?.source === input.senderWindow(event)) cancel();
  });
  ipcMain.on("paseo:workspace-windows:drag-target", (event, rawId: unknown, rawTarget: unknown) => {
    const drag = session;
    if (!drag || drag.target !== input.senderWindow(event) || drag.requestId !== rawId) return;
    const parsed = targetSchema.safeParse(rawTarget);
    if (!parsed.success) return;
    const target: WorkspaceWindowDropTarget | null = parsed.data;
    drag.accepted = target !== null;
    drag.cursor.show(drag.point, target ? "move" : "blocked");
    drag.finish?.({
      windowId: input.windowId(drag.target),
      location: drag.point,
      ...(target ? { target } : { cancelled: true }),
    });
  });
  ipcMain.handle("paseo:workspace-windows:drop", async (event) => {
    const source = input.senderWindow(event);
    const drag = session;
    if (!drag || drag.source !== source)
      return { windowId: null, location: screen.getCursorScreenPoint(), cancelled: true };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      // Re-hit-test on release. An earlier hover reply can never choose the drop.
      return await new Promise<WorkspaceWindowDrop>((resolve, reject) => {
        drag.finish = resolve;
        timeout = setTimeout(
          () => reject(new Error("The destination window did not respond. Drag the tab again.")),
          2000,
        );
        locate(drag);
      });
    } finally {
      clearTimeout(timeout);
      drag.finish = null;
      if (session === drag) cancel();
    }
  });
  app.on("before-quit", cancel);
  return { cancel };
}

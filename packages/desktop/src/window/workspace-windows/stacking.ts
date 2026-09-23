import type { BrowserWindow } from "electron";

type WorkspaceWindow = Pick<BrowserWindow, "isMinimized" | "restore" | "showInactive" | "moveTop">;

/** Oldest first; raising in reverse leaves the first window on top on each display. */
export function raiseWorkspaceWindows(windows: WorkspaceWindow[]): void {
  for (let index = windows.length - 1; index >= 0; index -= 1) {
    const win = windows[index];
    if (win.isMinimized()) win.restore();
    win.showInactive();
    win.moveTop();
  }
}

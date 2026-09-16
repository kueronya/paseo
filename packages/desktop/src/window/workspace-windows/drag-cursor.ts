import { BrowserWindow, screen } from "electron";
import type { WorkspaceWindowLocation } from "./contract.js";

type CursorMode = "new" | "move" | "blocked";
// Leave transparent padding around the glyph to clear Windows' minimum height.
const CURSOR_WINDOW_SIZE = 48;

// A click-through companion to the OS pointer. A native file drag would publish a
// file to Explorer; workspace tabs must never become files on the desktop.
const cursorPage = `<!doctype html><meta charset="utf-8"><title>Paseo tab drag</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  :root { color-scheme: light dark; } body { margin: 0; }
  svg { width: 36px; height: 32px; color: CanvasText; }
  .badge { fill: Canvas; stroke: GrayText; } .glyph { fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .new, .move, .blocked { display: none; }
  [data-mode=new] .new, [data-mode=move] .move, [data-mode=blocked] .blocked { display: block; }
</style>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 32" aria-hidden="true">
  <rect class="badge" x="1" y="1" width="33" height="29" rx="4"/>
  <g class="glyph new"><rect x="7" y="7" width="17" height="15" rx="2"/><path d="M7 11h17M25 18v9m-4-4h8"/></g>
  <g class="glyph move"><rect x="6" y="7" width="22" height="18" rx="2"/><path d="M6 11h22M12 18h10m-4-4 4 4-4 4"/></g>
  <g class="glyph blocked"><circle cx="17" cy="16" r="9"/><path d="m11 10 12 12"/></g>
</svg>`;

export class WorkspaceDragCursor {
  private readonly window: BrowserWindow;
  private ready = false;
  private pending: { point: WorkspaceWindowLocation; mode: CursorMode } | null = null;
  private mode: CursorMode | null = null;

  constructor() {
    this.window = new BrowserWindow({
      title: "Paseo tab drag",
      width: CURSOR_WINDOW_SIZE,
      height: CURSOR_WINDOW_SIZE,
      frame: false,
      transparent: true,
      show: false,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      hasShadow: false,
      alwaysOnTop: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.window.setIgnoreMouseEvents(true);
    this.window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    this.window.webContents.on("will-navigate", (event) => event.preventDefault());
    void this.window
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(cursorPage)}`)
      .then(() => {
        this.ready = true;
        if (this.pending) this.show(this.pending.point, this.pending.mode);
        return undefined;
      })
      .catch(() => this.destroy());
  }

  show(point: WorkspaceWindowLocation, mode: CursorMode): void {
    this.pending = { point, mode };
    if (!this.ready || this.window.isDestroyed()) return;
    const area = screen.getDisplayNearestPoint(point).workArea;
    // Supply the size again when crossing monitors with different display scales.
    this.window.setBounds({
      x: Math.round(
        Math.max(area.x, Math.min(point.x + 16, area.x + area.width - CURSOR_WINDOW_SIZE)),
      ),
      y: Math.round(
        Math.max(area.y, Math.min(point.y + 20, area.y + area.height - CURSOR_WINDOW_SIZE)),
      ),
      width: CURSOR_WINDOW_SIZE,
      height: CURSOR_WINDOW_SIZE,
    });
    if (this.mode !== mode) {
      this.mode = mode;
      void this.window.webContents
        .executeJavaScript(`document.documentElement.dataset.mode = '${mode}'`)
        .catch(() => undefined);
    }
    if (!this.window.isVisible()) this.window.showInactive();
  }

  hide(): void {
    this.pending = null;
    if (!this.window.isDestroyed()) this.window.hide();
  }

  destroy(): void {
    this.pending = null;
    if (!this.window.isDestroyed()) this.window.destroy();
  }
}

import { app, BrowserWindow, ipcMain } from "electron";
import { z } from "zod";
import log from "electron-log/main";
import { getDesktopSettingsStore } from "../../settings/desktop-settings-electron.js";
import { SharedWindowStates } from "./shared-state.js";
import { registerWorkspaceWindowDrag } from "./drag.js";
import { raiseWorkspaceWindows } from "./stacking.js";
import type { WorkspaceWindowLocation, WorkspaceWindowSelection } from "./contract.js";

const selectionSchema = z.strictObject({
  serverId: z.string().min(1),
  workspaceId: z.string().min(1),
  route: z.string().startsWith("/h/"),
});
const windowIdSchema = z.string().regex(/^(main|[1-9]\d*)$/);
const locationSchema = z.strictObject({ x: z.number().finite(), y: z.number().finite() });
const stateNameSchema = z.enum([
  "workspace-layout-v1",
  "workspace-drafts-v1",
  "workspace-browsers-v1",
  "workspace-attachments-v1",
]);

interface Companion {
  owner: BrowserWindow;
  window: BrowserWindow;
  windowId: string;
}

interface CreateCompanionInput {
  windowId: string;
  selection: WorkspaceWindowSelection;
  location?: WorkspaceWindowLocation;
}

export function registerWorkspaceWindows(input: {
  create: (input: CreateCompanionInput) => Promise<BrowserWindow>;
  isAppWindow: (win: BrowserWindow) => boolean;
  place: (win: BrowserWindow, location: WorkspaceWindowLocation) => void;
}): void {
  const companions = new Map<number, Companion>();
  const selections = new Map<number, WorkspaceWindowSelection>();
  const pending = new Map<string, Promise<BrowserWindow>>();
  const observedOwners = new Set<number>();
  let quitting = false;
  // The hydrated Zustand stores seed this session. Their existing persistence
  // remains responsible for durable data and for stripping temporary tabs.
  const states = new SharedWindowStates((name, state) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && input.isAppWindow(win))
        win.webContents.send("paseo:workspace-windows:state", name, state);
    }
  });

  function senderWindow(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): BrowserWindow {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || event.senderFrame !== event.sender.mainFrame || !input.isAppWindow(win))
      throw new Error("Workspace windows require an app window");
    return win;
  }

  function ownerFor(win: BrowserWindow): BrowserWindow {
    return companions.get(win.webContents.id)?.owner ?? win;
  }

  const drag = registerWorkspaceWindowDrag({
    senderWindow,
    windows: (source) =>
      BrowserWindow.getAllWindows().filter(
        (win) => input.isAppWindow(win) && ownerFor(win) === ownerFor(source),
      ),
    windowId: (win) => companions.get(win.webContents.id)?.windowId ?? "main",
    workspaceKey: (source) => {
      const selection = selections.get(ownerFor(source).webContents.id);
      return selection ? `${selection.serverId}:${selection.workspaceId}` : null;
    },
  });

  async function open(owner: BrowserWindow, options: CreateCompanionInput): Promise<BrowserWindow> {
    if (options.windowId === "main") return owner;
    const existing = [...companions.values()].find(
      (entry) => entry.owner === owner && entry.windowId === options.windowId,
    );
    if (existing) {
      if (options.location) input.place(existing.window, options.location);
      return existing.window;
    }
    const ownerId = owner.webContents.id;
    const key = `${ownerId}:${options.windowId}`;
    if (!observedOwners.has(ownerId)) {
      observedOwners.add(ownerId);
      owner.on("focus", async () => {
        try {
          const settings = await getDesktopSettingsStore().get();
          if (!settings.workspaceWindows.raiseOnFocus || owner.isDestroyed() || !owner.isFocused())
            return;
          const visibleCompanions = [...companions.values()]
            .filter(
              (entry) =>
                entry.owner === owner && entry.window.isVisible() && !entry.window.isMinimized(),
            )
            .sort((a, b) => Number(a.windowId) - Number(b.windowId))
            .map((entry) => entry.window);
          if (visibleCompanions.length > 0) raiseWorkspaceWindows([owner, ...visibleCompanions]);
        } catch (error) {
          log.error("Failed to load companion window focus preference", error);
        }
      });
      owner.once("closed", () => {
        for (const entry of companions.values())
          if (entry.owner === owner && !entry.window.isDestroyed()) entry.window.destroy();
        selections.delete(ownerId);
        observedOwners.delete(ownerId);
      });
    }
    const creating = pending.get(key);
    if (creating) return creating;
    const creation = input
      .create(options)
      .then((win) => {
        if (owner.isDestroyed()) {
          win.destroy();
          throw new Error("The main window was closed");
        }
        const contentsId = win.webContents.id;
        companions.set(contentsId, { owner, window: win, windowId: options.windowId });
        win.on("close", (event) => {
          if (quitting) return;
          event.preventDefault();
          win.hide();
        });
        win.on("closed", () => companions.delete(contentsId));
        return win;
      })
      .finally(() => pending.delete(key));
    pending.set(key, creation);
    return creation;
  }

  ipcMain.on("paseo:workspace-windows:read", (event, name: unknown, seed: unknown) => {
    try {
      senderWindow(event);
      event.returnValue = {
        state: states.read(stateNameSchema.parse(name), z.string().parse(seed)),
      };
    } catch (error) {
      event.returnValue = { error: String(error) };
    }
  });
  ipcMain.on(
    "paseo:workspace-windows:commit",
    (event, name: unknown, revision: unknown, value: unknown) => {
      try {
        senderWindow(event);
        event.returnValue = {
          state: states.commit(
            stateNameSchema.parse(name),
            z.number().int().nonnegative().parse(revision),
            z.string().parse(value),
          ),
        };
      } catch (error) {
        event.returnValue = { error: String(error) };
      }
    },
  );
  ipcMain.handle(
    "paseo:workspace-windows:select",
    async (event, rawSelection: unknown, rawWindowIds: unknown, rawOptions: unknown) => {
      const sender = senderWindow(event);
      if (companions.has(sender.webContents.id)) return;
      const selection = selectionSchema.parse(rawSelection);
      const windowIds = z.array(windowIdSchema).parse(rawWindowIds);
      const { activate } = z
        .object({ activate: z.boolean() })
        .default({ activate: true })
        .parse(rawOptions);
      const previous = selections.get(sender.webContents.id);
      if (
        previous?.serverId !== selection.serverId ||
        previous?.workspaceId !== selection.workspaceId
      )
        drag.cancel();
      selections.set(sender.webContents.id, selection);
      for (const entry of companions.values()) {
        if (entry.owner === sender && !windowIds.includes(entry.windowId)) entry.window.hide();
      }
      const selectedWindows = [sender];
      const companionsByAge = windowIds
        .filter((id) => id !== "main")
        .sort((a, b) => Number(a) - Number(b));
      for (const windowId of companionsByAge) {
        const win = await open(sender, { windowId, selection });
        if (selections.get(sender.webContents.id) !== selection) return;
        win.webContents.send("paseo:workspace-windows:workspace", selection);
        selectedWindows.push(win);
        if (!activate && !win.isVisible()) win.showInactive();
      }
      if (activate) raiseWorkspaceWindows(selectedWindows);
    },
  );
  ipcMain.handle(
    "paseo:workspace-windows:open",
    async (
      event,
      rawId: unknown,
      rawSelection: unknown,
      rawLocation: unknown,
      rawShow: unknown,
    ) => {
      const windowId = windowIdSchema.parse(rawId);
      const selection = selectionSchema.parse(rawSelection);
      const location = locationSchema.optional().parse(rawLocation);
      const show = z.boolean().default(true).parse(rawShow);
      const owner = ownerFor(senderWindow(event));
      const selected = selections.get(owner.webContents.id);
      if (
        selected &&
        (selected.serverId !== selection.serverId || selected.workspaceId !== selection.workspaceId)
      )
        throw new Error("The active workspace changed during the move");
      const win = await open(owner, { windowId, selection, location });
      const latest = selections.get(owner.webContents.id);
      if (
        latest &&
        (latest.serverId !== selection.serverId || latest.workspaceId !== selection.workspaceId)
      )
        throw new Error("The active workspace changed during the move");
      win.webContents.send("paseo:workspace-windows:workspace", selection);
      if (show) raiseWorkspaceWindows([win]);
    },
  );
  ipcMain.handle("paseo:workspace-windows:focus", (event, rawId: unknown) => {
    const windowId = windowIdSchema.parse(rawId);
    const owner = ownerFor(senderWindow(event));
    const target =
      windowId === "main"
        ? owner
        : [...companions.values()].find(
            (entry) => entry.owner === owner && entry.windowId === windowId,
          )?.window;
    if (target) {
      raiseWorkspaceWindows([target]);
      target.focus();
    }
  });
  ipcMain.handle(
    "paseo:workspace-windows:reveal",
    async (event, rawId: unknown, rawSelection: unknown) => {
      const windowId = windowIdSchema.parse(rawId);
      const selection = selectionSchema.parse(rawSelection);
      const owner = ownerFor(senderWindow(event));
      const ownerId = owner.webContents.id;
      selections.set(ownerId, selection);
      owner.webContents.send("paseo:workspace-windows:workspace", selection);
      const win = await open(owner, { windowId, selection });
      const latest = selections.get(ownerId);
      if (
        !latest ||
        latest.serverId !== selection.serverId ||
        latest.workspaceId !== selection.workspaceId
      )
        return;
      win.webContents.send("paseo:workspace-windows:workspace", selection);
      raiseWorkspaceWindows([win]);
      win.focus();
    },
  );
  app.on("before-quit", () => {
    quitting = true;
  });
}

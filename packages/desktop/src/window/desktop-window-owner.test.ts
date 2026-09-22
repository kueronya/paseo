import { describe, expect, it } from "vitest";
import { createDesktopWindowOwner, type OwnedDesktopWindow } from "./desktop-window-owner.js";
import { SharedWindowStates } from "./workspace-windows/shared-state.js";
import { raiseWorkspaceWindows } from "./workspace-windows/stacking.js";

interface Target {
  id: string;
}

function harness() {
  const windows: OwnedDesktopWindow<Target>[] = [];
  const launches: Array<{ initialRoute: string | null; restoreWindowState: boolean }> = [];
  const sent: Target[] = [];
  let nextId = 1;
  let focused: OwnedDesktopWindow<Target> | null = null;
  let closeWindow = (_id: number) => {};
  const owner = createDesktopWindowOwner<Target>({
    async create(input) {
      launches.push({
        initialRoute: input.initialRoute,
        restoreWindowState: input.restoreWindowState,
      });
      const id = nextId++;
      closeWindow = input.onClosed;
      const window: OwnedDesktopWindow<Target> = {
        webContentsId: id,
        isDestroyed: () => false,
        isVisible: () => true,
        isMinimized: () => false,
        restore: () => {},
        show: () => {},
        focus: () => {},
        sendAgent: (target) => sent.push(target),
      };
      windows.push(window);
      input.onCreated(id);
      return window;
    },
    windows: () => windows,
    focusedWindow: () => focused,
    agentRoute: (target) => `/agent/${target.id}`,
    deliverAgent: (_id, target) => target,
  });
  return {
    owner,
    launches,
    sent,
    windows,
    setFocused: (window: OwnedDesktopWindow<Target>) => {
      focused = window;
    },
    close: (id: number) => closeWindow(id),
  };
}

describe("desktop window owner", () => {
  it("raises every workspace window with the first window on top without taking keyboard focus", () => {
    const calls: string[] = [];
    const windows = ["main", "1", "2"].map((id) => ({
      isMinimized: () => id === "1",
      restore: () => calls.push(`restore:${id}`),
      showInactive: () => calls.push(`show:${id}`),
      moveTop: () => calls.push(`top:${id}`),
    }));
    raiseWorkspaceWindows(windows);
    expect(calls).toEqual([
      "show:2",
      "top:2",
      "restore:1",
      "show:1",
      "top:1",
      "show:main",
      "top:main",
    ]);
  });
  it("rejects stale layout edits and lets the losing window replay without dropping tabs", () => {
    const published: string[] = [];
    const states = new SharedWindowStates((_name, state) => published.push(state.value));
    const first = states.read("layout", "[]");
    expect(states.read("layout", '["stale disk tab"]')).toEqual(first);
    expect(states.commit("layout", first.revision, '["chat"]')).toEqual({
      revision: 1,
      value: '["chat"]',
    });
    expect(states.commit("layout", first.revision, '["terminal"]')).toEqual({
      revision: 1,
      value: '["chat"]',
    });
    expect(states.commit("layout", 1, '["chat","terminal"]')).toEqual({
      revision: 2,
      value: '["chat","terminal"]',
    });
    expect(published).toEqual(['["chat"]', '["chat","terminal"]']);
  });
  it("restores only primary launches and routes pending projects per window", async () => {
    const h = harness();
    await h.owner.openPrimary({ pendingProjectPath: " /project/a " });
    await h.owner.openAdditional({ pendingProjectPath: "/project/b" });
    expect(h.launches).toEqual([
      { initialRoute: null, restoreWindowState: true },
      { initialRoute: null, restoreWindowState: false },
    ]);
    expect(h.owner.takePendingProject(1)).toBe("/project/a");
    expect(h.owner.takePendingProject(2)).toBe("/project/b");
  });

  it("focuses an existing window and delivers agent routing through its inbox", async () => {
    const h = harness();
    await h.owner.openPrimary();
    h.setFocused(h.windows[0]);
    await h.owner.openOrFocusAgent({ id: "agent-7" });
    expect(h.launches).toHaveLength(1);
    expect(h.sent).toEqual([{ id: "agent-7" }]);
  });

  it("removes pending routing state when a window closes", async () => {
    const h = harness();
    await h.owner.openAdditional({ pendingProjectPath: "/project/a" });
    h.close(1);
    expect(h.owner.takePendingProject(1)).toBeNull();
  });
});

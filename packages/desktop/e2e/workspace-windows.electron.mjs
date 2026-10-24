import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { expect } from "playwright/test";
import { nativePointer, nativeWindowOrder } from "./native-pointer.mjs";
import { hideDeveloperToasts } from "../../app/e2e/support/developer-ui.mjs";

async function sharedLayout(page) {
  return page.evaluate(() =>
    JSON.parse(window.paseoDesktop.workspaceWindows.readState("workspace-layout-v1", "{}").value),
  );
}

async function moveTab(page, tabId, destination) {
  await page.getByTestId(`workspace-tab-${tabId}`).last().click({ button: "right" });
  await page.getByTestId("workspace-window-move-menu").click();
  await page.getByTestId(`workspace-window-move-${destination}`).click();
}

async function companion(browser, windowId) {
  let result;
  await expect
    .poll(
      async () => {
        for (const page of browser.contexts().flatMap((context) => context.pages())) {
          const id = await page
            .evaluate(() => window.paseoDesktop?.workspaceWindows?.windowId)
            .catch(() => null);
          if (id === windowId) {
            result = page;
            return true;
          }
        }
        return false;
      },
      { timeout: 90000 },
    )
    .toBe(true);
  await hideDeveloperToasts(result);
  return result;
}

async function evaluateMain(inspectorPort, expression) {
  const [target] = await (await fetch(`http://127.0.0.1:${inspectorPort}/json/list`)).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      socket.addEventListener("error", reject, { once: true });
      socket.addEventListener("message", ({ data }) => {
        const response = JSON.parse(data);
        if (response.id !== 1) return;
        if (response.error || response.result?.exceptionDetails) reject(new Error(data));
        else resolve(response.result.result.value);
      });
      socket.addEventListener(
        "open",
        () =>
          socket.send(
            JSON.stringify({
              id: 1,
              method: "Runtime.evaluate",
              params: {
                expression,
                awaitPromise: true,
                returnByValue: true,
              },
            }),
          ),
        { once: true },
      );
    });
  } finally {
    socket.close();
  }
}

async function nativeWindows(inspectorPort) {
  return evaluateMain(
    inspectorPort,
    `(() => { const { BrowserWindow, screen } = process.mainModule.require('electron'); return Promise.all(BrowserWindow.getAllWindows().map(async win => ({ id: await win.webContents.executeJavaScript('window.paseoDesktop?.workspaceWindows?.windowId'), nativeHandle: process.platform === 'win32' ? win.getNativeWindowHandle().readBigUInt64LE().toString() : null, title: win.getTitle(), visible: win.isVisible(), focused: win.isFocused(), bounds: win.getBounds(), contentBounds: win.getContentBounds(), workAreas: screen.getAllDisplays().map(display => display.workArea) }))); })()`,
  );
}

async function moveNativePointer(inspectorPort, point, button, expectedWindowHandle) {
  const native = await evaluateMain(
    inspectorPort,
    `(() => { const { screen } = process.mainModule.require('electron'); const point = ${JSON.stringify(point)} ?? screen.getCursorScreenPoint(); return { point: process.platform === 'win32' ? screen.dipToScreenPoint(point) : point, display: process.env.DISPLAY }; })()`,
  );
  nativePointer(native.point, button, native.display, expectedWindowHandle);
}

async function runRefocusRegression({ page, inspectorPort, enabled }) {
  const windows = await nativeWindows(inspectorPort);
  const first = windows.find((win) => win.id === "1");
  // An unrelated native window covers the companions without changing workspaces.
  const cover = await evaluateMain(
    inspectorPort,
    `(async () => {
      const { BrowserWindow } = process.mainModule.require('electron');
      const win = new BrowserWindow({ ...${JSON.stringify(first.bounds)}, show: false });
      await win.loadURL("data:text/html,Companion refocus regression");
      win.show();
      win.focus();
      return { id: win.id, nativeHandle: process.platform === 'win32' ? win.getNativeWindowHandle().readBigUInt64LE().toString() : null };
    })()`,
  );
  try {
    await expect
      .poll(() =>
        evaluateMain(
          inspectorPort,
          `process.mainModule.require('electron').BrowserWindow.fromId(${cover.id}).isFocused()`,
        ),
      )
      .toBe(true);
    const windowIds = new Map(windows.map((win) => [win.nativeHandle, win.id]));
    windowIds.set(cover.nativeHandle, "cover");
    const order = () =>
      nativeWindowOrder()
        .filter((handle) => windowIds.has(handle))
        .map((handle) => windowIds.get(handle));
    if (process.platform === "win32") {
      await expect.poll(() => order()[0]).toBe("cover");
    }
    await page.evaluate(() => window.paseoDesktop.workspaceWindows.focus("main"));
    await expect
      .poll(async () => (await nativeWindows(inspectorPort)).find((win) => win.focused)?.id)
      .toBe("main");
    if (process.platform === "win32") {
      if (enabled) {
        await expect.poll(order, { timeout: 15000 }).toEqual(["main", "1", "2", "cover"]);
      } else {
        await expect.poll(() => order().slice(0, 2)).toEqual(["main", "cover"]);
      }
    }
  } finally {
    await evaluateMain(
      inspectorPort,
      `process.mainModule.require('electron').BrowserWindow.fromId(${cover.id}).destroy()`,
    );
  }
}

async function runRefocusSettingsRegression({ page, inspectorPort, artifactDir }) {
  const readPreference = () =>
    page.evaluate(
      async () =>
        (await window.paseoDesktop.invoke("get_desktop_settings")).workspaceWindows.raiseOnFocus,
    );
  const openSettings = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page
      .locator('[data-testid="settings-sidebar"]:visible')
      .getByRole("button", { name: "General", exact: true })
      .click();
  };
  const closeSettings = async () => {
    await page.locator('[data-testid="settings-back-to-workspace"]:visible').click();
    await page.waitForFunction(() => !location.pathname.startsWith("/settings"));
  };
  const toggle = page.getByTestId("settings-workspace-windows-raise-on-focus").getByRole("switch");
  assert.equal(await readPreference(), false, "Companion refocusing defaults off");
  await runRefocusRegression({ page, inspectorPort, enabled: false });
  await openSettings();
  await expect(toggle).not.toBeChecked();
  await toggle.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(artifactDir, "companion-refocus-setting-off.png") });
  await toggle.click();
  await expect.poll(readPreference).toBe(true);
  await expect(toggle).toBeEnabled();
  await closeSettings();
  await page.reload();
  await openSettings();
  await expect(toggle).toBeChecked({ timeout: 90000 });
  await closeSettings();
  await runRefocusRegression({ page, inspectorPort, enabled: true });
  await openSettings();
  await toggle.click();
  await expect.poll(readPreference).toBe(false);
  await expect(toggle).toBeEnabled();
  await closeSettings();
  await runRefocusRegression({ page, inspectorPort, enabled: false });
  // Leave refocusing enabled for the hidden-companion checks later in the journey.
  await openSettings();
  await toggle.click();
  await expect.poll(readPreference).toBe(true);
  await expect(toggle).toBeEnabled();
  await closeSettings();
}

async function beginNativeTabDrag(source, tabName, inspectorPort) {
  // CDP can focus a covered renderer without giving it the physical mouse.
  // Keep both ends of the native drag above unrelated desktop applications.
  await evaluateMain(
    inspectorPort,
    `process.mainModule.require('electron').BrowserWindow.getAllWindows().forEach(win => win.setAlwaysOnTop(true))`,
  );
  const id = await source.evaluate(async () => {
    const bridge = window.paseoDesktop.workspaceWindows;
    await bridge.focus(bridge.windowId);
    return bridge.windowId;
  });
  const tab = await source.getByTestId(`workspace-tab-${tabName}`).last().boundingBox();
  assert(tab);
  const native = (await nativeWindows(inspectorPort)).find((win) => win.id === id);
  const point = {
    x: native.contentBounds.x + tab.x + tab.width / 2,
    y: native.contentBounds.y + tab.y + tab.height / 2,
  };
  await moveNativePointer(inspectorPort, point, "down", native.nativeHandle);
  await moveNativePointer(inspectorPort, { x: point.x + 20, y: point.y });
}

async function runDragFeedback({ page, first, second, browser, inspectorPort, artifactDir }) {
  const saved = await evaluateMain(
    inspectorPort,
    `(async () => {
    const { BrowserWindow, screen } = process.mainModule.require('electron');
    const area = screen.getPrimaryDisplay().workArea;
    const result = [];
    for (const win of BrowserWindow.getAllWindows()) {
      const id = await win.webContents.executeJavaScript('window.paseoDesktop?.workspaceWindows?.windowId');
      result.push({ id: win.id, bounds: win.getBounds() });
      if (id === 'main') win.hide();
      else win.setBounds({ x: area.x + (id === '1' ? 16 : 900), y: area.y + 20, width: 850, height: Math.max(400, area.height - 140) });
    }
    return { windows: result, desktop: { x: area.x + 32, y: area.y + area.height - 20 } };
  })()`,
  );
  const cursorPage = () =>
    browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((entry) => entry.url().startsWith("data:text/html"));
  const cursorMode = async () =>
    (await cursorPage()?.evaluate(() => document.documentElement.dataset.mode)) ?? null;
  const begin = async (source, tabName) => {
    await beginNativeTabDrag(source, tabName, inspectorPort);
  };
  const moveTo = async (_source, screenPoint) => moveNativePointer(inspectorPort, screenPoint);
  const targetPoint = async (selector) => {
    const bounds = await second.locator(selector).filter({ visible: true }).last().boundingBox();
    assert(bounds);
    const native = (await nativeWindows(inspectorPort)).find((win) => win.id === "2");
    return {
      x: native.contentBounds.x + bounds.x + 8,
      y: native.contentBounds.y + bounds.y + bounds.height / 2,
    };
  };
  await begin(first, "file_one.txt");
  const insertionPoint = await targetPoint('[data-testid="workspace-tab-file_two.txt"]');
  await moveTo(first, insertionPoint);
  await expect(second.getByTestId("workspace-tab-insertion-placeholder")).toBeVisible();
  await expect.poll(cursorMode).toBe("move");
  await second.screenshot({ path: path.join(artifactDir, "window-tab-insertion.png") });
  await moveTo(first, saved.desktop);
  await expect(second.getByTestId("workspace-tab-insertion-placeholder")).toHaveCount(0);
  await expect.poll(cursorMode).toBe("new");
  await cursorPage().screenshot({
    path: path.join(artifactDir, "desktop-tab-cursor.png"),
    omitBackground: true,
    clip: { x: 0, y: 0, width: 36, height: 32 },
  });
  const cursorWindow = (await nativeWindows(inspectorPort)).find(
    (win) => win.title === "Paseo tab drag",
  );
  assert.equal(cursorWindow?.focused, false);
  assert.equal(cursorWindow?.visible, true);
  assert.equal(cursorWindow?.bounds.width, 48);
  assert.equal(cursorWindow?.bounds.height, 48);
  await moveTo(first, insertionPoint);
  await expect(second.getByTestId("workspace-tab-insertion-placeholder")).toBeVisible();
  await moveNativePointer(inspectorPort, null, "up");
  await expect(second.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible();
  const one = await second.getByTestId("workspace-tab-file_one.txt").last().boundingBox();
  const two = await second.getByTestId("workspace-tab-file_two.txt").last().boundingBox();
  assert(one.x < two.x, "Drop inserts before the hovered tab");
  await expect.poll(cursorMode).toBe(null);
  await begin(second, "file_one.txt");
  await moveTo(second, saved.desktop);
  await expect.poll(cursorMode).toBe("new");
  await second.keyboard.press("Escape");
  await moveNativePointer(inspectorPort, null, "up");
  await expect.poll(cursorMode).toBe(null);
  await expect(second.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible();
  // The source container became empty; New window reuses its available slot.
  await moveTab(second, "file_one.txt", "new");
  await expect(first.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible();
  await begin(first, "file_one.txt");
  await moveTo(first, await targetPoint('[data-workspace-drop-zone="content"]'));
  await expect(second.getByTestId("workspace-pane-drop-left")).toBeVisible();
  await second.screenshot({ path: path.join(artifactDir, "window-pane-insertion.png") });
  await moveNativePointer(inspectorPort, null, "up");
  await expect(second.getByTestId("workspace-tabs-row").filter({ visible: true })).toHaveCount(2);
  await moveTab(second, "file_one.txt", "new");
  await expect(first.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible();
  await evaluateMain(
    inspectorPort,
    `(() => { const { BrowserWindow } = process.mainModule.require('electron'); for (const saved of ${JSON.stringify(saved.windows)}) BrowserWindow.fromId(saved.id)?.setBounds(saved.bounds); })()`,
  );
  await page.evaluate(() => window.paseoDesktop.workspaceWindows.focus("main"));
}

export async function runWorkspaceWindowsRegression(input) {
  const stacking = await evaluateMain(
    input.inspectorPort,
    `process.mainModule.require('electron').BrowserWindow.getAllWindows().map(win => ({ id: win.id, alwaysOnTop: win.isAlwaysOnTop() }))`,
  );
  try {
    return await runWorkspaceWindowsJourney(input);
  } finally {
    await moveNativePointer(input.inspectorPort, null, "up").catch(() => undefined);
    await evaluateMain(
      input.inspectorPort,
      `(() => { const saved = ${JSON.stringify(stacking)}; for (const win of process.mainModule.require('electron').BrowserWindow.getAllWindows()) win.setAlwaysOnTop(saved.find(entry => entry.id === win.id)?.alwaysOnTop ?? false); })()`,
    ).catch(() => undefined);
  }
}

async function runWorkspaceWindowsJourney({
  page,
  browser,
  serverId,
  workspaceIds,
  workspaceRoot,
  artifactDir,
  inspectorPort,
}) {
  const visible = async (id) =>
    (await nativeWindows(inspectorPort)).find((entry) => entry.id === id)?.visible;
  const errors = [];
  browser
    .contexts()[0]
    .on("page", (opened) => opened.on("pageerror", (error) => errors.push(error.message)));
  page.on("pageerror", (error) => errors.push(error.message));
  for (const name of ["one.txt", "two.txt"])
    fs.writeFileSync(path.join(workspaceRoot, "workspace-1", name), `Content of ${name}\n`);
  const firstWorkspace = page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceIds[0]}`);
  // A cold Metro/React Compiler build on Windows can outlast the interaction timeout.
  await firstWorkspace.waitFor({ state: "visible", timeout: 300000 });
  await firstWorkspace.click();
  await expect(page.getByTestId("workspace-split-pane-menu").first()).toBeVisible({
    timeout: 90000,
  });
  const workspaceKey = `${serverId}:${workspaceIds[0]}`;
  await page.evaluate(
    ({ workspaceKey: key }) => {
      const bridge = window.paseoDesktop.workspaceWindows;
      const snapshot = bridge.readState("workspace-layout-v1", "{}");
      const state = JSON.parse(snapshot.value);
      const tabs = ["one.txt", "two.txt"].map((name, index) => ({
        tabId: `window-file-${index + 1}`,
        target: { kind: "file", path: name },
        createdAt: Date.now(),
      }));
      state.layoutByWorkspace[key] = {
        root: {
          kind: "pane",
          pane: {
            id: "main",
            tabs,
            tabIds: tabs.map((tab) => tab.tabId),
            focusedTabId: tabs[0].tabId,
          },
        },
        focusedPaneId: "main",
      };
      bridge.commitState("workspace-layout-v1", snapshot.revision, JSON.stringify(state));
    },
    { workspaceKey },
  );
  await expect(page.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible();
  const workspaceSelection = { serverId, workspaceId: workspaceIds[0] };
  // A workspace change while an open is in flight is rejected by the real IPC boundary.
  await page.evaluate(
    (selection) =>
      window.paseoDesktop.workspaceWindows.selectWorkspace(
        { ...selection, workspaceId: "unavailable-during-open", route: location.pathname },
        [],
      ),
    workspaceSelection,
  );
  await page.getByTestId("workspace-new-window-button").click();
  await expect(page.getByTestId("workspace-window-error")).toBeVisible();
  await expect(page.getByTestId("workspace-new-window-button")).toBeEnabled();
  await page.evaluate(
    (selection) =>
      window.paseoDesktop.workspaceWindows.selectWorkspace(
        { ...selection, route: location.pathname },
        [],
      ),
    workspaceSelection,
  );
  await page
    .getByTestId("workspace-window-error")
    .getByRole("button", { name: "Retry", exact: true })
    .click();
  const first = await companion(browser, "1");
  await expect(first.getByTestId("workspace-new-window-button")).toBeVisible({ timeout: 90000 });
  await expect(page.getByTestId("workspace-window-error")).toHaveCount(0);
  await expect(page.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible();
  const emptyLayout = await sharedLayout(page);
  const emptyWindow = emptyLayout.layoutByWorkspace[workspaceKey].root.group.children.find(
    (node) => node.kind === "pane" && node.pane.windowId === "1",
  );
  assert.deepEqual(
    emptyWindow.pane.tabs.map((tab) => tab.target),
    [{ kind: "new_tab" }],
  );
  await first.screenshot({ path: path.join(artifactDir, "new-workspace-window.png") });
  await moveTab(page, "file_one.txt", "1");
  await expect(first.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible({
    timeout: 90000,
  });
  await expect(page.getByTestId("workspace-tab-file_one.txt")).toHaveCount(0);
  await moveTab(page, "file_two.txt", "new");
  const second = await companion(browser, "2");
  await expect(second.getByTestId("workspace-tab-file_two.txt").last()).toBeVisible({
    timeout: 90000,
  });
  assert.equal(
    browser
      .contexts()[0]
      .pages()
      .filter((entry) => !entry.isClosed()).length,
    3,
  );
  await first.screenshot({ path: path.join(artifactDir, "workspace-window-one.png") });
  await second.screenshot({ path: path.join(artifactDir, "workspace-window-two.png") });
  const explorerRail = (target) =>
    target.getByTestId("workspace-explorer-sidebar").getByTestId("workspace-tabs-row");
  const explorerToggle = (target) => target.getByTestId("workspace-explorer-toggle").last();
  await explorerToggle(first).click();
  await expect(explorerRail(first)).toBeVisible();
  await expect(explorerRail(page)).toBeHidden();
  await expect(explorerRail(second)).toBeHidden();
  const firstFiles = explorerRail(first).getByTestId("workspace-tab-files");
  const firstFilesHeader = first
    .getByTestId("workspace-explorer-sidebar")
    .getByTestId("files-pane-header");
  await firstFiles.click();
  await expect(firstFilesHeader).toBeVisible();
  await explorerToggle(second).click();
  await expect(explorerRail(second)).toBeVisible();
  await explorerRail(second).getByTestId("workspace-tab-changes_tree").click();
  await first.keyboard.press(process.platform === "darwin" ? "Meta+e" : "Control+e");
  await expect(explorerRail(first)).toBeHidden();
  await expect(explorerRail(second)).toBeVisible();
  await expect(explorerRail(page)).toBeHidden();
  await explorerToggle(first).click();
  await expect(firstFilesHeader).toBeVisible();
  await first.reload();
  await expect(firstFilesHeader).toBeVisible({ timeout: 90000 });
  await expect(explorerRail(second)).toBeVisible();
  await expect(explorerRail(page)).toBeHidden();
  await first.screenshot({ path: path.join(artifactDir, "companion-explorer.png") });
  await explorerToggle(first).click();
  await explorerToggle(second).click();
  await runDragFeedback({ page, first, second, browser, inspectorPort, artifactDir });
  // Finish native drags before reloading the main renderer for settings persistence.
  // The covering window must share the normal window level with the companions.
  await evaluateMain(
    inspectorPort,
    "process.mainModule.require('electron').BrowserWindow.getAllWindows().forEach(win => win.setAlwaysOnTop(false))",
  );
  await runRefocusSettingsRegression({ page, inspectorPort, artifactDir });
  await page.evaluate(() => window.paseoDesktop.workspaceWindows.focus("main"));
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceIds[1]}`).click();
  await expect.poll(() => visible("1")).toBe(false);
  await expect.poll(() => visible("2")).toBe(false);
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceIds[0]}`).click();
  await expect.poll(() => visible("1")).toBe(true);
  await expect.poll(() => visible("2")).toBe(true);
  if (process.platform === "win32") {
    const windows = await nativeWindows(inspectorPort);
    const windowIds = new Map(windows.map((win) => [win.nativeHandle, win.id]));
    await expect
      .poll(
        () =>
          nativeWindowOrder()
            .filter((handle) => windowIds.has(handle))
            .map((handle) => windowIds.get(handle)),
        { timeout: 15000 },
      )
      .toEqual(["main", "1", "2"]);
  }
  await expect
    .poll(async () => (await nativeWindows(inspectorPort)).find((entry) => entry.focused)?.id)
    .toBe("main");
  await first.evaluate(() => window.paseoDesktop.window.getCurrentWindow().close());
  await expect.poll(() => visible("1")).toBe(false);
  await page.evaluate(() => window.paseoDesktop.workspaceWindows.focus("2"));
  await page.evaluate(() => window.paseoDesktop.workspaceWindows.focus("main"));
  assert.equal(
    await visible("1"),
    false,
    "Refocusing the main window leaves closed companions hidden",
  );
  await page.evaluate(
    (selection) =>
      window.paseoDesktop.workspaceWindows.open("1", { ...selection, route: location.pathname }),
    { serverId, workspaceId: workspaceIds[0] },
  );
  await expect.poll(() => visible("1")).toBe(true);
  await moveTab(first, "file_one.txt", "2");
  await expect(second.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible();
  await second.getByTestId("workspace-split-pane-menu").first().click();
  await second.getByTestId("workspace-window-move-menu").click();
  await second.getByTestId("workspace-window-move-main").click();
  await expect(page.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible();
  await expect(page.getByTestId("workspace-tab-file_two.txt").last()).toBeVisible();
  await expect.poll(() => visible("2")).toBe(false);
  const desktopPoint = await evaluateMain(
    inspectorPort,
    `(async () => {
    const { BrowserWindow, screen } = process.mainModule.require('electron');
    const area = screen.getPrimaryDisplay().workArea;
    for (const win of BrowserWindow.getAllWindows()) {
      if (await win.webContents.executeJavaScript('window.paseoDesktop?.workspaceWindows?.windowId') === 'main')
        win.setBounds({ x: area.x + 16, y: area.y + 20, width: 850, height: Math.max(400, area.height - 140) });
    }
    return { x: area.x + 32, y: area.y + area.height - 20 };
  })()`,
  );
  await beginNativeTabDrag(page, "file_one.txt", inspectorPort);
  await moveNativePointer(inspectorPort, desktopPoint);
  await moveNativePointer(inspectorPort, null, "up");
  await expect(first.getByTestId("workspace-tab-file_one.txt").last()).toBeVisible({
    timeout: 15000,
  });
  await expect.poll(() => visible("1")).toBe(true);
  const fromMain = await sharedLayout(page);
  const fromCompanion = await sharedLayout(second);
  assert.deepEqual(fromCompanion, fromMain, "All renderers see the same canonical layout");
  const nativeFirst = (await nativeWindows(inspectorPort)).find((entry) => entry.id === "1");
  const area = nativeFirst.workAreas.at(-1);
  await page.evaluate(
    ({ selection, point }) =>
      window.paseoDesktop.workspaceWindows.open(
        "1",
        { ...selection, route: location.pathname },
        point,
      ),
    {
      selection: { serverId, workspaceId: workspaceIds[0] },
      point: { x: area.x + area.width / 2, y: area.y + area.height / 2 },
    },
  );
  const placed = (await nativeWindows(inspectorPort)).find((entry) => entry.id === "1").bounds;
  assert(
    placed.x >= area.x - 2 &&
      placed.y >= area.y - 2 &&
      placed.x + placed.width <= area.x + area.width + 2 &&
      placed.y + placed.height <= area.y + area.height + 2,
    "A reused companion fits its destination display",
  );
  assert.deepEqual(errors, [], "No renderer exceptions while moving and switching workspaces");
  return {
    newWindowButton: true,
    newWindowFailureRetry: true,
    windows: 3,
    transferBetweenCompanions: true,
    restoredAfterClose: true,
    workspaceSwitch: true,
    refocusRaisesCompanions: true,
    refocusKeepsClosedCompanionsHidden: true,
    paneMove: true,
    dragOut: true,
    displayCount: nativeFirst.workAreas.length,
    displayPlacement: true,
    independentExplorers: true,
    insertionPreviews: true,
    desktopDragCursor: true,
    dragCancellation: true,
  };
}

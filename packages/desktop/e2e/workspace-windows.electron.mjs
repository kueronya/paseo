import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { expect } from "playwright/test";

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
  return result;
}

async function nativeWindows(inspectorPort) {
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
                expression: `(() => { const { BrowserWindow, screen } = process.mainModule.require('electron'); return Promise.all(BrowserWindow.getAllWindows().map(async win => ({ id: await win.webContents.executeJavaScript('window.paseoDesktop?.workspaceWindows?.windowId'), visible: win.isVisible(), focused: win.isFocused(), bounds: win.getBounds(), workAreas: screen.getAllDisplays().map(display => display.workArea) }))); })()`,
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

export async function runWorkspaceWindowsRegression({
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
  await moveTab(page, "file_one.txt", "new");
  const first = await companion(browser, "1");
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
  const explorerRail = (target) => target.getByTestId("explorer-sidebar-tab-rail");
  const explorerToggle = (target) => target.getByTestId("workspace-explorer-toggle").last();
  await explorerToggle(first).click();
  await expect(explorerRail(first)).toBeVisible();
  await expect(explorerRail(page)).toHaveCount(0);
  await expect(explorerRail(second)).toHaveCount(0);
  const firstFiles = first.getByTestId("explorer-sidebar-tab-window-1:files");
  const firstFilesHeader = first
    .getByTestId("workspace-explorer-sidebar")
    .getByTestId("files-pane-header");
  await firstFiles.click();
  await expect(firstFilesHeader).toBeVisible();
  await explorerToggle(second).click();
  await expect(explorerRail(second)).toBeVisible();
  await second.getByTestId("explorer-sidebar-tab-window-2:changes_tree").click();
  await first.keyboard.press(process.platform === "darwin" ? "Meta+e" : "Control+e");
  await expect(explorerRail(first)).toHaveCount(0);
  await expect(explorerRail(second)).toBeVisible();
  await expect(explorerRail(page)).toHaveCount(0);
  await explorerToggle(first).click();
  await expect(firstFilesHeader).toBeVisible();
  await first.reload();
  await expect(firstFilesHeader).toBeVisible({ timeout: 90000 });
  await expect(explorerRail(second)).toBeVisible();
  await expect(explorerRail(page)).toHaveCount(0);
  await first.screenshot({ path: path.join(artifactDir, "companion-explorer.png") });
  await explorerToggle(first).click();
  await explorerToggle(second).click();
  await page.evaluate(() => window.paseoDesktop.workspaceWindows.focus("main"));
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceIds[1]}`).click();
  await expect.poll(() => visible("1")).toBe(false);
  await expect.poll(() => visible("2")).toBe(false);
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceIds[0]}`).click();
  await expect.poll(() => visible("1")).toBe(true);
  await expect.poll(() => visible("2")).toBe(true);
  await expect
    .poll(async () => (await nativeWindows(inspectorPort)).find((entry) => entry.focused)?.id)
    .toBe("main");
  await first.evaluate(() => window.paseoDesktop.window.getCurrentWindow().close());
  await expect.poll(() => visible("1")).toBe(false);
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
  const bounds = await page.getByTestId("workspace-tab-file_one.txt").last().boundingBox();
  assert(bounds, "The draggable file tab has bounds");
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 20, bounds.y + bounds.height / 2, {
    steps: 3,
  });
  await page.mouse.move(-40, bounds.y + bounds.height / 2, { steps: 12 });
  await page.mouse.up();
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
    windows: 3,
    transferBetweenCompanions: true,
    restoredAfterClose: true,
    workspaceSwitch: true,
    paneMove: true,
    dragOut: true,
    displayCount: nativeFirst.workAreas.length,
    displayPlacement: true,
    independentExplorers: true,
  };
}

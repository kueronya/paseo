import { expect, test } from "../support/fixtures";
import { seedWorkspace } from "../support/helpers/seed-client";
import { gotoWorkspace, pressNewTabShortcut } from "../support/helpers/launcher";
import { createAgentTabFromMenu } from "../support/helpers/workspace-tabs";
import { getServerId } from "../support/helpers/server-id";
import { seedWorkspaceBrowserTabs } from "../support/helpers/workspace-layout";
import { createBrowserRecord } from "../../src/desktop/browser/store/state";
import {
  selectSidebarStatusGrouping,
  closeSidebarDisplayPreferences,
  expectMobileAgentSidebarHidden,
  expectMobileAgentSidebarVisible,
} from "../support/helpers/sidebar";
import type { Page } from "@playwright/test";
import { openAddProjectFlow, addProjectFlow } from "../support/helpers/add-project-flow";
import { installUsageReportsFixture } from "../support/helpers/usage-reports";
import {
  claudeAndCodexReports,
  expectPinnedUsage,
  openCompactSidebar,
  expectCompactSidebarOpen,
} from "../support/helpers/usage-sidebar-item";
import { gotoAppShell } from "../support/helpers/app";
import { SHOWCASE_PLUGIN_ID, installSidebarPlugins } from "../support/helpers/plugin-sidebar-items";
import {
  expectFooterIconRow,
  expectFooterSeparator,
  hoverFooterAddProject,
  footerScreenshot,
  expectFooterItemHidden,
  expectFooterOrder,
  expectFooterSettingsKeys,
  expectSidebarItemHidden,
  expectSidebarNavSettingsOrder,
  expectSidebarNavSettingsRow,
  expectSidebarOrder,
  expectStoredSidebarNav,
  leaveSettings,
  moveFooterItemUp,
  moveSidebarNavItemUp,
  openSidebarNavSettings,
  seedSidebarFooterPreferences,
  seedSidebarNavPreferences,
  setFooterItemVisible,
  setSidebarNavItemVisible,
} from "../support/helpers/sidebar-nav-settings";

test("browser sidebar tabs show icons when a site favicon is missing or broken", async ({
  page,
}, testInfo) => {
  const workspace = await seedWorkspace({ repoPrefix: "sidebar-browser-icon-" });
  const noIcon = createBrowserRecord({
    browserId: "11111111-1111-4111-8111-111111111111",
    initialUrl: "https://example.com",
    now: 1,
  });
  const brokenIcon = {
    ...noIcon,
    browserId: "22222222-2222-4222-8222-222222222222",
    title: "Broken favicon",
    faviconUrl: "data:image/png;base64,invalid-image",
  };
  const validIcon = {
    ...noIcon,
    browserId: "33333333-3333-4333-8333-333333333333",
    title: "Valid favicon",
    faviconUrl:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  };
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoWorkspace(page, workspace.workspaceId);
    await seedWorkspaceBrowserTabs({
      page,
      workspaceId: workspace.workspaceId,
      browsers: [noIcon, brokenIcon, validIcon],
    });
    await page.reload();
    const key = `${getServerId()}:${workspace.workspaceId}`;
    const noIconTab = page
      .getByTestId(`sidebar-tab-${key}-browser_${noIcon.browserId}`)
      .getByRole("tab");
    const brokenIconTab = page
      .getByTestId(`sidebar-tab-${key}-browser_${brokenIcon.browserId}`)
      .getByRole("tab");
    const validIconTab = page
      .getByTestId(`sidebar-tab-${key}-browser_${validIcon.browserId}`)
      .getByRole("tab");
    await expect(noIconTab.locator("svg")).toBeVisible();
    await expect(brokenIconTab.locator("svg")).toBeVisible();
    await expect(brokenIconTab.locator("img")).toHaveCount(0);
    await expect(validIconTab.locator("img")).toHaveJSProperty("naturalWidth", 1);
    await expect(validIconTab.locator("svg")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("sidebar-browser-icons.png") });
  } finally {
    await workspace.cleanup();
  }
});

test("workspace tab types move into collapsible sidebar children", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const workspace = await seedWorkspace({ repoPrefix: "sidebar-tabs-" });
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoWorkspace(page, workspace.workspaceId);
    await createAgentTabFromMenu(page);
    const draft = page
      .locator('[data-testid^="workspace-tab-draft_"]')
      .filter({ visible: true })
      .first();
    await expect(draft).toBeVisible();
    const stripId = await draft.getAttribute("data-testid");
    if (!stripId) throw new Error("Draft tab has no test id");
    const key = `${getServerId()}:${workspace.workspaceId}`;
    const child = page.locator(`[data-testid^="sidebar-tab-${key}-"]`).filter({ visible: true });
    const toggle = page
      .getByTestId(`sidebar-workspace-tabs-toggle-${key}`)
      .filter({ visible: true });
    await openSidebarNavSettings(page);
    await page.getByTestId("sidebar-tabs-toggle-agents").click();
    await expect(page.getByTestId("sidebar-tabs-toggle-agents")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await leaveSettings(page);
    await expect(child).toBeVisible();
    await expect(page.getByTestId(stripId).filter({ visible: true })).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(child).toHaveCount(0);
    await page.reload();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(child).toBeVisible();
    await pressNewTabShortcut(page);
    await expect(child.getByRole("tab")).toHaveAttribute("aria-selected", "false");
    await child.getByRole("tab").click();
    await expect(child.getByRole("tab")).toHaveAttribute("aria-selected", "true");
    await selectSidebarStatusGrouping(page);
    await closeSidebarDisplayPreferences(page);
    await expect(child).toBeVisible();
    await toggle.click();
    await expect(child).toHaveCount(0);
    await toggle.click();
    await expect(child).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("sidebar-workspace-tabs.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactSidebar(page);
    await expectMobileAgentSidebarVisible(page);
    await expect(child).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("sidebar-workspace-tabs-compact.png") });
    await child.getByRole("tab").click();
    await expectMobileAgentSidebarHidden(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(child).toBeVisible();
    await child.hover();
    await child.getByRole("button", { name: "Close", exact: true }).click();
    await expect(child).toHaveCount(0);
    await expect(toggle).toHaveCount(0);
    await createAgentTabFromMenu(page);
    await expect(
      page.getByTestId(`sidebar-workspace-tabs-${key}`).filter({ visible: true }),
    ).toBeVisible();
    await openSidebarNavSettings(page);
    await page.getByTestId("sidebar-tabs-toggle-agents").click();
    await leaveSettings(page);
    await expect(page.getByTestId(`sidebar-workspace-tabs-${key}`)).toHaveCount(0);
    await expect(
      page.locator('[data-testid^="workspace-tab-draft_"]').filter({ visible: true }),
    ).toBeVisible();
  } finally {
    await workspace.cleanup();
  }
});

async function showDeveloperToast(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.getElementById("error-toast")?.remove();
    const toast = document.createElement("div");
    toast.id = "error-toast";
    toast.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:white";
    // Expo renders its unnamed dismiss button in an open shadow root.
    const button = document.createElement("button");
    button.style.cssText = "width:24px;height:24px";
    button.addEventListener("click", () => toast.remove());
    toast.attachShadow({ mode: "open" }).appendChild(button);
    document.body.appendChild(toast);
  });
}

test("developer toasts leave concurrent sidebar layout checks uninterrupted", async ({ page }) => {
  await gotoAppShell(page);
  await showDeveloperToast(page);
  await expectSidebarOrder(page, ["new-workspace", "history", "search", "schedules"]);
  await expect(page.locator("#error-toast")).toBeHidden();
});

test("fixed footer line keeps its five icons, Help and Settings at the end", async ({ page }) => {
  test.setTimeout(120_000);
  await installUsageReportsFixture(page, { lists: [() => claudeAndCodexReports()] });
  await seedSidebarFooterPreferences(page, [
    { key: "add-project", visible: false },
    { key: "usage", visible: true },
  ]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoAppShell(page);
  await expectPinnedUsage(page, ["31% 5h", "54% wk", "7% 5h", "12% wk"]);
  await expectFooterIconRow(page);
  await expectFooterSeparator(page, true);
  await footerScreenshot(page, "footer-desktop-with-rows");
  await hoverFooterAddProject(page);
  await footerScreenshot(page, "footer-desktop-add-project-tooltip");
  await openAddProjectFlow(page);
  await page.keyboard.press("Escape");
  await expect(addProjectFlow(page)).toBeHidden();
  await openSidebarNavSettings(page);
  await expectFooterSettingsKeys(page, ["usage"]);
  await setFooterItemVisible(page, "usage", false);
  await leaveSettings(page);
  await expectFooterSeparator(page, false);
  await expectFooterIconRow(page);
  await footerScreenshot(page, "footer-desktop-without-rows");
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactSidebar(page);
  await expectFooterSeparator(page, false);
  await expectFooterIconRow(page);
  await footerScreenshot(page, "footer-compact-without-rows");
  await page.locator('[data-testid="sidebar-add-project"]:visible').hover();
  await expect(page.getByTestId("sidebar-add-project-tooltip")).toHaveCount(0);
  await footerScreenshot(page, "footer-compact-add-project-hover");
  await openAddProjectFlow(page);
  await page.keyboard.press("Escape");
  await expect(addProjectFlow(page)).toBeHidden();
  await expectCompactSidebarOpen(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openSidebarNavSettings(page);
  await setFooterItemVisible(page, "usage", true);
  await leaveSettings(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openCompactSidebar(page);
  await expectCompactSidebarOpen(page);
  await expectFooterSeparator(page, true);
  await expectFooterIconRow(page);
  await footerScreenshot(page, "footer-compact-with-rows");
});

test.describe("Sidebar items in Appearance settings", () => {
  test("owner reorders and hides top-level sidebar items", async ({ page }) => {
    await gotoAppShell(page);

    await test.step("the sidebar starts in the default order", async () => {
      await expectSidebarOrder(page, ["new-workspace", "history", "search", "schedules"]);
      await expect(page.locator('[data-testid="sidebar-nav-separator"]:visible')).toHaveCount(1);
    });

    await test.step("the Sidebar section lists every item in the same order", async () => {
      await openSidebarNavSettings(page);
      // The section explains itself through the header's info tooltip, not a paragraph.
      await expect(page.getByTestId("sidebar-nav-section-header-info")).toHaveAccessibleName(
        "About Header",
      );
      await expectSidebarNavSettingsOrder(page, [
        "new-workspace",
        "history",
        "search",
        "schedules",
      ]);
      await expectSidebarNavSettingsRow(page, {
        key: "history",
        label: "History",
        visible: true,
      });
      // Items with a keyboard shortcut badge it next to their name. Chords render
      // with Ctrl off macOS, which is what the browser project runs on.
      await expect(
        page.getByTestId("sidebar-nav-item-new-workspace").getByText("Ctrl+N", { exact: true }),
      ).toBeVisible();
    });

    await test.step("moving Schedules up twice lifts it above History", async () => {
      await moveSidebarNavItemUp(page, "schedules");
      await expectSidebarNavSettingsOrder(page, [
        "new-workspace",
        "history",
        "schedules",
        "search",
      ]);
      await moveSidebarNavItemUp(page, "schedules");
      await expectSidebarNavSettingsOrder(page, [
        "new-workspace",
        "schedules",
        "history",
        "search",
      ]);

      await leaveSettings(page);
      await expectSidebarOrder(page, ["new-workspace", "schedules", "history", "search"]);
    });

    await test.step("turning History off removes it from the sidebar", async () => {
      await openSidebarNavSettings(page);
      await setSidebarNavItemVisible(page, "history", false);
      await expectStoredSidebarNav(page, [
        { key: "new-workspace", visible: true },
        { key: "schedules", visible: true },
        { key: "history", visible: false },
        { key: "search", visible: true },
      ]);

      await leaveSettings(page);
      await expectSidebarItemHidden(page, "history");
      await expectSidebarOrder(page, ["new-workspace", "schedules", "search"]);
    });

    await test.step("the sidebar keeps that shape across a reload", async () => {
      await page.reload();
      await expectSidebarItemHidden(page, "history");
      await expectSidebarOrder(page, ["new-workspace", "schedules", "search"]);
    });
  });

  test("renders no top-level items when every one is turned off", async ({ page }) => {
    await seedSidebarNavPreferences(page, [
      { key: "new-workspace", visible: false },
      { key: "history", visible: false },
      { key: "search", visible: false },
      { key: "schedules", visible: false },
    ]);
    await gotoAppShell(page);

    // The sidebar itself still renders; only its top-level nav items are gone.
    await expect(page.locator('[data-testid="sidebar-settings"]:visible')).toBeVisible({
      timeout: 30_000,
    });
    await expectSidebarItemHidden(page, "new-workspace");
    await expectSidebarItemHidden(page, "history");
    await expectSidebarItemHidden(page, "search");
    await expectSidebarItemHidden(page, "schedules");
    // Nothing is left above the Workspaces section: no drag strip, no empty divider.
    await expect(page.locator('[data-testid="sidebar-nav-drag-strip"]:visible')).toHaveCount(0);
    await expect(page.locator('[data-testid="sidebar-nav-separator"]:visible')).toHaveCount(0);
  });
});

test.describe("Sidebar footer rows in Appearance settings", () => {
  const syncKey = `plugin:${SHOWCASE_PLUGIN_ID}:sync`;
  const brokenKey = `plugin:${SHOWCASE_PLUGIN_ID}:broken`;
  let cleanup: () => Promise<void>;

  test.beforeEach(async () => {
    ({ cleanup } = await installSidebarPlugins());
  });

  test.afterEach(async () => {
    await cleanup();
  });

  test("owner reorders and hides footer rows; the icon row stays fixed", async ({ page }) => {
    test.setTimeout(120_000);
    // The Usage item shows only with summary data.
    await installUsageReportsFixture(page, { lists: [() => claudeAndCodexReports()] });
    // Keys for the fixed footer icon buttons are ignored.
    await seedSidebarFooterPreferences(page, [
      { key: "usage", visible: true },
      { key: "help", visible: false },
      { key: "hosts", visible: false },
      { key: "import", visible: false },
    ]);
    await gotoAppShell(page);

    await test.step("the Footer card lists only the footer rows", async () => {
      await openSidebarNavSettings(page);
      await expect(page.getByTestId("sidebar-nav-section-footer-info")).toHaveAccessibleName(
        "About Footer",
      );
      await expectFooterSettingsKeys(page, ["usage", syncKey, brokenKey]);
      await leaveSettings(page);
      await expectFooterOrder(page, ["usage", syncKey]);
      await expectFooterIconRow(page);
      await expectFooterSeparator(page, true);
    });

    await test.step("moving Sync up and hiding the Usage item changes the rows", async () => {
      await openSidebarNavSettings(page);
      await moveFooterItemUp(page, syncKey);
      await setFooterItemVisible(page, "usage", false);
      await expectFooterSettingsKeys(page, [syncKey, "usage", brokenKey]);
      await leaveSettings(page);
      await expectFooterItemHidden(page, "usage");
      await expect(
        page.locator(`[data-testid="plugin-sidebar-footer-${SHOWCASE_PLUGIN_ID}-sync"]:visible`),
      ).toBeVisible();
      await expectFooterIconRow(page);
      await expectFooterSeparator(page, true);
    });

    await test.step("the rows keep that shape across a reload", async () => {
      await page.reload();
      await expect(
        page.locator(`[data-testid="plugin-sidebar-footer-${SHOWCASE_PLUGIN_ID}-sync"]:visible`),
      ).toBeVisible({ timeout: 30_000 });
      await expectFooterItemHidden(page, "usage");
      await expectFooterIconRow(page);
      await expectFooterSeparator(page, true);
      await openSidebarNavSettings(page);
      await expectFooterSettingsKeys(page, [syncKey, "usage", brokenKey]);
    });
  });
});

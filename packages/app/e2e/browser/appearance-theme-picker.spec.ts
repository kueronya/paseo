import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openSettingsSection } from "../support/helpers/settings";
import { clickNewChat, gotoWorkspace } from "../support/helpers/launcher";
import { ensureExplorerSidebar } from "../support/helpers/workspace-tabs";

test("shows Pure black in the appearance picker", async ({ page }, testInfo) => {
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");

  await expect(page.getByRole("radio", { name: "System", exact: true })).toBeChecked();
  await expect(
    page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio").first(),
  ).toHaveAccessibleName("System");
  await expect(page.getByRole("radio", { name: "Pure black", exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("appearance-theme-picker.png"),
    fullPage: true,
  });
});

test("keeps the selected workspace visible in Light", async ({ page }, testInfo) => {
  const workspace = await seedWorkspace({
    repoPrefix: "light-selected-workspace-",
    title: "Selected workspace",
  });

  try {
    await page.addInitScript(() => {
      localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme: "light" }));
    });
    await gotoAppShell(page);

    const row = page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();

    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(row).toHaveCSS("background-color", "rgb(212, 212, 216)");
    await page.screenshot({
      path: testInfo.outputPath("light-selected-workspace.png"),
      fullPage: true,
    });
  } finally {
    await workspace.cleanup();
  }
});

test("keeps the selected workspace visible in Pure black", async ({ page }, testInfo) => {
  const workspace = await seedWorkspace({
    repoPrefix: "pure-black-selected-workspace-",
    title: "Selected workspace",
  });

  try {
    await page.addInitScript(() => {
      localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme: "pureBlack" }));
    });
    await gotoAppShell(page);

    const row = page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await row.click();

    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(row).toHaveCSS("background-color", "rgb(17, 17, 17)");
    await page.screenshot({
      path: testInfo.outputPath("pure-black-selected-workspace.png"),
      fullPage: true,
    });
  } finally {
    await workspace.cleanup();
  }
});

test("applies the interface font size to settings text", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("@paseo:app-settings", JSON.stringify({ uiBaseFontSize: 21 }));
  });
  await page.goto("/settings");
  await expect(page.getByTestId("settings-sidebar")).toBeVisible();
  await openSettingsSection(page, "appearance");

  const sectionTitle = page.getByText("Theme", { exact: true }).first();
  await expect(sectionTitle).toHaveCSS("font-size", "18px");

  const interfaceSizeInput = page.getByLabel("Interface font size");
  const contentSizeInput = page.getByLabel("Content font size");
  await expect(interfaceSizeInput).toHaveValue("21");
  await expect(contentSizeInput).toHaveValue("21");
  await interfaceSizeInput.fill("12");
  await interfaceSizeInput.press("Tab");

  await expect(interfaceSizeInput).toHaveValue("12");
  await expect(contentSizeInput).toHaveValue("21");
  await expect(sectionTitle).toHaveCSS("font-size", "10px");
});

for (const theme of ["light", "dark"]) {
  test(`configures and persists tab background colors in ${theme}`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const workspace = await seedWorkspace({ repoPrefix: `tab-colors-${theme}-` });
    try {
      await page.addInitScript((selectedTheme) => {
        if (!localStorage.getItem("@paseo:app-settings")) {
          localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme: selectedTheme }));
        }
      }, theme);
      await page.goto("/settings");
      await openSettingsSection(page, "appearance");
      const toggle = page.getByRole("switch", { name: "Color-code tabs", exact: true });
      await expect(toggle).not.toBeChecked();
      await toggle.click();
      await expect(toggle).toBeChecked();
      await expect(page.getByTestId("tab-color-terminal")).toContainText("Amber");
      await expect(page.getByTestId("tab-color-browser")).toContainText("Sky");
      await page.getByTestId("tab-color-draft").click();
      await page.getByRole("menuitem", { name: "Pink", exact: true }).click();
      await expect(page.getByTestId("tab-color-draft")).toContainText("Pink");

      await gotoWorkspace(page, workspace.workspaceId);
      await clickNewChat(page);
      const draftColor = page.locator('[data-testid^="workspace-tab-color-draft_"]').first();
      await expect(draftColor).toHaveCSS("background-color", "rgba(176, 92, 128, 0.3)");
      const draftTab = draftColor.locator("..");
      expect(await draftColor.boundingBox()).toEqual(await draftTab.boundingBox());
      await ensureExplorerSidebar(page);
      await expect(page.getByTestId("workspace-tab-color-files").first()).toHaveCSS(
        "background-color",
        "rgba(56, 128, 104, 0.3)",
      );
      await expect(page.getByTestId("workspace-tab-color-changes_tree").first()).toHaveCSS(
        "background-color",
        "rgba(164, 103, 58, 0.3)",
      );
      await page.screenshot({
        path: testInfo.outputPath(`tab-colors-${theme}.png`),
        fullPage: true,
      });

      await page.goto("/settings/appearance");
      await expect(toggle).toBeChecked();
      await expect(page.getByTestId("tab-color-draft")).toContainText("Pink");
      await toggle.click();
      await gotoWorkspace(page, workspace.workspaceId);
      await clickNewChat(page);
      await expect(page.locator('[data-testid^="workspace-tab-color-"]')).toHaveCount(0);

      await page.goto("/settings/appearance");
      await toggle.click();
      await expect(page.getByTestId("tab-color-draft")).toContainText("Pink");
      await page.getByTestId("tab-color-draft").click();
      await page.getByRole("menuitem", { name: "Default", exact: true }).click();
      await gotoWorkspace(page, workspace.workspaceId);
      await clickNewChat(page);
      await expect(draftColor).toHaveCount(0);

      await page.goto("/settings/appearance");
      await page.getByRole("button", { name: "Reset colors", exact: true }).click();
      await expect(page.getByTestId("tab-color-draft")).toContainText("Violet");
      await gotoWorkspace(page, workspace.workspaceId);
      await clickNewChat(page);
      await expect(draftColor).toHaveCSS("background-color", "rgba(122, 106, 168, 0.3)");
    } finally {
      await workspace.cleanup();
    }
  });
}

test("shows tab color save failures and allows retrying", async ({ page }) => {
  await page.goto("/settings/appearance");
  const toggle = page.getByRole("switch", { name: "Color-code tabs", exact: true });
  await expect(toggle).toBeVisible();
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "@paseo:app-settings")
        throw new DOMException("Storage full", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  await toggle.click();
  await expect(page.getByRole("alert")).toHaveText("Could not save tab colors. Try again.");
  await expect(toggle).toBeEnabled();
  // A fresh document restores the real Storage implementation for the retry.
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

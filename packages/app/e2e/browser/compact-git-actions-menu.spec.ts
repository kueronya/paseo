import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { test, expect, type Page } from "../support/fixtures";
import { getServerId } from "../support/helpers/server-id";
import { connectSeedClient } from "../support/helpers/seed-client";
import { createTempGitRepo, resolveTempRoot } from "../support/helpers/workspace";
import { buildHostWorkspaceRoute } from "../../src/utils/host-routes";
import { openChangesPanel } from "../support/helpers/branch-switcher";

// The compact toolbar flattens every git action into one menu, and the policy keeps the actions
// it can promote to `primary` in `secondary` as well. A promoted action must still show once.
const cleanupTasks: Array<() => Promise<void>> = [];

test.afterEach(async () => {
  for (const task of cleanupTasks.splice(0)) {
    await task();
  }
});

async function createRemoteRepo(prefix: string): Promise<string> {
  const repo = await createTempGitRepo(prefix, {
    withRemote: true,
    files: [{ path: "src/app.ts", content: "export const app = 1;\n" }],
  });
  cleanupTasks.push(repo.cleanup);
  // The helper puts the bare remote inside the checkout; keep it out of the status.
  await writeFile(path.join(repo.path, ".git/info/exclude"), "remote.git/\n");
  return repo.path;
}

async function registerWorkspace(repoPath: string): Promise<string> {
  const client = await connectSeedClient();
  cleanupTasks.push(async () => {
    await client.close().catch(() => undefined);
  });
  const created = await client.createWorkspace({ source: { kind: "directory", path: repoPath } });
  if (!created.workspace) {
    throw new Error(created.error ?? `Failed to create workspace ${repoPath}`);
  }
  const projectId = created.workspace.projectId;
  cleanupTasks.unshift(async () => {
    await client.removeProject(projectId);
  });
  return created.workspace.id;
}

async function openCompactActionsMenu(page: Page, workspaceId: string) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(buildHostWorkspaceRoute(getServerId(), workspaceId));
  await page.reload();
  await page.getByTestId("workspace-explorer-toggle").first().click();
  const changesTab = page.getByTestId("workspace-tab-changes_tree").filter({ visible: true });
  await expect(changesTab).toBeVisible({ timeout: 30_000 });
  await changesTab.click();
  const explorer = page.getByTestId("workspace-explorer-sidebar").filter({ visible: true });
  await expect(explorer.getByTestId("changes-header")).toBeVisible({ timeout: 30_000 });

  const trigger = explorer.getByTestId("changes-actions-menu-trigger");
  await expect(trigger).toBeVisible({ timeout: 30_000 });
  await trigger.click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
  return page;
}

async function expectActionsInOrder(menu: Locator | Page, labels: readonly string[]) {
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(labels.length);
  for (const [index, label] of labels.entries()) {
    await expect(items.nth(index).getByText(label, { exact: true })).toBeVisible();
  }
}

test("compact git actions menu lists a promoted Pull once", async ({ page }) => {
  const repoPath = await createRemoteRepo("compact-menu-pull-");

  // Advance origin so the clean checkout is behind it and Pull is the promoted action.
  const other = await mkdtemp(path.join(await resolveTempRoot(), "compact-menu-other-"));
  cleanupTasks.push(async () => {
    await rm(other, { recursive: true, force: true });
  });
  execFileSync("git", ["clone", path.join(repoPath, "remote.git"), other], { stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "e2e@paseo.test"], { cwd: other, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Paseo E2E"], { cwd: other, stdio: "ignore" });
  await writeFile(path.join(other, "src/incoming.ts"), "export const incoming = 1;\n");
  execFileSync("git", ["add", "--all"], { cwd: other, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "Incoming commit"], { cwd: other, stdio: "ignore" });
  execFileSync("git", ["push", "origin", "main"], { cwd: other, stdio: "ignore" });
  execFileSync("git", ["fetch", "origin"], { cwd: repoPath, stdio: "ignore" });

  const workspaceId = await registerWorkspace(repoPath);
  const menu = await openCompactActionsMenu(page, workspaceId);

  await expect(menu.getByTestId("changes-menu-pull")).toHaveCount(1);
  await expectActionsInOrder(menu, [
    "Pull",
    "Push",
    "Pull and push",
    "Merge into main",
    "Archive workspace",
  ]);
});

test("compact git actions menu lists a promoted Push once", async ({ page }) => {
  const repoPath = await createRemoteRepo("compact-menu-push-");
  const workspaceId = await registerWorkspace(repoPath);

  // Commit so the clean checkout is ahead of origin and Push is the promoted action.
  await writeFile(path.join(repoPath, "src/mine.ts"), "export const mine = 1;\n");
  execFileSync("git", ["add", "--all"], { cwd: repoPath, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "Local commit"], { cwd: repoPath, stdio: "ignore" });

  const menu = await openCompactActionsMenu(page, workspaceId);

  await expect(menu.getByTestId("changes-menu-push")).toHaveCount(1);
  await expectActionsInOrder(menu, [
    "Push",
    "Pull",
    "Pull and push",
    "Merge into main",
    "Archive workspace",
  ]);
});

for (const width of [390, 1280]) {
  test(`merge target selection and retry at ${width}px`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const repo = await createTempGitRepo("merge-target-");
    const client = await connectSeedClient();
    cleanupTasks.push(async () => {
      await client.close();
      await repo.cleanup();
    });
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const originalMain = git(repo.path, "rev-parse", "main");
    git(repo.path, "branch", "next");
    git(repo.path, "update-ref", "refs/remotes/origin/remote-only", originalMain);
    const created = await client.createWorkspace({
      source: {
        kind: "worktree",
        cwd: repo.path,
        baseBranch: "main",
        worktreeSlug: `merge-target-${width}`,
      },
    });
    if (!created.workspace) throw new Error(created.error ?? "Workspace creation failed");
    const workspace = created.workspace;
    const cwd = workspace.workspaceDirectory;
    const sourceBranch = git(cwd, "branch", "--show-current");
    await writeFile(path.join(cwd, "feature.txt"), "feature\n");
    git(cwd, "add", "feature.txt");
    git(cwd, "-c", "commit.gpgsign=false", "commit", "-m", "Feature to merge");
    const featureCommit = git(cwd, "rev-parse", "HEAD");
    const targetCwd = path.join(repo.path, ".next-worktree");
    await writeFile(path.join(repo.path, ".git/info/exclude"), ".next-worktree/\n");
    git(repo.path, "worktree", "add", targetCwd, "next");
    const targetDirtyFile = path.join(targetCwd, "dirty-target.txt");
    await writeFile(targetDirtyFile, "local target edits\n");
    await client.checkoutRefresh(cwd);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(buildHostWorkspaceRoute(getServerId(), workspace.id));
    await page.reload();
    await openChangesPanel(page);
    const triggerId = width < 768 ? "changes-actions-menu-trigger" : "changes-primary-cta-caret";
    await page.getByTestId(triggerId).filter({ visible: true }).first().click();
    const menu = page;
    await expect(menu.getByTestId("changes-menu-merge-branch")).toHaveText("Merge into main");
    const targetPicker = menu.getByTestId("merge-target-picker-trigger");
    if (width >= 768) {
      await targetPicker.focus();
      await targetPicker.press("Enter");
    } else {
      await targetPicker.click();
    }
    const search = page.getByPlaceholder("Filter branches...").filter({ visible: true });
    await expect(search).toBeVisible();
    await expect(page.getByText("remote-only", { exact: true })).toHaveCount(0);
    await search.fill("next");
    await page.getByText("next", { exact: true }).filter({ visible: true }).click();
    const merge = menu.getByTestId("changes-menu-merge-branch");
    await expect(merge).toHaveText("Merge into next");
    expect(git(repo.path, "rev-parse", "next")).toBe(originalMain);
    expect(git(repo.path, "rev-parse", "main")).toBe(originalMain);
    expect(git(cwd, "branch", "--show-current")).toBe(sourceBranch);
    await page.screenshot({ path: testInfo.outputPath(`merge-target-${width}.png`) });

    // A dirty target worktree fails safely and leaves the same target available for retry.
    await expect(merge).toBeEnabled();
    await merge.click();
    await expect(menu.getByTestId("merge-target-error")).toContainText(
      "Merge target next has uncommitted changes",
    );
    expect(git(cwd, "branch", "--show-current")).toBe(sourceBranch);
    await rm(targetDirtyFile);
    await merge.click();
    await expect.poll(() => git(repo.path, "rev-parse", "next")).toBe(featureCommit);
    expect(git(repo.path, "rev-parse", "main")).toBe(originalMain);
    expect(git(cwd, "branch", "--show-current")).toBe(sourceBranch);
    await expect(menu.getByTestId("merge-target-error")).toHaveCount(0);
    await expect(merge).toHaveText("Merge into next");
    await expect(merge).toBeDisabled();
    await expect(targetPicker).toBeEnabled();
    await expect(targetPicker).toHaveAttribute("aria-label", "Merge target: next");
    await expect(page.getByText("Merged into next", { exact: true })).toBeVisible();

    // Changing targets does not forget that next already contains the workspace commits.
    await targetPicker.click();
    await search.fill("main");
    await page.getByText("main", { exact: true }).filter({ visible: true }).click();
    await expect(merge).toHaveText("Merge into main");
    await expect(merge).toBeEnabled();
    await targetPicker.click();
    await search.fill("next");
    await page.getByText("next", { exact: true }).filter({ visible: true }).click();
    await expect(merge).toHaveText("Merge into next");
    await expect(merge).toBeDisabled();
    if (width >= 768) await expect(page.getByTestId("changes-primary-cta")).toBeDisabled();
    await page.screenshot({ path: testInfo.outputPath(`merged-target-disabled-${width}.png`) });

    // New work re-enables the retained target without selecting it again.
    git(cwd, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "More work");
    await client.checkoutRefresh(cwd);
    await expect(merge).toBeEnabled();
    await expect(merge).toHaveText("Merge into next");
  });
}

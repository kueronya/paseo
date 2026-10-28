import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "../support/fixtures";
import {
  expandFolder,
  openFileExplorer,
  openFileFromExplorer,
} from "../support/helpers/file-explorer";

async function openNestedGuide(page: Page): Promise<void> {
  await openFileExplorer(page);
  await expandFolder(page, "docs");
  await openFileFromExplorer(page, "guide.md");
}

async function followDetailsLink(page: Page): Promise<void> {
  await page
    .getByTestId("markdown-preview-frame")
    .getByRole("link", { name: "Details", exact: true })
    .click();
}

test("Markdown preview resolves a relative link from the document directory", async ({
  page,
  withWorkspace,
}) => {
  const workspace = await withWorkspace({ prefix: "markdown-relative-links-" });
  await mkdir(path.join(workspace.repoPath, "docs/guide"), { recursive: true });
  await writeFile(
    path.join(workspace.repoPath, "docs/guide.md"),
    "# Guide\n\n[Details](guide/details.md)\n",
  );
  await writeFile(
    path.join(workspace.repoPath, "docs/guide/details.md"),
    "# Nested details destination\n",
  );
  await workspace.navigateTo();

  await openNestedGuide(page);
  await followDetailsLink(page);

  await expect(
    page
      .getByTestId("markdown-preview-frame")
      .getByText("Nested details destination", { exact: true }),
  ).toBeVisible();
});

test("Markdown preview opens an absolute file URL pathname inside the workspace", async ({
  page,
  withWorkspace,
}, testInfo) => {
  const workspace = await withWorkspace({ prefix: "markdown-absolute-links-" });
  const destination = path.join(workspace.repoPath, "artifacts/server notes.md");
  await mkdir(path.join(workspace.repoPath, "docs"), { recursive: true });
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, "# Absolute workspace link destination\n");
  // Windows file URL pathnames begin with /C:/, as in links authored by agents.
  const href = pathToFileURL(destination).pathname;
  await writeFile(path.join(workspace.repoPath, "docs/guide.md"), `[Details](${href})\n`);
  await workspace.navigateTo();

  await openNestedGuide(page);
  await followDetailsLink(page);

  await expect(
    page
      .getByTestId("markdown-preview-frame")
      .getByText("Absolute workspace link destination", { exact: true }),
  ).toBeVisible();
  await testInfo.attach("absolute-workspace-file-link", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});

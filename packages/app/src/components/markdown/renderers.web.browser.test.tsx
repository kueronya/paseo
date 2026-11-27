import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AssistantFileLinkResolverProvider,
  type AssistantFileLinkResolverProviderProps,
} from "@/assistant-file-links";
import type { AssistantFileLinkDaemonClient } from "@/assistant-file-links/provider";
import type { DesktopHostBridge } from "@/desktop/host";
import { i18n } from "@/i18n/i18next";
import { EXTERNAL_WEB_RENDERERS, WEB_RENDERERS } from "./renderers.web";

const LINK_TEXT = "src/index.ts";
const BUILD_PATH = "C:/repo/builds/Storybook Clash.EXE";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function anchorPropsFor(url: string) {
  return { href: url };
}

function renderAnchor(
  link: { url: string; sourceType?: "markdown" | "text" | "inline-code" },
  options?: {
    external?: boolean;
    onOpenWorkspaceFile?: AssistantFileLinkResolverProviderProps["onOpenWorkspaceFile"];
    client?: AssistantFileLinkResolverProviderProps["client"];
  },
) {
  const Link = (options?.external ? EXTERNAL_WEB_RENDERERS : WEB_RENDERERS).link;
  if (!Link) {
    throw new Error("Expected a web link renderer");
  }
  const anchorProps = anchorPropsFor(link.url);
  const fileName = link.url.split("/").at(-1) ?? link.url;
  const client =
    options?.client ??
    fileLinkClient(async () => ({
      path: ".",
      entries: [
        { name: fileName, path: fileName, kind: "file", modifiedAt: "2026-11-01", size: 12 },
      ],
    }));
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AssistantFileLinkResolverProvider
          serverId="server"
          workspaceRoot="C:/repo"
          client={client}
          onOpenWorkspaceFile={options?.onOpenWorkspaceFile}
        >
          <Link link={link} anchorProps={anchorProps}>
            {LINK_TEXT}
          </Link>
        </AssistantFileLinkResolverProvider>
      </QueryClientProvider>,
    ),
  );
  const anchor = container.querySelector("a");
  if (!anchor) {
    throw new Error("Expected a rendered link");
  }
  return anchor;
}

it("marks a link it recognized from a path for selection copy", () => {
  const anchor = renderAnchor({ url: LINK_TEXT, sourceType: "text" });
  expect(anchor.getAttribute("href")).toBe(LINK_TEXT);
  expect(anchor.getAttribute("data-paseo-markdown-recognized-link")).toBe("true");
});

it("leaves an authored link wrapped", () => {
  const anchor = renderAnchor({ url: "https://example.test/doc", sourceType: "markdown" });
  expect(anchor.hasAttribute("data-paseo-markdown-recognized-link")).toBe(false);
});

async function dispatchFileLinkContextMenu(anchor: HTMLAnchorElement): Promise<void> {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: 50,
    clientY: 50,
  });
  await act(async () => {
    anchor.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(true);
}

async function openFileLinkMenu(anchor: HTMLAnchorElement): Promise<void> {
  await dispatchFileLinkContextMenu(anchor);
  await expect
    .poll(() => document.querySelector('[data-testid="markdown-file-link-context-menu"]'))
    .not.toBeNull();
}

function fileLinkClient(
  listDirectory: NonNullable<AssistantFileLinkDaemonClient["listDirectory"]>,
): AssistantFileLinkDaemonClient {
  return { listDirectory, getDirectorySuggestions: async () => ({ entries: [], error: null }) };
}

it("offers Show in Files for a folder link", async () => {
  const onOpenWorkspaceFile = vi.fn();
  const client = fileLinkClient(async () => ({
    path: ".",
    entries: [{ name: "docs", path: "docs", kind: "directory", modifiedAt: "2026-11-01", size: 0 }],
  }));
  const anchor = renderAnchor(
    { url: "C:/repo/docs", sourceType: "markdown" },
    { client, onOpenWorkspaceFile },
  );
  await openFileLinkMenu(anchor);
  const show = () =>
    document.querySelector<HTMLElement>('[data-testid="markdown-file-link-show-in-files"]');
  await expect.poll(() => show()?.textContent).toBe("Show in Files");
  await act(async () => show()?.click());
  expect(onOpenWorkspaceFile).toHaveBeenCalledWith(
    expect.objectContaining({ path: "C:/repo/docs" }),
    "preferred",
  );
});

it("shows lookup progress and an error for a missing executable", async () => {
  const listing = Promise.withResolvers<{ path: string; entries: [] }>();
  const listDirectory = vi
    .fn<NonNullable<AssistantFileLinkDaemonClient["listDirectory"]>>()
    .mockImplementationOnce(() => listing.promise)
    .mockResolvedValue({
      path: "builds",
      entries: [
        {
          name: "Storybook Clash.EXE",
          path: "builds/Storybook Clash.EXE",
          kind: "file",
          modifiedAt: "2026-11-01",
          size: 12,
        },
      ],
    });
  const client = fileLinkClient(listDirectory);
  stubDesktop("win32", "server");
  const anchor = renderAnchor(
    { url: BUILD_PATH, sourceType: "markdown" },
    { client, onOpenWorkspaceFile: vi.fn() },
  );

  await openFileLinkMenu(anchor);
  const menuText = () =>
    document.querySelector('[data-testid="markdown-file-link-context-menu"]')?.textContent;
  await expect.poll(menuText).toContain("Loading file");
  await act(async () => listing.resolve({ path: "builds", entries: [] }));
  await expect.poll(menuText).toContain(`No file found for ${BUILD_PATH}`);
  expect(menuText()).toContain("Copy path");
  expect(document.querySelector('[data-testid="markdown-file-link-run-executable"]')).toBeNull();
  expect(document.querySelector('[data-testid="markdown-file-link-download"]')).toBeNull();

  const retry = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (item) => item.textContent === "Retry",
  );
  await act(async () => retry?.click());
  await expect
    .poll(() => document.querySelector('[data-testid="markdown-file-link-run-executable"]'))
    .not.toBeNull();
});

function stubDesktop(platform: string, serverId: string) {
  const runExecutable = vi.fn(async () => {});
  const host: DesktopHostBridge = {
    platform,
    invoke: vi.fn(async () => ({ serverId, status: "running" })),
    opener: { runExtensions: [".exe", ".bat", ".cmd", ".msi", ".custom"], runExecutable },
  };
  vi.stubGlobal("paseoDesktop", host);
  return runExecutable;
}

it("opens a context menu with workspace file actions for a Windows file link", async () => {
  const onOpenWorkspaceFile = vi.fn();
  const anchor = renderAnchor({ url: BUILD_PATH, sourceType: "markdown" }, { onOpenWorkspaceFile });
  await openFileLinkMenu(anchor);
  await expect
    .poll(() => document.querySelector('[data-testid="markdown-file-link-copy-path"]'))
    .not.toBeNull();
  expect(
    document.querySelector('[data-testid="markdown-file-link-copy-relative-path"]'),
  ).not.toBeNull();
  expect(document.querySelector('[data-testid="markdown-file-link-download"]')).not.toBeNull();
  expect(document.querySelector('[data-testid="markdown-file-link-reveal"]')).toBeNull();
  expect(document.querySelector('[data-testid="markdown-file-link-run-executable"]')).toBeNull();
  const open = document.querySelector<HTMLElement>('[data-testid="markdown-file-link-open-file"]');
  await act(async () => open?.click());
  expect(onOpenWorkspaceFile).toHaveBeenCalledWith(
    expect.objectContaining({ path: BUILD_PATH }),
    "preferred",
  );
});

it.each([
  BUILD_PATH,
  "C:/repo/builds/Build preview.bat",
  "C:/repo/builds/Preview.CmD",
  "C:/repo/builds/Installer.MSI",
  "C:/repo/builds/Launch.Custom",
])("requests launch only after selecting Run for %s", async (path) => {
  const runExecutable = stubDesktop("win32", "server");
  const onOpenWorkspaceFile = vi.fn();
  const anchor = renderAnchor({ url: path, sourceType: "markdown" }, { onOpenWorkspaceFile });
  await openFileLinkMenu(anchor);
  const runItem = () =>
    document.querySelector<HTMLElement>('[data-testid="markdown-file-link-run-executable"]');
  await expect.poll(runItem).not.toBeNull();
  expect(runExecutable).not.toHaveBeenCalled();
  expect(runItem()?.textContent).toBe("Run");

  await act(async () => runItem()?.click());

  expect(runExecutable).toHaveBeenCalledExactlyOnceWith({
    workspacePath: "C:/repo",
    filePath: path,
  });
  expect(onOpenWorkspaceFile).not.toHaveBeenCalled();
});

it.each([
  { scenario: "a remote host", platform: "win32", localServerId: "local", path: BUILD_PATH },
  { scenario: "a non-Windows host", platform: "linux", localServerId: "server", path: BUILD_PATH },
  {
    scenario: "a non-executable file",
    platform: "win32",
    localServerId: "server",
    path: "C:/repo/builds/archive.zip",
  },
  {
    scenario: "a file outside the workspace",
    platform: "win32",
    localServerId: "server",
    path: "C:/other/builds/app.exe",
  },
])("omits Run for $scenario", async ({ platform, localServerId, path }) => {
  const runExecutable = stubDesktop(platform, localServerId);
  const anchor = renderAnchor(
    { url: path, sourceType: "markdown" },
    { onOpenWorkspaceFile: vi.fn() },
  );
  await openFileLinkMenu(anchor);
  await expect
    .poll(() => queryClient.getQueryData(["desktop-daemon-server-id"]))
    .toEqual({ serverId: localServerId });
  expect(document.querySelector('[data-testid="markdown-file-link-run-executable"]')).toBeNull();
  expect(runExecutable).not.toHaveBeenCalled();
  expect(document.querySelector('[data-testid="markdown-file-link-download"]')).not.toBeNull();
});

it.each([
  { url: "https://example.test/file", external: false },
  { url: "C:/repo/builds/example.exe", external: true },
])("leaves the default context menu for $url", async ({ url, external }) => {
  const anchor = renderAnchor(
    { url, sourceType: "markdown" },
    { external, onOpenWorkspaceFile: vi.fn() },
  );
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(async () => {
    anchor.dispatchEvent(event);
  });
  expect(event.defaultPrevented).toBe(false);
  expect(document.querySelector('[data-testid="markdown-file-link-context-menu"]')).toBeNull();
});

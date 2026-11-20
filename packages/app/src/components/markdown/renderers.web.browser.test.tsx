import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AssistantFileLinkResolverProvider,
  type AssistantFileLinkResolverProviderProps,
} from "@/assistant-file-links";
import { i18n } from "@/i18n/i18next";
import { EXTERNAL_WEB_RENDERERS, WEB_RENDERERS } from "./renderers.web";

const LINK_TEXT = "src/index.ts";

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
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
  },
) {
  const Link = (options?.external ? EXTERNAL_WEB_RENDERERS : WEB_RENDERERS).link;
  if (!Link) {
    throw new Error("Expected a web link renderer");
  }
  const anchorProps = anchorPropsFor(link.url);
  const client = new QueryClient();
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <AssistantFileLinkResolverProvider
          serverId="server"
          workspaceRoot="C:/repo"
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

it("opens a context menu with workspace file actions for a Windows file link", async () => {
  const onOpenWorkspaceFile = vi.fn();
  const path = "C:/repo/builds/Storybook Clash.exe";
  const anchor = renderAnchor({ url: path, sourceType: "markdown" }, { onOpenWorkspaceFile });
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
  await expect
    .poll(() => document.querySelector('[data-testid="markdown-file-link-context-menu"]'))
    .not.toBeNull();
  expect(document.querySelector('[data-testid="markdown-file-link-copy-path"]')).not.toBeNull();
  expect(document.querySelector('[data-testid="markdown-file-link-download"]')).not.toBeNull();
  expect(document.querySelector('[data-testid="markdown-file-link-reveal"]')).toBeNull();
  const open = document.querySelector<HTMLElement>('[data-testid="markdown-file-link-open-file"]');
  await act(async () => open?.click());
  expect(onOpenWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ path }), "preferred");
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

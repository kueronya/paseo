// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TVNewChatForm, type TVChatSelection } from "./new-chat";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";

const providers: ProviderSelectorProvider[] = [
  {
    id: "codex",
    label: "Codex",
    modelSelection: {
      kind: "models",
      rows: [
        {
          favoriteKey: "codex:default",
          provider: "codex",
          providerLabel: "Codex",
          modelId: "default",
          modelLabel: "Default model",
          isDefault: true,
        },
        {
          favoriteKey: "codex:other",
          provider: "codex",
          providerLabel: "Codex",
          modelId: "other",
          modelLabel: "Other model",
        },
      ],
    },
  },
];
let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
});
afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});
function close() {}
function render(create: (selection: TVChatSelection) => Promise<void>) {
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <TVNewChatForm providers={providers} connected onCreate={create} onClose={close} />
      </QueryClientProvider>,
    ),
  );
}
async function click(label: string) {
  const button = Array.from(container.querySelectorAll<HTMLElement>('[role="button"]')).find(
    (item) => item.textContent === label,
  );
  if (!button) throw new Error(`Missing button: ${label}`);
  await act(async () => {
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

it("chooses the agent and model before creating a chat", async () => {
  const requests: TVChatSelection[] = [];
  render(async (selection) => {
    requests.push(selection);
  });
  await click("Codex");
  expect(requests).toHaveLength(0);
  expect(container.textContent).toContain("Default preset");
  await click("Other model");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ provider: "codex", modelId: "other" });
});

it("keeps a creation failure visible and retries the same chat request", async () => {
  const requests: TVChatSelection[] = [];
  render(async (selection) => {
    requests.push(selection);
    if (requests.length === 1) throw new Error("Agent failed to start");
  });
  await click("Codex");
  await click("Other model");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Agent failed to start");
  expect(container.textContent).toContain("Select the model to retry");
  await click("Other model");
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("shows progress and prevents duplicate creation while waiting", async () => {
  const requests: TVChatSelection[] = [];
  let finish = () => {};
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  render(async (selection) => {
    requests.push(selection);
    await pending;
  });
  await click("Codex");
  await click("Other model");
  expect(container.textContent).toContain("Creating chat…");
  await click("Other model");
  expect(requests).toHaveLength(1);
  await act(async () => {
    finish();
    await pending;
  });
});

it("can leave the model picker without creating a chat", async () => {
  const requests: TVChatSelection[] = [];
  render(async (selection) => {
    requests.push(selection);
  });
  await click("Codex");
  await click("Back");
  expect(container.textContent).toContain("Choose an agent");
  expect(requests).toHaveLength(0);
});

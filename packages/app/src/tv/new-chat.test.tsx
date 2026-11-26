// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TVNewChat, TVNewChatForm, type TVChatSelection } from "./new-chat";
import type { ProviderSelectorProvider } from "@/provider-selection/provider-selection";
import { useAgentProfiles, type AgentProfile } from "@/agent-profiles";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";

vi.mock("@/hooks/use-providers-snapshot", () => ({ useProvidersSnapshot: vi.fn() }));
vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-runtime")>()),
  useHostRuntimeClient: vi.fn(),
  useHostRuntimeIsConnected: vi.fn(),
}));
vi.mock("@/agent-profiles", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/agent-profiles")>()),
  useAgentProfiles: vi.fn(),
}));

// The TV uses the real profile reader/materializer, but has no native profile editor.
vi.mock("@/agent-profiles/agent-profile-editor", () => ({ useAgentProfileEditor: vi.fn() }));
vi.mock("@/agent-profiles/settings/agent-profiles-section", () => ({
  AgentProfilesSection: vi.fn(),
}));

const profiles: AgentProfile[] = [
  {
    id: "planner",
    name: "Careful planning",
    provider: "codex",
    model: "other",
    modeId: "plan",
    thinkingOptionId: "high",
    options: { web_search: false, service_tier: "fast" },
  },
  { id: "other-agent", name: "Other agent profile", provider: "claude" },
];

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
const workspaceTarget = {
  serverId: "host",
  workspaceId: "workspace",
  workspaceTitle: "Project",
  cwd: "C:/project",
};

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
        <TVNewChatForm
          providers={providers}
          profiles={profiles}
          connected
          onCreate={create}
          onClose={close}
        />
      </QueryClientProvider>,
    ),
  );
}
async function click(label: string, surface: ParentNode = container) {
  const button = Array.from(surface.querySelectorAll<HTMLElement>('[role="button"]')).find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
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

it("offers the selected agent's profiles and preserves their complete launch settings", async () => {
  const requests: TVChatSelection[] = [];
  render(async (selection) => {
    requests.push(selection);
  });
  await click("Codex");
  expect(container.textContent).toContain("Agent profiles");
  expect(container.textContent).not.toContain("Other agent profile");
  expect(container.querySelector('[aria-label="Careful planning"]')?.textContent).toContain(
    "Other model · Reasoning: High",
  );
  await click("Careful planning");
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    provider: "codex",
    modelId: "other",
    modeId: "plan",
    thinkingOptionId: "high",
    options: { web_search: false, service_tier: "fast" },
  });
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
  expect(container.textContent).toContain("Select the same model or agent profile to retry");
  await click("Other model");
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("retries a failed agent profile with the same settings and request id", async () => {
  const requests: TVChatSelection[] = [];
  render(async (selection) => {
    requests.push(selection);
    if (requests.length === 1) throw new Error("Agent failed to start");
  });
  await click("Codex");
  await click("Careful planning");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Agent failed to start");
  await click("Careful planning");
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("uses default settings when a regular model is chosen after a failed agent profile", async () => {
  const requests: TVChatSelection[] = [];
  render(async (selection) => {
    requests.push(selection);
    if (requests.length === 1) throw new Error("Agent failed to start");
  });
  await click("Codex");
  await click("Careful planning");
  await click("Other model");
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual({
    provider: "codex",
    modelId: "other",
    idempotencyKey: expect.any(String),
  });
  expect(requests[1]?.idempotencyKey).not.toBe(requests[0]?.idempotencyKey);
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

it("creates a workspace chat with the saved profile's provider options", async () => {
  const client = new DaemonClient({
    url: "ws://unused.test",
    clientId: "tv-new-chat-test",
    reconnect: { enabled: false },
  });
  const createAgent = vi
    .spyOn(client, "createAgent")
    .mockRejectedValue(new Error("Host rejected creation"));
  vi.mocked(useHostRuntimeClient).mockReturnValue(client);
  vi.mocked(useHostRuntimeIsConnected).mockReturnValue(true);
  vi.mocked(useProvidersSnapshot).mockReturnValue({
    entries: [
      {
        provider: "codex",
        label: "Codex",
        description: "Codex",
        enabled: true,
        status: "ready",
        modes: [],
        defaultModeId: "default",
        models: [{ provider: "codex", id: "other", label: "Other model" }],
      },
    ],
    isLoading: false,
    isFetching: false,
    isRefreshing: false,
    error: null,
    supportsSnapshot: true,
    refresh: async () => {},
    refetchIfStale: () => {},
  });
  vi.mocked(useAgentProfiles).mockReturnValue({
    profiles,
    isSupported: true,
    saveProfiles: async () => {},
    mutateProfiles: async (update) => update(profiles),
  });
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <TVNewChat target={workspaceTarget} onCreated={close} onClose={close} />
      </QueryClientProvider>,
    ),
  );
  await click("Codex", document.body);
  await click("Careful planning", document.body);
  expect(createAgent).toHaveBeenCalledExactlyOnceWith({
    workspaceId: "workspace",
    idempotencyKey: expect.any(String),
    config: {
      provider: "codex",
      cwd: "C:/project",
      model: "other",
      modeId: "plan",
      thinkingOptionId: "high",
      providerOptions: { web_search: false, service_tier: "fast" },
    },
  });
});

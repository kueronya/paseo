import React, { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Autocomplete } from "@/components/ui/autocomplete";
import { i18n } from "@/i18n/i18next";
import { agentCommandsQueryKey } from "@/agent-commands/cache";
import { useAgentAutocomplete } from "./use-agent-autocomplete";

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => false,
}));

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
const commit = vi.fn<(name: string, remainingText: string) => boolean>();

function Harness({ initialText = "/go" }: { initialText?: string }) {
  const [text, setText] = useState(initialText);
  const autocomplete = useAgentAutocomplete({
    serverId: "goal-test-host",
    agentId: "goal-test-agent",
    userInput: text,
    cursorIndex: Math.min(3, text.length),
    setUserInput: setText,
    onProviderSlashCommand: commit,
    planModeAvailable: true,
  });
  const keyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      autocomplete.onKeyPress({
        key: event.key,
        preventDefault: () => event.preventDefault(),
        input: { text, selection: { start: 3, end: 3 } },
      });
    },
    [autocomplete, text],
  );
  return (
    <>
      <textarea aria-label="Message" value={text} readOnly onKeyDown={keyDown} />
      <Autocomplete
        options={autocomplete.options}
        selectedIndex={autocomplete.selectedIndex}
        onSelect={autocomplete.onSelectOption}
      />
    </>
  );
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  commit.mockReset().mockReturnValue(true);
  queryClient = new QueryClient();
  queryClient.setQueryData(
    agentCommandsQueryKey({ serverId: "goal-test-host", agentId: "goal-test-agent" }),
    [
      {
        name: "goal",
        description: "Set, pause, resume, or clear the agent's goal",
        argumentHint: "[<objective>|pause|resume|clear]",
      },
    ],
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

function renderHarness(initialText?: string) {
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness initialText={initialText} />
      </QueryClientProvider>,
    ),
  );
}

it("commits /goal with Enter instead of inserting a literal slash command", async () => {
  renderHarness();
  const input = container.querySelector("textarea");
  if (!input) throw new Error("Message input not rendered");
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  );
  expect(commit).toHaveBeenCalledExactlyOnceWith("goal", "");
  expect(input.value).toBe("/go");
  expect(container.textContent?.match(/Set a goal to keep pursuing/g)).toHaveLength(1);
  expect(container.textContent).not.toContain("pause|resume|clear");
});

it("preserves the objective after a committed slash token", async () => {
  renderHarness("/go Finish the importer");
  const input = container.querySelector("textarea");
  if (!input) throw new Error("Message input not rendered");
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    ),
  );
  expect(commit).toHaveBeenCalledExactlyOnceWith("goal", "Finish the importer");
});

it("keeps ordinary command insertion when the composer declines goal entry", async () => {
  commit.mockReturnValue(false);
  renderHarness();
  const input = container.querySelector("textarea");
  if (!input) throw new Error("Message input not rendered");
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  );
  expect(input.value).toBe("/goal ");
});

it("commits /plan through the same composer mode path as /goal", async () => {
  renderHarness("/pl");
  const input = container.querySelector("textarea");
  if (!input) throw new Error("Message input not rendered");
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    ),
  );
  expect(commit).toHaveBeenCalledExactlyOnceWith("plan", "");
  expect(input.value).toBe("/pl");
  expect(container.textContent).toContain("Describe your task to generate a plan");
  expect(container.textContent).not.toContain("[on|off]");
});

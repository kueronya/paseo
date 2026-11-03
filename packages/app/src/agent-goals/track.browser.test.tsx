import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { AgentGoalAttachment, type AgentGoalAttachmentProps } from "./track";
import { AgentGoalEditor, type AgentGoalEditorProps } from "./editor";
import type { AgentGoal, AgentGoalUpdate } from "@getpaseo/protocol/agent-goals";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

function noop() {}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  queryClient = new QueryClient();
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

function renderGoal(
  goal: AgentGoal | null,
  client: AgentGoalAttachmentProps["client"],
  overrides: Partial<AgentGoalAttachmentProps> = {},
) {
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AgentGoalAttachment
          serverId="host"
          agentId="agent"
          goal={goal}
          canControl={client !== null}
          client={client}
          onEdit={noop}
          {...overrides}
        />
      </QueryClientProvider>,
    ),
  );
}

function renderEditor(props: AgentGoalEditorProps) {
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <AgentGoalEditor {...props} />
      </QueryClientProvider>,
    ),
  );
}

function find(testID: string): HTMLElement {
  const element = document.querySelector(`[data-testid="${testID}"]`);
  if (!(element instanceof HTMLElement)) throw new Error(`Missing ${testID}`);
  return element;
}

function editText(testID: string, text: string): void {
  const input = find(testID);
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (!setter) throw new Error("Input value setter is unavailable");
  setter.call(input, text);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
}

it("shows the goal, status and elapsed time directly beside composer controls", () => {
  const goal = { objective: "Finish the importer", status: "active", timeUsedSeconds: 28 };
  renderGoal(goal, null);
  expect(find("agent-goal-objective").textContent).toBe(goal.objective);
  expect(find("agent-goal-status").textContent).toBe("Pursuing goal");
  expect(find("agent-goal-elapsed").textContent).toBe(" · 28s");
  expect(document.querySelector('[data-testid="agent-goal-pause"]')).toBeNull();
  renderGoal({ ...goal, status: "paused", timeUsedSeconds: 75 }, null);
  expect(find("agent-goal-status").textContent).toBe("Paused");
  expect(find("agent-goal-elapsed").textContent).toBe(" · 1m 15s");
});

it("keeps unfamiliar provider statuses readable and leaves an empty goal out of the composer", () => {
  renderGoal({ objective: "Inspect", status: "waiting_for_review" }, null);
  expect(find("agent-goal-status").textContent).toBe("waiting_for_review");
  renderGoal(null, null);
  expect(container.textContent).toBe("");
});

it("provides direct pause, resume and edit actions, keeping offline actions visible and disabled", async () => {
  const goal = { objective: "Ship", status: "active" };
  const updates: AgentGoalUpdate[] = [];
  const onEdit = vi.fn();
  const client = {
    async setAgentGoal(_agentId: string, update: AgentGoalUpdate) {
      updates.push(update);
      return { ...goal, ...update };
    },
    async clearAgentGoal() {
      return;
    },
  };
  renderGoal(goal, client, { onEdit });
  await act(async () => find("agent-goal-pause").click());
  await expect.poll(() => updates).toEqual([{ status: "paused" }]);
  renderGoal({ ...goal, status: "paused" }, client, { onEdit });
  await act(async () => find("agent-goal-resume").click());
  await expect.poll(() => updates).toEqual([{ status: "paused" }, { status: "active" }]);
  await act(async () => find("agent-goal-edit").click());
  expect(onEdit).toHaveBeenCalledTimes(1);
  renderGoal(goal, client, { disabled: true });
  expect(find("agent-goal-pause").getAttribute("aria-disabled")).toBe("true");
  await act(async () => find("agent-goal-pause").click());
  expect(updates).toHaveLength(2);
});

it("prevents duplicate goal operations and keeps a failed operation visible for retry", async () => {
  const goal = { objective: "Ship", status: "active" };
  let rejectClear: (error: Error) => void = () => {
    throw new Error("Clear has not started");
  };
  const firstClear = new Promise<void>((_resolve, reject) => {
    rejectClear = reject;
  });
  let attempts = 0;
  const client = {
    async setAgentGoal() {
      return goal;
    },
    async clearAgentGoal() {
      attempts += 1;
      if (attempts === 1) return firstClear;
      return;
    },
  };
  renderGoal(goal, client);
  await act(async () => find("agent-goal-clear").click());
  expect(find("agent-goal-clear").getAttribute("aria-disabled")).toBe("true");
  expect(find("agent-goal-pending").getAttribute("role")).toBe("progressbar");
  await act(async () => find("agent-goal-clear").click());
  expect(attempts).toBe(1);
  await act(async () => rejectClear(new Error("Goal control failed")));
  await expect.poll(() => container.textContent).toContain("Goal control failed");
  expect(find("agent-goal-objective").textContent).toBe("Ship");
  await act(async () => find("agent-goal-clear").click());
  await expect.poll(() => attempts).toBe(2);
  await expect.poll(() => container.textContent).not.toContain("Goal control failed");
});

it("edits the goal in a seeded dialog, preserves a failed revision and saves it on retry", async () => {
  const goal = { objective: "Ship", status: "active", tokenBudget: 5000 };
  const updates: AgentGoalUpdate[] = [];
  const onOpenChange = vi.fn();
  const client = {
    async setAgentGoal(_agentId: string, update: AgentGoalUpdate) {
      updates.push(update);
      if (updates.length === 1) throw new Error("Disconnected. Retry when connected.");
      return { ...goal, ...update };
    },
    async clearAgentGoal() {
      return;
    },
  };
  const props = {
    serverId: "host",
    agentId: "agent",
    goal,
    client,
    canControl: true,
    open: true,
    onOpenChange,
  };
  renderEditor(props);
  expect(
    find("agent-goal-objective-input").getAttribute("value") ??
      find("agent-goal-objective-input").textContent,
  ).toBe("Ship");
  act(() => editText("agent-goal-objective-input", "Finish the release"));
  act(() => editText("agent-goal-budget-input", "8000"));
  await act(async () => find("agent-goal-save").click());
  await expect
    .poll(() => document.body.textContent)
    .toContain("Disconnected. Retry when connected.");
  expect(onOpenChange).not.toHaveBeenCalled();
  await act(async () => find("agent-goal-save").click());
  await expect.poll(() => onOpenChange.mock.calls).toEqual([[false]]);
  expect(updates).toEqual([
    { objective: "Finish the release", tokenBudget: 8000 },
    { objective: "Finish the release", tokenBudget: 8000 },
  ]);
  renderEditor({ ...props, open: false });
  renderEditor({ ...props, goal: null });
  expect(find("agent-goal-save").getAttribute("aria-disabled")).toBe("true");
});

it("fills the dialog footer with equal actions and keeps Save goal on one line", () => {
  const goal = { objective: "Ship", status: "active" };
  renderEditor({
    serverId: "host",
    agentId: "agent",
    goal,
    client: {
      async setAgentGoal() {
        return goal;
      },
      async clearAgentGoal() {},
    },
    canControl: true,
    open: true,
    onOpenChange: noop,
  });
  const save = find("agent-goal-save");
  const actions = save.parentElement;
  const footer = actions?.parentElement;
  if (!actions || !footer) throw new Error("Goal editor footer is missing");
  const footerStyle = getComputedStyle(footer);
  const availableWidth =
    footer.clientWidth -
    Number.parseFloat(footerStyle.paddingLeft) -
    Number.parseFloat(footerStyle.paddingRight);
  expect(Math.abs(actions.getBoundingClientRect().width - availableWidth)).toBeLessThan(1);

  const cancel = actions.querySelector('[role="button"]');
  if (!(cancel instanceof HTMLElement)) throw new Error("Cancel action is missing");
  expect(cancel.getBoundingClientRect().width).toBeCloseTo(save.getBoundingClientRect().width, 0);
  expect(save.getBoundingClientRect().height).toBe(44);
  const text = document.createTreeWalker(save, NodeFilter.SHOW_TEXT).nextNode();
  if (!text) throw new Error("Save goal label is missing");
  const range = document.createRange();
  range.selectNodeContents(text);
  expect(range.getClientRects().length).toBe(1);
});

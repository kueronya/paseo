import React, { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ComposerEditingSession } from "./editing-session";
import { ComposerModeControl, ComposerModeProvider, useComposerModes } from "./modes";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let session: ComposerEditingSession;
const setPlan = vi.fn<(enabled: boolean) => Promise<void>>();

function Harness() {
  const [planEnabled, setPlanEnabled] = useState(false);
  const [error, setError] = useState("");
  const modes = useComposerModes({
    session,
    provider: "codex",
    planEnabled,
    onError: setError,
    setPlanEnabled: async (enabled) => {
      await setPlan(enabled);
      setPlanEnabled(enabled);
    },
  });
  const selectGoal = useCallback(() => modes.select("goal"), [modes]);
  const selectPlan = useCallback(() => modes.select("plan"), [modes]);
  const externalPlan = useCallback(() => setPlanEnabled(true), []);
  return (
    <>
      <button type="button" onClick={selectGoal}>
        Commit goal
      </button>
      <button type="button" onClick={selectPlan}>
        Commit plan
      </button>
      <button type="button" onClick={externalPlan}>
        External plan
      </button>
      <ComposerModeProvider mode={modes.mode} select={modes.select} disabled={modes.isPending}>
        <span>Permissions</span>
        <ComposerModeControl />
      </ComposerModeProvider>
      <p role="alert">{error}</p>
    </>
  );
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  setPlan.mockReset().mockResolvedValue(undefined);
  session = new ComposerEditingSession();
  queryClient = new QueryClient();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});
function find(id: string) {
  const element = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!element) throw new Error(`Missing ${id}`);
  return element;
}
async function click(label: string) {
  const button = [...container.querySelectorAll<HTMLElement>("[role=button],button")].find(
    (el) => el.getAttribute("aria-label") === label || el.textContent === label,
  );
  if (!button) throw new Error(`Missing button ${label}`);
  await act(async () => button.click());
}
async function settledMode(kind: "goal" | "plan") {
  await expect
    .poll(() =>
      container
        .querySelector(`[data-testid="composer-${kind}-mode"]`)
        ?.getAttribute("aria-disabled"),
    )
    .not.toBe("true");
  expect(find(`composer-${kind}-mode`).textContent).toBe(kind === "goal" ? "Goal" : "Plan");
  expect(
    container.querySelectorAll(
      '[data-testid="composer-goal-mode"],[data-testid="composer-plan-mode"]',
    ),
  ).toHaveLength(1);
}

it("uses one slot for Plan and Goal, and clears either mode from its chip", async () => {
  expect(container.querySelector('[data-testid="agent-feature-plan_mode"]')).toBeNull();
  expect(container.querySelector('[data-testid="composer-plan-mode"]')).toBeNull();
  expect(container.querySelector('[data-testid="composer-goal-mode"]')).toBeNull();
  await click("Commit plan");
  await settledMode("plan");
  expect(setPlan).toHaveBeenLastCalledWith(true);
  await click("Clear plan");
  await expect.poll(() => session.getMode()).toBeNull();
  await expect.poll(() => queryClient.isMutating()).toBe(0);
  expect(container.querySelector('[data-testid="agent-feature-plan_mode"]')).toBeNull();
  expect(container.querySelector('[data-testid="composer-plan-mode"]')).toBeNull();
  expect(setPlan).toHaveBeenLastCalledWith(false);
  await click("Commit goal");
  await settledMode("goal");
  expect(find("composer-goal-mode").previousElementSibling?.textContent).toBe("Permissions");
  await click("Clear goal");
  await expect.poll(() => session.getMode()).toBeNull();
  expect(container.querySelector('[data-testid="composer-goal-mode"]')).toBeNull();
});

it("switches between the two committed modes and disables provider planning for Goal", async () => {
  await click("Commit goal");
  await settledMode("goal");
  await click("Commit plan");
  await settledMode("plan");
  await click("Commit goal");
  await settledMode("goal");
  expect(setPlan.mock.calls).toEqual([[true], [false]]);
});

it("retains Plan and reports an error when disabling provider planning fails", async () => {
  await click("Commit plan");
  await settledMode("plan");
  setPlan.mockRejectedValueOnce(new Error("Host disconnected"));
  await click("Commit goal");
  await settledMode("plan");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Host disconnected");
});

it("locks the chip until a mode transition is acknowledged", async () => {
  let acknowledge: (() => void) | undefined;
  setPlan.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        acknowledge = resolve;
      }),
  );
  await click("Commit plan");
  expect(find("composer-plan-mode").getAttribute("aria-disabled")).toBe("true");
  await click("Clear plan");
  expect(session.getMode()?.kind).toBe("plan");
  await act(async () => acknowledge?.());
  await settledMode("plan");
});

it("leaves Goal when planning is selected outside the composer", async () => {
  await click("Commit goal");
  await settledMode("goal");
  await click("External plan");
  await settledMode("plan");
});

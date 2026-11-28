import React, { act, useCallback, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { I18nextProvider } from "react-i18next";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ToastViewport, useToastHost, type ToastApi } from "@/components/toast-host";
import { ToastProvider, useToast, WorkspaceToastScope } from "@/contexts/toast-context";
import { i18n } from "@/i18n/i18next";
import { queryClient } from "@/data/query-client";
import { useCheckoutGitActionsStore } from "@/git/actions-store";
import { MergeConflictAlert, useMergeConflictToast } from "@/git/merge-conflict-feedback";
import { getOverlayRoot } from "@/lib/overlay-root";
import { useSessionStore } from "@/stores/session-store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.useRealTimers();
});

function mountToastHost(
  placement: "sidebar" | "app-shell" = "sidebar",
  children?: ReactNode,
): ToastApi {
  let api: ToastApi | null = null;
  function Host() {
    const host = useToastHost();
    api = host.api;
    return (
      <>
        {children}
        <ToastViewport toast={host.toast} onDismiss={host.dismiss} placement={placement} />
      </>
    );
  }
  mount(<Host />);
  if (!api) throw new Error("The toast host did not render");
  return api;
}

function mount(children: ReactNode) {
  container = document.createElement("div");
  getOverlayRoot().before(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      <I18nextProvider i18n={i18n}>
        <SafeAreaProvider>{children}</SafeAreaProvider>
      </I18nextProvider>,
    ),
  );
}

function shownMessage(): string | null {
  return document.querySelector('[data-testid="app-toast-message"]')?.textContent ?? null;
}

function mountMergeWorkspace({
  method,
  changesAlreadyOpen,
  baseRef = "dev",
}: {
  method: "mergeBranch" | "mergeFromBase";
  changesAlreadyOpen: boolean;
  baseRef?: string;
}) {
  const serverId = "merge-conflict-host";
  const workspaceId = `merge-conflict-${method}`;
  const workspaceKey = `${serverId}:${workspaceId}`;
  const failMerge = async () => ({
    error: { code: "MERGE_CONFLICT", message: "Merge conflict" },
  });
  const client = {
    checkoutMerge: failMerge,
    checkoutMergeFromBase: failMerge,
  };
  const sessions = useSessionStore.getState().sessions;
  useSessionStore.setState({
    sessions: { ...sessions, [serverId]: { client } as unknown as (typeof sessions)[string] },
  });
  function Workspace() {
    const reportConflict = useMergeConflictToast(workspaceKey);
    const startMerge = useCallback(() => {
      const runMerge = useCheckoutGitActionsStore.getState()[method];
      void runMerge({ serverId, cwd: "/repo/feature", baseRef, workspaceKey }).catch(
        reportConflict,
      );
    }, [reportConflict]);
    const layout = useWorkspaceLayoutStore((state) => state.layoutByWorkspace[workspaceKey]);
    const changesOpen =
      changesAlreadyOpen ||
      Boolean(
        layout && collectAllTabs(layout.root).some((tab) => tab.target.kind === "working_diff"),
      );
    return (
      <>
        <button type="button" onClick={startMerge}>
          Merge locally
        </button>
        <section hidden={!changesOpen}>
          <MergeConflictAlert serverId={serverId} workspaceId={workspaceId} active={changesOpen} />
        </section>
      </>
    );
  }
  mount(
    <QueryClientProvider client={queryClient}>
      <ToastProvider workspaceKey={workspaceKey}>
        <WorkspaceToastScope workspaceKey={workspaceKey}>
          <Workspace />
        </WorkspaceToastScope>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return () => {
    useSessionStore.setState({ sessions });
    useWorkspaceLayoutStore.getState().purgeWorkspace(workspaceKey);
  };
}

describe("ToastViewport", () => {
  it("keeps the merge-conflict toast while Changes is hidden and shows recovery when opened", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    onTestFinished(
      mountMergeWorkspace({
        method: "mergeBranch",
        changesAlreadyOpen: false,
        baseRef: "refs/remotes/origin/dev",
      }),
    );
    await act(() => page.getByRole("button", { name: "Merge locally" }).click());
    const toast = page.getByTestId("app-toast");
    const alert = page.getByTestId("changes-merge-conflict");
    await expect.element(alert).toBeInTheDocument();
    await expect.element(alert).not.toBeVisible();
    await expect.element(toast.getByText("Merge blocked by conflicts")).toBeVisible();
    act(() => vi.advanceTimersByTime(30_000));
    await act(() => toast.getByRole("button", { name: "Open Changes" }).click());
    await expect
      .element(alert.getByText(/Check the working trees for dev and this workspace/))
      .toBeVisible();
    await expect.element(toast).not.toBeInTheDocument();
    await act(() => alert.getByRole("button", { name: "Dismiss" }).click());
    await expect.element(alert).not.toBeInTheDocument();
  });

  it.for([
    { baseRef: "dev", recovery: /use origin\/dev if it has more new commits/ },
    {
      baseRef: "refs/remotes/upstream/dev",
      recovery: /merge refs\/remotes\/upstream\/dev into this branch/,
    },
  ])(
    "shows update recovery for $baseRef in an already open Changes pane",
    async ({ baseRef, recovery }, { onTestFinished }) => {
      onTestFinished(
        mountMergeWorkspace({ method: "mergeFromBase", changesAlreadyOpen: true, baseRef }),
      );
      await act(() => page.getByRole("button", { name: "Merge locally" }).click());
      const alert = page.getByTestId("changes-merge-conflict");
      await expect.element(alert.getByText(recovery)).toBeVisible();
      await expect.element(page.getByTestId("app-toast")).not.toBeInTheDocument();
      await act(() => alert.getByRole("button", { name: "Dismiss" }).click());
    },
  );

  it("shows a delayed error only in the workspace where the action started", async () => {
    const merge = Promise.withResolvers<string>();
    function MergeAction() {
      const toast = useToast();
      const startMerge = useCallback(() => void merge.promise.then(toast.error), [toast]);
      return (
        <button type="button" onClick={startMerge}>
          Merge branch
        </button>
      );
    }
    function WorkspaceSwitcher() {
      const [workspaceKey, setWorkspaceKey] = useState("host:one");
      const switchToOne = useCallback(() => setWorkspaceKey("host:one"), []);
      const switchToTwo = useCallback(() => setWorkspaceKey("host:two"), []);
      return (
        <ToastProvider workspaceKey={workspaceKey}>
          <button type="button" onClick={switchToOne}>
            Workspace one
          </button>
          <button type="button" onClick={switchToTwo}>
            Workspace two
          </button>
          {workspaceKey === "host:one" ? (
            <WorkspaceToastScope workspaceKey={workspaceKey}>
              <MergeAction />
            </WorkspaceToastScope>
          ) : null}
        </ToastProvider>
      );
    }
    mount(<WorkspaceSwitcher />);
    const error = page.getByText("Merge conflict in workspace one");
    await act(() => page.getByRole("button", { name: "Merge branch" }).click());
    await act(() => page.getByRole("button", { name: "Workspace two" }).click());
    await act(async () => merge.resolve("Merge conflict in workspace one"));
    expect(error.query()).toBeNull();

    await act(() => page.getByRole("button", { name: "Workspace one" }).click());
    await expect.element(error).toBeVisible();
    await act(() => page.getByRole("button", { name: "Workspace two" }).click());
    await expect.element(error).not.toBeInTheDocument();
  });

  it("keeps a Git error visible until the user dismisses it with the keyboard", async () => {
    vi.useFakeTimers();
    const toast = mountToastHost("app-shell", <button type="button">Keyboard start</button>);
    const message = "Merge conflict while merging feature into dev";
    act(() => toast.error(message));
    act(() => vi.advanceTimersByTime(30_000));

    await expect.element(page.getByText(message)).toBeVisible();
    const dismiss = page.getByRole("button", { name: "Dismiss", exact: true });
    await act(() => page.getByRole("button", { name: "Keyboard start" }).click());
    await act(() => userEvent.keyboard("{Tab}"));
    expect(document.activeElement).toBe(dismiss.element());
    await act(() => userEvent.keyboard("{Enter}"));
    await expect.element(page.getByText(message)).not.toBeInTheDocument();
  });

  it("dismisses a script error when the user clicks the dismiss button", async () => {
    const toast = mountToastHost("app-shell");
    const message = "Could not start the workspace script";
    const onDismiss = vi.fn();
    act(() => {
      toast.show(message, { variant: "error", onDismiss });
    });
    await act(() => page.getByRole("button", { name: "Dismiss", exact: true }).click());
    await expect.element(page.getByText(message)).not.toBeInTheDocument();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("gives warnings eight seconds and pauses the timer during hover or focus", async () => {
    vi.useFakeTimers();
    const toast = mountToastHost();
    const onDismiss = vi.fn();
    const shownAt = Date.now();
    act(() => {
      toast.show("Check the provider configuration", { variant: "warning", onDismiss });
    });
    const button = page.getByRole("button", { name: "Dismiss", exact: true });
    await expect.element(button).toBeVisible();
    const dismiss = button.element();
    if (!(dismiss instanceof HTMLElement)) throw new Error("The dismiss button is not focusable");

    act(() => vi.advanceTimersByTime(7000 - (Date.now() - shownAt)));
    act(() => {
      dismiss.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      vi.advanceTimersByTime(1000);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      dismiss.focus();
      dismiss.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
      vi.advanceTimersByTime(1000);
    });
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      dismiss.blur();
      vi.advanceTimersByTime(999);
    });
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledOnce();
    await expect
      .element(page.getByText("Check the provider configuration"))
      .not.toBeInTheDocument();
  });

  it("keeps a new toast when the toast it replaced times out before the next render", () => {
    vi.useFakeTimers();
    const toast = mountToastHost();
    act(() => {
      toast.show("Installed review");
    });
    act(() => {
      vi.advanceTimersByTime(2199);
    });

    // The new toast is in state, but React has not rendered it, so the old toast's timer is
    // still scheduled when it expires.
    act(() => {
      toast.show("Reloaded review");
      vi.advanceTimersByTime(1);
    });

    expect(shownMessage()).toBe("Reloaded review");
    act(() => {
      vi.advanceTimersByTime(2199);
    });
    expect(shownMessage()).toBe("Reloaded review");
  });
});

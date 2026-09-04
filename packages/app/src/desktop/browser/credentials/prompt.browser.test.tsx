import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { useBrowserCredentialPromptStore } from "./model";
import { BrowserCredentialPromptBar } from "./prompt";

const toast = vi.hoisted(() => ({
  show: vi.fn(),
  copied: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/contexts/toast-context", () => ({
  useToast: () => toast,
}));

interface MountedPrompt {
  root: Root;
  container: HTMLDivElement;
}

const mountedPrompts: MountedPrompt[] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function buttonWithText(container: HTMLElement, text: string): HTMLElement {
  const button = Array.from(container.querySelectorAll<HTMLElement>('[role="button"]')).find(
    (candidate) => candidate.textContent === text,
  );
  if (!button) {
    throw new Error(`Button ${text} did not render`);
  }
  return button;
}

function mountPrompt(): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <BrowserCredentialPromptBar browserId="browser-1" />
      </I18nextProvider>,
    );
  });
  mountedPrompts.push({ root, container });
  return container;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  useBrowserCredentialPromptStore.setState({ promptsByBrowserId: {} });
});

afterEach(() => {
  for (const mounted of mountedPrompts.splice(0)) {
    act(() => mounted.root.unmount());
    mounted.container.remove();
  }
  delete window.paseoDesktop;
  vi.restoreAllMocks();
});

describe("browser credential prompt", () => {
  it("keeps a failed save visible and retryable, then clears it after success", async () => {
    const firstSave = deferred<boolean>();
    const respondToSave = vi
      .fn()
      .mockImplementationOnce(() => firstSave.promise)
      .mockResolvedValueOnce(true);
    window.paseoDesktop = {
      browser: {
        credentials: {
          fillOffer: vi.fn(),
          respondToSave,
          dismiss: vi.fn(),
          list: vi.fn(),
          remove: vi.fn(),
        },
      },
    };
    useBrowserCredentialPromptStore.getState().show({
      type: "save",
      requestId: "request-1",
      browserId: "browser-1",
      username: "maya@example.com",
      scopeLabel: "example.com",
      path: "/login",
      isUpdate: false,
    });
    const container = mountPrompt();

    act(() => buttonWithText(container, "Save").click());

    expect(respondToSave).toHaveBeenCalledWith({ requestId: "request-1", save: true });
    act(() => buttonWithText(container, "Save").click());
    expect(respondToSave).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstSave.resolve(false);
      await firstSave.promise;
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't save credentials",
    );
    expect(container.querySelector('[data-testid="browser-credential-prompt"]')).not.toBeNull();

    await act(async () => {
      buttonWithText(container, "Save").click();
      await Promise.resolve();
    });

    expect(respondToSave).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[data-testid="browser-credential-prompt"]')).toBeNull();
    expect(toast.show).toHaveBeenCalledWith("Credentials saved", { variant: "success" });
  });
});

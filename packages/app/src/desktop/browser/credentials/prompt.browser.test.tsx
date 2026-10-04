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
  const button = Array.from(
    container.querySelectorAll<HTMLElement>('[role="button"], [data-menu-item="true"]'),
  ).find((candidate) => candidate.textContent === text);
  if (!button) {
    throw new Error(`Button ${text} did not render`);
  }
  return button;
}

function mountPrompt(visible = true): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <BrowserCredentialPromptBar browserId="browser-1" visible={visible} />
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
  document.querySelector('[data-paseo-browser-id="browser-1"]')?.remove();
  document.getElementById("credential-focused-input")?.remove();
  vi.restoreAllMocks();
});

describe("browser credential prompt", () => {
  it("shows accounts beside the focused field without stealing focus and keeps failed fills retryable", async () => {
    const webview = document.createElement("div");
    webview.setAttribute("data-paseo-browser-id", "browser-1");
    Object.assign(webview.style, {
      position: "fixed",
      left: "40px",
      top: "60px",
      width: "800px",
      height: "600px",
    });
    document.body.appendChild(webview);
    const input = document.createElement("input");
    input.id = "credential-focused-input";
    input.placeholder = "Username";
    Object.assign(input.style, {
      position: "absolute",
      left: "24px",
      top: "80px",
      width: "260px",
      height: "36px",
      boxSizing: "border-box",
    });
    webview.appendChild(input);
    input.focus();
    const firstFill = deferred<boolean>();
    const fillOffer = vi
      .fn()
      .mockImplementationOnce(() => firstFill.promise)
      .mockResolvedValueOnce(true);
    window.paseoDesktop = {
      browser: {
        credentials: {
          assignProject: vi.fn(),
          fillOffer,
          respondToSave: vi.fn(),
          dismiss: vi.fn().mockResolvedValue(true),
          list: vi.fn(),
          remove: vi.fn(),
        },
      },
    };
    useBrowserCredentialPromptStore.getState().show({
      type: "offer",
      offerId: "offer-1",
      browserId: "browser-1",
      scopeLabel: "example.com",
      path: "/login",
      anchor: { x: 24, y: 80, width: 260, height: 36, viewportWidth: 800, viewportHeight: 600 },
      accounts: [{ credentialId: "account-1", username: "maya@example.com" }],
    });
    mountPrompt();
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-testid="browser-credential-suggestions"]'),
      ).not.toBeNull(),
    );
    await vi.waitFor(() => {
      const rect = document
        .querySelector('[data-testid="browser-credential-suggestions"]')!
        .getBoundingClientRect();
      expect(rect.left).toBeCloseTo(64, 0);
      expect(rect.top).toBeCloseTo(180, 0);
    });
    expect(document.activeElement).toBe(input);
    expect(fillOffer).not.toHaveBeenCalled();
    act(() => buttonWithText(document.body, "maya@example.com").click());
    expect(fillOffer).toHaveBeenCalledWith({ offerId: "offer-1", credentialId: "account-1" });
    act(() => buttonWithText(document.body, "maya@example.com").click());
    expect(fillOffer).toHaveBeenCalledTimes(1);
    await act(async () => {
      firstFill.resolve(false);
      await firstFill.promise;
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't fill saved credentials",
    );
    await act(async () => {
      buttonWithText(document.body, "maya@example.com").click();
      await Promise.resolve();
    });
    expect(fillOffer).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-testid="browser-credential-suggestions"]')).toBeNull();
  });

  it("does not show a field picker for a hidden browser pane", () => {
    useBrowserCredentialPromptStore.getState().show({
      type: "offer",
      offerId: "offer-1",
      browserId: "browser-1",
      scopeLabel: "example.com",
      path: "/login",
      anchor: { x: 24, y: 80, width: 260, height: 36, viewportWidth: 800, viewportHeight: 600 },
      accounts: [{ credentialId: "account-1", username: "maya@example.com" }],
    });
    mountPrompt(false);
    expect(document.querySelector('[data-testid="browser-credential-suggestions"]')).toBeNull();
  });

  it("dismisses suggestions when clicking outside and allows a fresh offer to reopen", async () => {
    const webview = document.createElement("div");
    webview.setAttribute("data-paseo-browser-id", "browser-1");
    Object.assign(webview.style, { width: "800px", height: "600px" });
    document.body.appendChild(webview);
    const dismiss = vi.fn().mockResolvedValue(true);
    window.paseoDesktop = {
      browser: {
        credentials: {
          assignProject: vi.fn(),
          dismiss,
          fillOffer: vi.fn(),
          respondToSave: vi.fn(),
          list: vi.fn(),
          remove: vi.fn(),
        },
      },
    };
    const offer = {
      type: "offer" as const,
      offerId: "offer-1",
      browserId: "browser-1",
      scopeLabel: "example.com",
      path: "/login",
      anchor: { x: 24, y: 80, width: 260, height: 36, viewportWidth: 800, viewportHeight: 600 },
      accounts: [{ credentialId: "account-1", username: "maya@example.com" }],
    };
    useBrowserCredentialPromptStore.getState().show(offer);
    mountPrompt();
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    expect(dismiss).toHaveBeenCalledWith({ offerId: "offer-1" });
    expect(document.querySelector('[data-testid="browser-credential-suggestions"]')).toBeNull();
    act(() => useBrowserCredentialPromptStore.getState().show({ ...offer, offerId: "offer-2" }));
    expect(document.querySelector('[data-testid="browser-credential-suggestions"]')).not.toBeNull();
  });

  it("keeps a failed save visible and retryable, then clears it after success", async () => {
    const firstSave = deferred<boolean>();
    const respondToSave = vi
      .fn()
      .mockImplementationOnce(() => firstSave.promise)
      .mockResolvedValueOnce(true);
    window.paseoDesktop = {
      browser: {
        credentials: {
          assignProject: vi.fn(),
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

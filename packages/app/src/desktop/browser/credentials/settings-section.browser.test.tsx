import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { BrowserCredentialsSection } from "./settings-section";

const toast = vi.hoisted(() => ({
  show: vi.fn(),
  copied: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/contexts/toast-context", () => ({
  useToast: () => toast,
}));

interface MountedSection {
  root: Root;
  container: HTMLDivElement;
}

const mountedSections: MountedSection[] = [];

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

async function mountSection(): Promise<HTMLDivElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <BrowserCredentialsSection />
      </I18nextProvider>,
    );
    await Promise.resolve();
  });
  mountedSections.push({ root, container });
  return container;
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
});

afterEach(() => {
  for (const mounted of mountedSections.splice(0)) {
    act(() => mounted.root.unmount());
    mounted.container.remove();
  }
  delete window.paseoDesktop;
  vi.restoreAllMocks();
});

describe("saved browser credentials settings", () => {
  it("keeps a failed removal retryable and removes the row after success", async () => {
    const firstRemoval = deferred<boolean>();
    const remove = vi
      .fn()
      .mockImplementationOnce(() => firstRemoval.promise)
      .mockResolvedValueOnce(true);
    window.paseoDesktop = {
      dialog: { ask: vi.fn().mockResolvedValue(true) },
      browser: {
        credentials: {
          fillOffer: vi.fn(),
          respondToSave: vi.fn(),
          dismiss: vi.fn(),
          list: vi.fn().mockResolvedValue({
            available: true,
            reason: null,
            credentials: [
              {
                id: "credential-1",
                scope: {
                  kind: "origin",
                  key: "https://example.com",
                  label: "example.com",
                  path: "/login",
                },
                username: "maya@example.com",
                createdAt: "2026-09-04T08:00:00.000Z",
                updatedAt: "2026-09-04T08:00:00.000Z",
                lastUsedAt: null,
              },
            ],
          }),
          remove,
        },
      },
    };
    const container = await mountSection();

    expect(container.textContent).toContain("maya@example.com");
    await act(async () => {
      buttonWithText(container, "Remove").click();
      await Promise.resolve();
    });
    buttonWithText(container, "Remove").click();
    expect(remove).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstRemoval.resolve(false);
      await firstRemoval.promise;
    });

    expect(container.textContent).toContain("maya@example.com");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Couldn't remove saved credentials",
    );

    await act(async () => {
      buttonWithText(container, "Remove").click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(remove).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain("maya@example.com");
    expect(container.textContent).toContain("No saved credentials");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(toast.show).toHaveBeenCalledWith("Saved credentials removed", {
      variant: "success",
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  initialBrowserCredentialActionState,
  readBrowserCredentialPrompt,
  readBrowserCredentialRendererEvent,
  reduceBrowserCredentialAction,
} from "./model";

describe("browser credential renderer events", () => {
  it("keeps a valid field anchor and rejects non-finite coordinates", () => {
    const offer = {
      type: "offer",
      offerId: "offer-1",
      browserId: "browser-1",
      scopeLabel: "example.com",
      path: "/login",
      accounts: [{ credentialId: "credential-1", username: "admin" }],
      anchor: { x: 12, y: 40, width: 200, height: 32, viewportWidth: 800, viewportHeight: 600 },
    };
    expect(readBrowserCredentialPrompt(offer)).toEqual(offer);
    expect(
      readBrowserCredentialPrompt({ ...offer, anchor: { ...offer.anchor, x: Infinity } }),
    ).toBeNull();
    expect(
      readBrowserCredentialPrompt({ ...offer, anchor: { ...offer.anchor, viewportWidth: 0 } }),
    ).toBeNull();
  });

  it("accepts account metadata without a secret", () => {
    expect(
      readBrowserCredentialPrompt({
        type: "offer",
        offerId: "offer-1",
        browserId: "browser-1",
        scopeLabel: "Project · web",
        path: "/admin",
        accounts: [{ credentialId: "credential-1", username: "admin" }],
      }),
    ).toEqual({
      type: "offer",
      offerId: "offer-1",
      browserId: "browser-1",
      scopeLabel: "Project · web",
      path: "/admin",
      accounts: [{ credentialId: "credential-1", username: "admin" }],
    });
  });

  it("rejects malformed scopes and empty account offers", () => {
    expect(
      readBrowserCredentialPrompt({
        type: "offer",
        offerId: "offer-1",
        browserId: "browser-1",
        scopeLabel: "Project · web",
        path: "admin",
        accounts: [{ credentialId: "credential-1", username: "admin" }],
      }),
    ).toBeNull();
    expect(
      readBrowserCredentialPrompt({
        type: "offer",
        offerId: "offer-1",
        browserId: "browser-1",
        scopeLabel: "Project · web",
        path: "/admin",
        accounts: [],
      }),
    ).toBeNull();
  });

  it("accepts a prompt invalidation without requiring prompt presentation fields", () => {
    expect(
      readBrowserCredentialRendererEvent({
        type: "clear",
        browserId: "browser-1",
        promptId: "offer-1",
      }),
    ).toEqual({ type: "clear", browserId: "browser-1", promptId: "offer-1" });
  });
});

describe("browser credential prompt actions", () => {
  it("keeps a failed action visible until the user retries", () => {
    const pending = reduceBrowserCredentialAction(initialBrowserCredentialActionState, {
      type: "started",
      promptId: "offer-1",
      actionId: "dismiss",
    });
    const failed = reduceBrowserCredentialAction(pending, {
      type: "failed",
      promptId: "offer-1",
      message: "Couldn't dismiss the credential prompt",
    });

    expect(failed).toEqual({
      status: "error",
      promptId: "offer-1",
      message: "Couldn't dismiss the credential prompt",
    });
    expect(
      reduceBrowserCredentialAction(failed, {
        type: "started",
        promptId: "offer-1",
        actionId: "dismiss",
      }),
    ).toEqual({ status: "pending", promptId: "offer-1", actionId: "dismiss" });
  });
});

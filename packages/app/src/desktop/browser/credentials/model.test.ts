import { describe, expect, it } from "vitest";
import {
  initialBrowserCredentialActionState,
  readBrowserCredentialPrompt,
  readBrowserCredentialRendererEvent,
  reduceBrowserCredentialAction,
} from "./model";

describe("browser credential renderer events", () => {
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

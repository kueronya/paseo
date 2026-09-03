import { describe, expect, it } from "vitest";
import { reduceBrowserCredentials, type BrowserCredentialsState } from "./settings-model";

describe("browser credential settings state", () => {
  it("returns a failed load to loading when the user retries", () => {
    const failed: BrowserCredentialsState = { status: "error" };

    expect(reduceBrowserCredentials(failed, { type: "loadStarted" })).toEqual({
      status: "loading",
    });
  });
});

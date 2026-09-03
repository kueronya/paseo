import type { DesktopBrowserCredentialListResult } from "@/desktop/host";

export type BrowserCredentialsState =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      result: DesktopBrowserCredentialListResult;
      removingId: string | null;
    };

export type BrowserCredentialsAction =
  | { type: "loadStarted" }
  | { type: "loaded"; result: DesktopBrowserCredentialListResult }
  | { type: "failed" }
  | { type: "removeStarted"; id: string }
  | { type: "removeFinished"; id: string; removed: boolean };

export function reduceBrowserCredentials(
  state: BrowserCredentialsState,
  action: BrowserCredentialsAction,
): BrowserCredentialsState {
  switch (action.type) {
    case "loadStarted":
      return { status: "loading" };
    case "loaded":
      return { status: "ready", result: action.result, removingId: null };
    case "failed":
      return { status: "error" };
    case "removeStarted":
      return state.status === "ready" ? { ...state, removingId: action.id } : state;
    case "removeFinished":
      if (state.status !== "ready") {
        return state;
      }
      return {
        ...state,
        removingId: null,
        result: action.removed
          ? {
              ...state.result,
              credentials: state.result.credentials.filter((entry) => entry.id !== action.id),
            }
          : state.result,
      };
  }
}

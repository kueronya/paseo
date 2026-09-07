import type { DesktopBrowserCredentialListResult } from "@/desktop/host";

export type BrowserCredentialRemovalStatus = "pending" | "error";

export type BrowserCredentialsState =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      result: DesktopBrowserCredentialListResult;
      removalsById: Record<string, BrowserCredentialRemovalStatus | undefined>;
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
      return { status: "ready", result: action.result, removalsById: {} };
    case "failed":
      return { status: "error" };
    case "removeStarted":
      return state.status === "ready"
        ? { ...state, removalsById: { ...state.removalsById, [action.id]: "pending" } }
        : state;
    case "removeFinished": {
      if (state.status !== "ready") {
        return state;
      }
      const removalsById = { ...state.removalsById };
      if (action.removed) {
        delete removalsById[action.id];
      } else {
        removalsById[action.id] = "error";
      }
      return {
        ...state,
        removalsById,
        result: action.removed
          ? {
              ...state.result,
              credentials: state.result.credentials.filter((entry) => entry.id !== action.id),
            }
          : state.result,
      };
    }
  }
}

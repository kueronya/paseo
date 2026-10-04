import type { DesktopBrowserCredentialListResult, DesktopBrowserProject } from "@/desktop/host";

export interface BrowserCredentialActionStatus {
  kind: "remove" | "assign";
  status: "pending" | "error";
}

export type BrowserCredentialsState =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      result: DesktopBrowserCredentialListResult;
      actionsById: Record<string, BrowserCredentialActionStatus | undefined>;
    };

export type BrowserCredentialsAction =
  | { type: "loadStarted" }
  | { type: "loaded"; result: DesktopBrowserCredentialListResult }
  | { type: "failed" }
  | { type: "actionStarted"; id: string; kind: "remove" | "assign" }
  | { type: "removeFinished"; id: string; removed: boolean }
  | { type: "assignFinished"; id: string; assigned: boolean; project: DesktopBrowserProject };

export function reduceBrowserCredentials(
  state: BrowserCredentialsState,
  action: BrowserCredentialsAction,
): BrowserCredentialsState {
  switch (action.type) {
    case "loadStarted":
      return { status: "loading" };
    case "loaded":
      return { status: "ready", result: action.result, actionsById: {} };
    case "failed":
      return { status: "error" };
    case "actionStarted":
      return state.status === "ready"
        ? {
            ...state,
            actionsById: {
              ...state.actionsById,
              [action.id]: { kind: action.kind, status: "pending" },
            },
          }
        : state;
    case "removeFinished": {
      if (state.status !== "ready") {
        return state;
      }
      const actionsById = { ...state.actionsById };
      if (action.removed) {
        delete actionsById[action.id];
      } else {
        actionsById[action.id] = { kind: "remove", status: "error" };
      }
      return {
        ...state,
        actionsById,
        result: action.removed
          ? {
              ...state.result,
              credentials: state.result.credentials.filter((entry) => entry.id !== action.id),
              unassigned: state.result.unassigned.filter((entry) => entry.id !== action.id),
            }
          : state.result,
      };
    }
    case "assignFinished": {
      if (state.status !== "ready") return state;
      const actionsById = { ...state.actionsById };
      if (!action.assigned) {
        actionsById[action.id] = { kind: "assign", status: "error" };
        return { ...state, actionsById };
      }
      delete actionsById[action.id];
      const credential = state.result.unassigned.find((entry) => entry.id === action.id);
      return {
        ...state,
        actionsById,
        result: {
          ...state.result,
          unassigned: state.result.unassigned.filter((entry) => entry.id !== action.id),
          credentials: credential
            ? [
                ...state.result.credentials,
                {
                  ...credential,
                  scope: { ...credential.scope, project: action.project },
                },
              ]
            : state.result.credentials,
        },
      };
    }
  }
}

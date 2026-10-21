import { useEffect } from "react";
import { create } from "zustand";

type CloseTab = (tabId: string) => Promise<void>;
interface WorkspaceTabCloseActions {
  byWorkspace: Record<string, CloseTab>;
}

const useCloseActions = create<WorkspaceTabCloseActions>(() => ({ byWorkspace: {} }));

/** Sidebar tabs dispatch through the workspace's existing guarded close and resource cleanup. */
export function useRegisterWorkspaceTabClose(workspaceKey: string | null, close: CloseTab): void {
  useEffect(() => {
    if (!workspaceKey) return;
    useCloseActions.setState((state) => ({
      byWorkspace: { ...state.byWorkspace, [workspaceKey]: close },
    }));
    return () => {
      useCloseActions.setState((state) => {
        if (state.byWorkspace[workspaceKey] !== close) return state;
        const byWorkspace = { ...state.byWorkspace };
        delete byWorkspace[workspaceKey];
        return { byWorkspace };
      });
    };
  }, [workspaceKey, close]);
}

export function useWorkspaceTabClose(workspaceKey: string): CloseTab | undefined {
  return useCloseActions((state) => state.byWorkspace[workspaceKey]);
}

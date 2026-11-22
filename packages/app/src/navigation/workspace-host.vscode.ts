import { post } from "@/vscode/bridge";
import { checkpointDrafts } from "@/vscode/drafts";
import {
  parseHostWorkspaceRouteFromPathname,
  getHostWorkspaceOpenParamFromPathname,
} from "@/utils/host-routes";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { collectAllTabs, findPaneById } from "@/stores/workspace-layout-actions";
import { useWorkspaceDraftSubmissionStore } from "@/stores/workspace-draft-submission-store";

export function navigateInWorkspaceHost(route: string): boolean {
  const workspace = parseHostWorkspaceRouteFromPathname(route);
  if (!workspace) return false;
  const open = getHostWorkspaceOpenParamFromPathname(route);
  const layout =
    useWorkspaceLayoutStore.getState().layoutByWorkspace[
      `${workspace.serverId}:${workspace.workspaceId}`
    ];
  const focusedId = layout?.focusedPaneId
    ? findPaneById(layout.root, layout.focusedPaneId)?.focusedTabId
    : null;
  const target = layout
    ? collectAllTabs(layout.root).find((tab) => tab.tabId === focusedId)?.target
    : null;
  let agentId: string | undefined;
  if (open?.startsWith("agent:")) agentId = open.slice(6);
  else if (target?.kind === "agent") agentId = target.agentId;
  // NewWorkspaceScreen navigates as soon as the directory exists. Keep its
  // creation request alive until the agent is ready before opening its VS Code window.
  const creation =
    target?.kind === "draft"
      ? useWorkspaceDraftSubmissionStore.getState().pendingByDraftId[target.draftId]?.agentCreation
      : undefined;
  void (async () => {
    if (creation) agentId = (await creation.result).id;
    await checkpointDrafts();
    post({ type: "embedded.navigate", ...workspace, agentId });
  })().catch((error) => post({ type: "embedded.notice", message: String(error) }));
  return true;
}

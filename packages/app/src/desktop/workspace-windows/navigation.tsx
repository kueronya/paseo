import { useEffect } from "react";
import { getDesktopHost } from "@/desktop/host";
import { navigateToHostWorkspaceRoute } from "@/navigation/workspace-route-navigation";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";

export function WorkspaceWindowNavigation() {
  useEffect(() => {
    const bridge = getDesktopHost()?.workspaceWindows;
    if (!bridge) return;
    return bridge.onWorkspace(({ serverId, workspaceId }) => {
      navigateToHostWorkspaceRoute(buildHostWorkspaceRoute(serverId, workspaceId));
    });
  }, []);
  return null;
}

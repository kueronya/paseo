import { createContext, useContext } from "react";
import { router, type Href } from "expo-router";
import {
  navigateToWorkspace,
  useActiveWorkspaceSelection,
  type ActiveWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { buildNewWorkspaceRoute, buildProjectSettingsRoute } from "@/utils/host-routes";

export interface SidebarNavigation {
  selection: ActiveWorkspaceSelection | null;
  openWorkspace(selection: ActiveWorkspaceSelection): void;
  createWorkspace(options: Parameters<typeof buildNewWorkspaceRoute>[0]): void;
  openProjectSettings: ((serverId: string, projectId: string) => void) | null;
}

const appNavigation: Omit<SidebarNavigation, "selection"> = {
  openWorkspace: navigateToWorkspace,
  createWorkspace: (options) => router.navigate(buildNewWorkspaceRoute(options) as Href),
  openProjectSettings: (serverId, projectId) =>
    router.navigate(buildProjectSettingsRoute(serverId, projectId)),
};

const SidebarNavigationContext = createContext<SidebarNavigation | null>(null);
export const SidebarNavigationProvider = SidebarNavigationContext.Provider;

export function useSidebarNavigation(): Omit<SidebarNavigation, "selection"> {
  return useContext(SidebarNavigationContext) ?? appNavigation;
}

export function useSidebarWorkspaceSelection(): ActiveWorkspaceSelection | null {
  const host = useContext(SidebarNavigationContext);
  const selection = useActiveWorkspaceSelection();
  return host ? host.selection : selection;
}

export function useHasSidebarNavigationHost(): boolean {
  return useContext(SidebarNavigationContext) !== null;
}

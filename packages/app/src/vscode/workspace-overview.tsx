import { useMemo } from "react";
import { Text, View } from "react-native";
import { Plus, FolderPlus } from "lucide-react-native";
import { StyleSheet } from "react-native-unistyles";
import { SidebarWorkspaceList } from "@/components/sidebar-workspace-list";
import { SidebarModelProvider, useSidebarModel } from "@/components/sidebar/sidebar-model";
import {
  SidebarNavigationProvider,
  type SidebarNavigation,
} from "@/components/sidebar/sidebar-navigation";
import { SidebarDisplayPreferencesMenu } from "@/components/sidebar/display-preferences/menu";
import { SidebarAgentListSkeleton } from "@/components/sidebar-agent-list-skeleton";
import { ScreenTitle } from "@/components/headers/screen-title";
import { SearchField } from "@/components/ui/search-field";
import { Button } from "@/components/ui/button";
import type { ViewSnapshot } from "../../../vscode/src/messages";
import { command, createWorkspace, dispatch } from "./actions";

function addCurrentFolder() {
  command("openWorkspace");
}

export function WorkspaceOverview({
  snapshot,
  query,
  onSearch,
}: {
  snapshot: ViewSnapshot;
  query: string;
  onSearch: (query: string) => void;
}) {
  const serverId = snapshot.serverId;
  const workspaceId = snapshot.workspace?.id;
  const navigation = useMemo<SidebarNavigation>(
    () => ({
      selection: serverId && workspaceId ? { serverId, workspaceId } : null,
      openWorkspace: (selection) => {
        void dispatch({ type: "selectWorkspace", workspaceId: selection.workspaceId });
      },
      createWorkspace: (options) => {
        void dispatch({
          type: "createWorkspace",
          sourceDirectory: options?.sourceDirectory,
          projectId: options?.projectId,
          displayName: options?.displayName,
        });
      },
      openProjectSettings: null,
    }),
    [serverId, workspaceId],
  );
  return (
    <SidebarNavigationProvider value={navigation}>
      <SidebarModelProvider searchQuery={query}>
        <View style={styles.surface} testID="vscode-workspaces">
          <View style={styles.header}>
            <View style={styles.row}>
              <ScreenTitle>Workspaces</ScreenTitle>
              <View style={styles.actions}>
                <SidebarDisplayPreferencesMenu />
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={Plus}
                  onPress={createWorkspace}
                  disabled={Boolean(snapshot.pending)}
                  testID="vscode-new-workspace"
                >
                  New workspace
                </Button>
              </View>
            </View>
            <View style={styles.row}>
              <SearchField
                value={query}
                onChangeText={onSearch}
                placeholder="Search workspaces"
                clearAccessibilityLabel="Clear workspace search"
                testID="vscode-workspace-search"
              />
            </View>
          </View>
          <WorkspaceList query={query} />
          <View style={styles.footer}>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={FolderPlus}
              onPress={addCurrentFolder}
              disabled={Boolean(snapshot.pending)}
            >
              Add current folder
            </Button>
          </View>
        </View>
      </SidebarModelProvider>
    </SidebarNavigationProvider>
  );
}

function WorkspaceList({ query }: { query: string }) {
  const model = useSidebarModel();
  if (model.isInitialLoad) return <SidebarAgentListSkeleton />;
  if (query.trim() && model.projects.length === 0)
    return (
      <View style={styles.empty}>
        <Text style={styles.muted}>No workspaces match “{query.trim()}”.</Text>
      </View>
    );
  if (!model.hasProjectsBeforeFilter)
    return (
      <View style={styles.empty}>
        <Text style={styles.muted}>
          Create a workspace or add the folder open in VS Code to start a chat.
        </Text>
      </View>
    );
  return (
    <SidebarWorkspaceList
      workspaceGroups={model.workspaceGroups}
      projectIconTargets={model.projectIconTargets}
      pinnedGroups={model.pinnedGroups}
      projects={model.projects}
      hasProjectsBeforeFilter={model.hasProjectsBeforeFilter}
      hasActiveProjectFilter={model.resolvedProjectFilters.length > 0}
      workspaceEntriesByKey={model.workspaceEntriesByKey}
      collapsedProjectKeys={model.collapsedProjectKeys}
      onToggleProjectCollapsed={model.toggleProjectCollapsed}
      shortcutIndexByWorkspaceKey={model.shortcutModel.shortcutIndexByWorkspaceKey}
      groupMode={model.groupMode}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  surface: { flex: 1, minHeight: 0 },
  header: { padding: theme.spacing[3], gap: theme.spacing[3] },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  actions: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  footer: { padding: theme.spacing[2], borderTopWidth: 1, borderTopColor: theme.colors.border },
  empty: { flex: 1, padding: theme.spacing[4], justifyContent: "center", alignItems: "center" },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));

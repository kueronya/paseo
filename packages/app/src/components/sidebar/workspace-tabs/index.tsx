import { memo, useCallback, useMemo, useState } from "react";
import { Text, View, type GestureResponderEvent } from "react-native";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ChevronDown, ChevronRight, X } from "lucide-react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useAppSettings } from "@/hooks/use-settings";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import {
  collectAllPanes,
  collectAllTabs,
  useWorkspaceLayoutStore,
  type WorkspaceLayout,
} from "@/stores/workspace-layout-store";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { usePanelStore } from "@/stores/panel-store";
import { useIsCompactFormFactor } from "@/constants/layout";
import { density } from "@/styles/density";
import type { WorkspaceTab } from "@/workspace-tabs/model";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  WorkspaceTabIcon,
  WorkspaceTabPresentationResolver,
  type WorkspaceTabPresentation,
} from "@/screens/workspace/workspace-tab-presentation";
import { useWorkspaceTabClose } from "@/workspace-tabs/close-actions";
import { useToast } from "@/contexts/toast-context";
import { getSidebarRowBackdrop } from "@/components/sidebar/sidebar-row-backdrop";
import { isSidebarTabKind } from "./model";

export function useSidebarWorkspaceTabs(workspaceKey: string) {
  const {
    settings: { sidebarTabTypes },
  } = useAppSettings();
  const layout = useWorkspaceLayoutStore((state) => state.layoutByWorkspace[workspaceKey]);
  return useMemo(() => {
    if (!layout || sidebarTabTypes.length === 0) return [];
    return collectAllTabs(layout.root).filter((tab) =>
      isSidebarTabKind(tab.target.kind, sidebarTabTypes),
    );
  }, [layout, sidebarTabTypes]);
}

export function SidebarWorkspaceDisclosure({ workspaceKey }: { workspaceKey: string }) {
  const { t } = useTranslation();
  const tabs = useSidebarWorkspaceTabs(workspaceKey);
  const collapsed = useSidebarCollapsedSectionsStore((state) =>
    state.collapsedWorkspaceKeys.has(workspaceKey),
  );
  const toggle = useSidebarCollapsedSectionsStore((state) => state.toggleWorkspaceCollapsed);
  const onPress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      toggle(workspaceKey);
    },
    [toggle, workspaceKey],
  );
  const stopPropagation = useCallback(
    (event: GestureResponderEvent) => event.stopPropagation(),
    [],
  );
  const accessibilityState = useMemo(() => ({ expanded: !collapsed }), [collapsed]);
  if (tabs.length === 0) return null;
  const Icon = collapsed ? ChevronRight : ChevronDown;
  return (
    <Button
      variant="ghost"
      size="xs"
      onPress={onPress}
      onPressIn={stopPropagation}
      onLongPress={stopPropagation}
      style={styles.disclosure}
      accessibilityRole="button"
      accessibilityState={accessibilityState}
      aria-expanded={!collapsed}
      accessibilityLabel={t(collapsed ? "sidebarTabs.expand" : "sidebarTabs.collapse")}
      testID={`sidebar-workspace-tabs-toggle-${workspaceKey}`}
      leftIcon={Icon}
      hitSlop={4}
    />
  );
}

export function SidebarWorkspaceDisclosureSlot({ workspaceKey }: { workspaceKey: string }) {
  const tabs = useSidebarWorkspaceTabs(workspaceKey);
  return tabs.length > 0 ? <View style={styles.disclosureSlot} /> : null;
}

export const SidebarWorkspaceTabs = memo(function SidebarWorkspaceTabs({
  serverId,
  workspaceId,
  selected,
}: {
  serverId: string;
  workspaceId: string;
  selected: boolean;
}) {
  const workspaceKey = `${serverId}:${workspaceId}`;
  const tabs = useSidebarWorkspaceTabs(workspaceKey);
  const collapsed = useSidebarCollapsedSectionsStore((state) =>
    state.collapsedWorkspaceKeys.has(workspaceKey),
  );
  const layout = useWorkspaceLayoutStore((state) => state.layoutByWorkspace[workspaceKey]);
  const focusedTabId = focusedWorkspaceTabId(layout);
  if (collapsed || tabs.length === 0) return null;
  return (
    <View style={styles.children} testID={`sidebar-workspace-tabs-${workspaceKey}`}>
      {tabs.map((tab) => (
        <SidebarWorkspaceTabItem
          key={tab.tabId}
          tab={tab}
          serverId={serverId}
          workspaceId={workspaceId}
          selected={selected && focusedTabId === tab.tabId}
        />
      ))}
    </View>
  );
});

function focusedWorkspaceTabId(layout: WorkspaceLayout | undefined): string | null {
  if (!layout) return null;
  const pane = collectAllPanes(layout.root).find(
    (candidate) => candidate.id === layout.focusedPaneId,
  );
  return pane?.focusedTabId ?? null;
}

interface SidebarTabProps {
  serverId: string;
  workspaceId: string;
  tab: WorkspaceTabDescriptor;
  presentation: WorkspaceTabPresentation;
  selected: boolean;
}

function SidebarWorkspaceTabItem({
  tab,
  serverId,
  workspaceId,
  selected,
}: Omit<SidebarTabProps, "tab" | "presentation"> & { tab: WorkspaceTab }) {
  const descriptor = useMemo<WorkspaceTabDescriptor>(
    () => ({
      key: tab.tabId,
      tabId: tab.tabId,
      kind: tab.target.kind,
      target: tab.target,
      state: tab.state,
    }),
    [tab],
  );
  return (
    <WorkspaceTabPresentationResolver
      tab={descriptor}
      serverId={serverId}
      workspaceId={workspaceId}
    >
      {(presentation) => (
        <SidebarTab
          serverId={serverId}
          workspaceId={workspaceId}
          tab={descriptor}
          presentation={presentation}
          selected={selected}
        />
      )}
    </WorkspaceTabPresentationResolver>
  );
}

function SidebarTab({ serverId, workspaceId, tab, presentation, selected }: SidebarTabProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const isCompact = useIsCompactFormFactor();
  const [hovered, setHovered] = useState(false);
  const onHoverIn = useCallback(() => setHovered(true), []);
  const onHoverOut = useCallback(() => setHovered(false), []);
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const close = useWorkspaceTabClose(`${serverId}:${workspaceId}`);
  const onPress = useCallback(() => {
    navigateToWorkspace({ serverId, workspaceId, target: tab.target });
    if (!isCompact)
      useWorkspaceLayoutStore.getState().focusTab(`${serverId}:${workspaceId}`, tab.tabId);
    if (isCompact) usePanelStore.getState().showMobileAgent();
  }, [serverId, workspaceId, tab.target, tab.tabId, isCompact]);
  const onClose = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      void close?.(tab.tabId).catch((error: unknown) =>
        toast.error(error instanceof Error ? error.message : t("sidebarTabs.closeFailed")),
      );
    },
    [close, tab.tabId, toast, t],
  );
  const showClose = presentation.showCloseButton && Boolean(close);
  const backdrop = getSidebarRowBackdrop({ selected, isHovered: hovered });
  return (
    <View
      style={[styles.tab, selected && styles.selected]}
      testID={`sidebar-tab-${serverId}:${workspaceId}-${tab.tabId}`}
    >
      <PressHighlight
        onPress={onPress}
        onHoverIn={onHoverIn}
        onHoverOut={onHoverOut}
        style={[styles.tabMain, hovered && styles.hovered, selected && styles.selected]}
        highlightStyle={styles.pressed}
        accessibilityRole="tab"
        accessibilityState={accessibilityState}
        aria-selected={selected}
        accessibilityLabel={presentation.tooltip}
      >
        <WorkspaceTabIcon presentation={presentation} active={selected} backdrop={backdrop} />
        <Text style={[styles.label, selected && styles.selectedLabel]} numberOfLines={1}>
          {presentation.label}
        </Text>
        {presentation.modified ? <View style={styles.modified} /> : null}
      </PressHighlight>
      {showClose ? (
        <Button
          variant="ghost"
          size="xs"
          onPress={onClose}
          style={styles.close}
          accessibilityRole="button"
          accessibilityLabel={t("workspace.tabs.menu.close")}
          testID={`sidebar-tab-close-${tab.tabId}`}
          leftIcon={X}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  disclosure: {
    position: "absolute",
    top: theme.spacing[2],
    left: theme.spacing[2],
    alignItems: "center",
    justifyContent: "center",
    width: 22,
    height: 22,
    minWidth: 22,
    minHeight: 22,
    paddingHorizontal: 0,
    paddingVertical: 0,
  },
  disclosureSlot: { width: 22, height: 22 },
  children: {
    paddingLeft: theme.spacing[12],
    paddingBottom: theme.spacing[1],
    gap: theme.spacing[0.5],
  },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: density.tightRowHeight,
    borderRadius: theme.borderRadius.md,
  },
  tabMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    minHeight: density.tightRowHeight,
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  hovered: { backgroundColor: theme.colors.surfaceSidebarHover },
  pressed: { backgroundColor: theme.colors.surface2 },
  selected: { backgroundColor: theme.colors.surfaceSidebarSelected },
  label: { flex: 1, minWidth: 0, color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  selectedLabel: { color: theme.colors.foreground },
  close: {
    paddingHorizontal: 0,
    paddingVertical: 0,
    width: density.tightRowHeight,
    height: density.tightRowHeight,
    alignItems: "center",
    justifyContent: "center",
  },
  modified: {
    width: 6,
    height: 6,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.foregroundMuted,
  },
}));

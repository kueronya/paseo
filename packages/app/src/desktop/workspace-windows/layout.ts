import {
  closeTabInLayout,
  collectAllPanes,
  collectAllTabs,
  createDefaultLayout,
  findPaneById,
  findPaneContainingTab,
  isWindowExplorerSidebarPane,
  normalizeLayout,
  splitPaneInLayout,
  type SplitNode,
  type WorkspaceLayout,
  type WorkspaceTabPlacement,
} from "@/stores/workspace-layout-actions";
import { panelResourceKey } from "@/panels/panel-manifest";
import { isExplorerNavigationTarget } from "@/workspace-tabs/identity";
import type { WorkspaceTab, WorkspaceTabTarget } from "@/workspace-tabs/model";
import type { WorkspaceLayoutIdSource } from "@/stores/workspace-layout-ids";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { WorkspaceWindowDropTarget } from "../../../../desktop/src/window/workspace-windows/contract";

export function windowForPane(pane: { windowId?: string }): string {
  return pane.windowId ?? "main";
}

export function placementForWindow(
  layout: WorkspaceLayout,
  target: WorkspaceTabTarget,
  placement: WorkspaceTabPlacement,
  windowId: string | undefined,
): WorkspaceTabPlacement {
  if (!windowId) return placement;
  if (placement.mode === "focused" || placement.mode === "ambient") {
    const local = layoutForWindow(layout, windowId);
    return local?.focusedPaneId ? { mode: "prefer", paneId: local.focusedPaneId } : placement;
  }
  if (placement.mode !== "pane" || isExplorerNavigationTarget(target)) return placement;
  const existing = collectAllTabs(layout.root).find(
    (tab) => panelResourceKey(tab.target) === panelResourceKey(target),
  );
  const existingPane = existing ? findPaneContainingTab(layout.root, existing.tabId) : null;
  const destination = findPaneById(layout.root, placement.paneId);
  // Revealing a resource cannot bypass the editor/browser handover between windows.
  if (existingPane && destination && windowForPane(existingPane) !== windowForPane(destination))
    return { mode: "prefer", paneId: destination.id };
  return placement;
}

export function windowIdsInLayout(layout: WorkspaceLayout): string[] {
  return [...new Set(collectAllPanes(layout.root).map(windowForPane))]
    .filter((id) => id !== "main")
    .sort((a, b) => Number(a) - Number(b));
}

function projectNode(node: SplitNode, windowId: string): SplitNode | null {
  if (node.kind === "pane") return windowForPane(node.pane) === windowId ? node : null;
  const children: SplitNode[] = [];
  const sizes: number[] = [];
  node.group.children.forEach((child, index) => {
    const projected = projectNode(child, windowId);
    if (!projected) return;
    children.push(projected);
    sizes.push(node.group.sizes[index]);
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  if (
    children.every((child, index) => child === node.group.children[index]) &&
    children.length === node.group.children.length
  )
    return node;
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return {
    kind: "group",
    group: { ...node.group, children, sizes: sizes.map((size) => size / total) },
  };
}

export function layoutForWindow(layout: WorkspaceLayout, windowId: string): WorkspaceLayout | null {
  const root = projectNode(layout.root, windowId);
  if (!root) return null;
  const focusedPane = findPaneById(root, layout.focusedPaneId);
  const fallback = collectAllPanes(root).find((pane) => !isWindowExplorerSidebarPane(pane));
  const remembered = findPaneById(root, layout.focusedPaneIdByWindow?.[windowId]);
  const focusedPaneId = focusedPane?.id ?? remembered?.id ?? fallback?.id ?? null;
  return { ...layout, root, focusedPaneId };
}

export function layoutForCurrentWindow(
  layout: WorkspaceLayout | null,
  windowId: string | undefined,
): WorkspaceLayout | null {
  return layout && windowId ? layoutForWindow(layout, windowId) : layout;
}

interface MoveWindowTabsInput {
  layout: WorkspaceLayout;
  tabIds: string[];
  windowId: string;
  ids: WorkspaceLayoutIdSource;
  explorerPaneId: string | null;
  asPane: boolean;
  transferStates?: Record<string, JsonValue>;
  dropTarget?: WorkspaceWindowDropTarget;
  maxTreeDepth?: number;
}

export function isWindowDropTargetAvailable(
  layout: WorkspaceLayout,
  windowId: string,
  target?: WorkspaceWindowDropTarget,
): boolean {
  if (!target) return true;
  const pane = findPaneById(layout.root, target.paneId);
  return Boolean(pane && !pane.hidden && windowForPane(pane) === windowId);
}

export function hasWindowTabs(
  layout: WorkspaceLayout,
  tabIds: string[],
  windowId: string,
): boolean {
  const owned = new Set(
    collectAllTabs(layout.root)
      .filter((tab) => windowForTab(layout, tab.tabId) === windowId)
      .map((tab) => tab.tabId),
  );
  return tabIds.length > 0 && tabIds.every((id) => owned.has(id));
}

function insertWindowTabs(
  existing: WorkspaceLayout | null,
  tabs: WorkspaceTab[],
  input: MoveWindowTabsInput,
): WorkspaceLayout | null {
  const target = existing
    ? findPaneById(existing.root, input.dropTarget?.paneId ?? existing.focusedPaneId)
    : null;
  if (existing && target && !input.asPane) {
    const combined = collectAllTabs(existing.root).filter(
      (tab) => target.tabIds.includes(tab.tabId) && tab.target.kind !== "new_tab",
    );
    combined.splice(input.dropTarget?.tabIndex ?? combined.length, 0, ...tabs);
    const pane = {
      ...target,
      tabs: combined,
      tabIds: combined.map((tab) => tab.tabId),
      focusedTabId: tabs[0].tabId,
    };
    const layout = {
      ...existing,
      root: replacePane(existing.root, target.id, { kind: "pane" as const, pane }),
      focusedPaneId: target.id,
    };
    if (!input.dropTarget || input.dropTarget.position === "center") return layout;
    return (
      splitPaneInLayout({
        layout,
        tabId: tabs[0].tabId,
        targetPaneId: target.id,
        position: input.dropTarget.position,
        createNodeId: input.ids.createNodeId,
        maxTreeDepth: input.maxTreeDepth ?? Number.POSITIVE_INFINITY,
      })?.layout ?? null
    );
  }
  const paneId = input.ids.createNodeId("pane");
  const pane = {
    id: paneId,
    tabs,
    tabIds: tabs.map((tab) => tab.tabId),
    focusedTabId: tabs[0].tabId,
    windowId: input.windowId,
  };
  const node: SplitNode = { kind: "pane", pane };
  return {
    ...existing,
    root: existing
      ? {
          kind: "group",
          group: {
            id: input.ids.createNodeId("group"),
            direction: "horizontal",
            children: [existing.root, node],
            sizes: [0.5, 0.5],
          },
        }
      : node,
    focusedPaneId: paneId,
  };
}

export function moveTabsToWindow(input: MoveWindowTabsInput): WorkspaceLayout {
  if (!isWindowDropTargetAvailable(input.layout, input.windowId, input.dropTarget))
    return input.layout;
  const movingIds = new Set(input.tabIds);
  const movingTabs = collectAllTabs(input.layout.root).filter((tab) => movingIds.has(tab.tabId));
  const tabs = movingTabs.map((tab) =>
    Object.assign({}, tab, {
      windowTransfer: input.transferStates?.[tab.tabId] ?? tab.windowTransfer,
    }),
  );
  if (tabs.length === 0) return input.layout;
  let layout = input.layout;
  for (const tab of tabs) {
    const sourcePane = findPaneContainingTab(layout.root, tab.tabId);
    const preserveSource =
      sourcePane && (sourcePane.id === "main" || isWindowExplorerSidebarPane(sourcePane));
    layout =
      closeTabInLayout({
        layout,
        tabId: tab.tabId,
        explorerSidebarPaneId: input.explorerPaneId,
        preserveEmptyPaneId: preserveSource ? sourcePane.id : null,
      }) ?? layout;
  }
  const windows = new Set(["main", ...windowIdsInLayout(layout), input.windowId]);
  const roots: SplitNode[] = [];
  let focusedPaneId: string | null = null;
  for (const windowId of windows) {
    const existing = layoutForWindow(layout, windowId);
    let root = existing?.root ?? null;
    if (windowId === input.windowId) {
      const destination = insertWindowTabs(existing, tabs, input);
      if (!destination) return input.layout;
      root = destination.root;
      focusedPaneId = destination.focusedPaneId;
    }
    if (!root && windowId === "main") root = createDefaultLayout().root;
    if (root) roots.push(root);
  }
  const root: SplitNode =
    roots.length === 1
      ? roots[0]
      : {
          kind: "group",
          group: {
            id: "workspace-windows",
            direction: "horizontal",
            children: roots,
            sizes: roots.map(() => 1 / roots.length),
          },
        };
  return normalizeLayout({
    ...layout,
    root,
    focusedPaneId,
    parentTabIdByTabId: input.layout.parentTabIdByTabId,
  });
}

function replacePane(root: SplitNode, paneId: string, replacement: SplitNode): SplitNode {
  if (root.kind === "pane") return root.pane.id === paneId ? replacement : root;
  return {
    kind: "group",
    group: {
      ...root.group,
      children: root.group.children.map((child) => replacePane(child, paneId, replacement)),
    },
  };
}

export function windowForTab(layout: WorkspaceLayout, tabId: string): string {
  const pane = findPaneContainingTab(layout.root, tabId);
  return pane ? windowForPane(pane) : "main";
}

export function replaceWindowLayout(
  layout: WorkspaceLayout,
  windowId: string,
  replacement: WorkspaceLayout,
): WorkspaceLayout {
  const roots: SplitNode[] = [];
  for (const id of new Set(["main", ...windowIdsInLayout(layout), windowId])) {
    const root = id === windowId ? replacement.root : layoutForWindow(layout, id)?.root;
    if (root) roots.push(root);
  }
  const root: SplitNode =
    roots.length === 1
      ? roots[0]
      : {
          kind: "group",
          group: {
            id: "workspace-windows",
            direction: "horizontal",
            children: roots,
            sizes: roots.map(() => 1 / roots.length),
          },
        };
  return normalizeLayout({ ...layout, root, focusedPaneId: replacement.focusedPaneId });
}

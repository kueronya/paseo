import {
  closeTabInLayout,
  collectAllPanes,
  collectAllTabs,
  createDefaultLayout,
  findPaneById,
  findPaneContainingTab,
  isWindowExplorerSidebarPane,
  normalizeLayout,
  type SplitNode,
  type WorkspaceLayout,
  type WorkspaceTabPlacement,
} from "@/stores/workspace-layout-actions";
import { panelResourceKey } from "@/panels/panel-manifest";
import { isExplorerNavigationTarget } from "@/workspace-tabs/identity";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import type { WorkspaceLayoutIdSource } from "@/stores/workspace-layout-ids";
import type { JsonValue } from "@getpaseo/protocol/agent-types";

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

export function moveTabsToWindow(input: {
  layout: WorkspaceLayout;
  tabIds: string[];
  windowId: string;
  ids: WorkspaceLayoutIdSource;
  explorerPaneId: string | null;
  asPane: boolean;
  transferStates?: Record<string, JsonValue>;
}): WorkspaceLayout {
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
    layout = closeTabInLayout({ layout, tabId: tab.tabId }) ?? layout;
  }
  const windows = new Set(["main", ...windowIdsInLayout(layout), input.windowId]);
  const roots: SplitNode[] = [];
  let focusedPaneId: string | null = null;
  for (const windowId of windows) {
    const existing = layoutForWindow(layout, windowId);
    let root = existing?.root ?? null;
    if (windowId === input.windowId) {
      const target = existing ? findPaneById(existing.root, existing.focusedPaneId) : null;
      if (existing && target && !input.asPane) {
        const existingTabs = collectAllTabs(existing.root).filter(
          (tab) => target.tabIds.includes(tab.tabId) && tab.target.kind !== "new_tab",
        );
        const combined = [...existingTabs, ...tabs];
        const pane = {
          ...target,
          tabs: combined,
          tabIds: combined.map((tab) => tab.tabId),
          focusedTabId: tabs[0].tabId,
        };
        root = replacePane(existing.root, target.id, { kind: "pane", pane });
        focusedPaneId = target.id;
      } else {
        const paneId = input.ids.createNodeId("pane");
        const pane = {
          id: paneId,
          tabs,
          tabIds: tabs.map((tab) => tab.tabId),
          focusedTabId: tabs[0].tabId,
          windowId,
        };
        const node: SplitNode = { kind: "pane", pane };
        root = root
          ? {
              kind: "group",
              group: {
                id: input.ids.createNodeId("group"),
                direction: "horizontal",
                children: [root, node],
                sizes: [0.5, 0.5],
              },
            }
          : node;
        focusedPaneId = paneId;
      }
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

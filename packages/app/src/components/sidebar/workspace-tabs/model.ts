import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

export const SIDEBAR_TAB_TYPES = [
  "agents",
  "terminals",
  "browsers",
  "files",
  "diffs",
  "pullRequests",
  "explorer",
  "setup",
  "plugins",
] as const;

export type SidebarTabType = (typeof SIDEBAR_TAB_TYPES)[number];

const TAB_TYPE_BY_KIND = {
  new_tab: null,
  draft: "agents",
  agent: "agents",
  provider_subagent: "agents",
  terminal: "terminals",
  browser: "browsers",
  file: "files",
  working_diff: "diffs",
  commit_diff: "diffs",
  pull_request: "pullRequests",
  files: "explorer",
  changes_tree: "explorer",
  setup: "setup",
  plugin: "plugins",
} as const satisfies Record<WorkspaceTabTarget["kind"], SidebarTabType | null>;

export function isSidebarTabKind(
  kind: WorkspaceTabTarget["kind"],
  types: readonly SidebarTabType[],
): boolean {
  const type = TAB_TYPE_BY_KIND[kind];
  return type !== null && types.includes(type);
}

/** Replace only visible slots so dragging a strip tab preserves sidebar tabs in that pane. */
export function mergeReorderedStripTabs<T extends { tabId: string }>(
  all: readonly T[],
  reordered: readonly T[],
): T[] {
  const visibleIds = new Set(reordered.map((tab) => tab.tabId));
  let index = 0;
  return all.map((tab) => (visibleIds.has(tab.tabId) ? reordered[index++]! : tab));
}

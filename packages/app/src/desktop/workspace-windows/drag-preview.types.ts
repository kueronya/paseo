import type { WorkspaceLayout } from "@/stores/workspace-layout-actions";
import type { TabDropPreview } from "@/components/split-container-tab-drop-preview";
import type { SplitDropZoneHover } from "@/components/split-drop-zone";

export interface WindowDropPreviewInput {
  workspaceKey: string;
  serverId: string;
  active: boolean;
  layout: WorkspaceLayout;
  explorerPaneId: string | null;
}

export interface WindowDropPreview {
  tabId: string | null;
  pane: SplitDropZoneHover | null;
  tab: TabDropPreview | null;
}

export const EMPTY_WINDOW_DROP_PREVIEW: WindowDropPreview = { tabId: null, pane: null, tab: null };

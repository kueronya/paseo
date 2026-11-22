import { useEffect, useState } from "react";
import { getDesktopHost } from "@/desktop/host";
import { isWeb } from "@/constants/platform";
import { useStableEvent } from "@/hooks/use-stable-event";
import {
  collectAllTabs,
  findPaneById,
  useWorkspaceLayoutStore,
  type SplitPane,
} from "@/stores/workspace-layout-store";
import { panelTargetSupportsHost } from "@/plugins/workspace-panels/locations";
import { resolveSplitDropPosition } from "@/components/split-drop-zone";
import {
  EMPTY_WINDOW_DROP_PREVIEW,
  type WindowDropPreviewInput,
  type WindowDropPreview,
} from "./drag-preview.types";
import type {
  WorkspaceWindowDragHover,
  WorkspaceWindowDropTarget,
} from "../../../../desktop/src/window/workspace-windows/contract";

function findDropZone(input: WindowDropPreviewInput, hover: WorkspaceWindowDragHover) {
  if (!isWeb) return null;
  const element = document.elementFromPoint(hover.point.x, hover.point.y);
  const zone = element?.closest<HTMLElement>("[data-workspace-drop-pane]");
  const workspace = zone?.closest<HTMLElement>("[data-workspace-drop-workspace]");
  if (!zone || workspace?.dataset.workspaceDropWorkspace !== input.workspaceKey) return null;
  const pane = findPaneById(input.layout.root, zone.dataset.workspaceDropPane);
  return pane && !pane.hidden ? { zone, pane } : null;
}

function tabInsertionIndex(zone: HTMLElement, pane: SplitPane, x: number): number {
  const tabs = [...zone.querySelectorAll<HTMLElement>("[data-workspace-drop-tab]")];
  const before = tabs.find((node) => {
    const bounds = node.getBoundingClientRect();
    return bounds.width > 0 && x < bounds.left + bounds.width / 2;
  });
  return before
    ? Math.max(0, pane.tabIds.indexOf(before.dataset.workspaceDropTab!))
    : pane.tabIds.length;
}

function resolveDropTarget(
  input: WindowDropPreviewInput,
  hover: WorkspaceWindowDragHover,
): WorkspaceWindowDropTarget | null {
  const hit = findDropZone(input, hover);
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[input.workspaceKey];
  const tab = layout && collectAllTabs(layout.root).find((entry) => entry.tabId === hover.tabId);
  if (!hit || !tab) return null;
  const { zone, pane } = hit;
  const explorer = pane.id === input.explorerPaneId;
  if (!panelTargetSupportsHost(input.serverId, tab.target, explorer ? "explorer" : "main"))
    return null;
  if (zone.dataset.workspaceDropZone === "tabs")
    return {
      paneId: pane.id,
      position: "center",
      tabIndex: tabInsertionIndex(zone, pane, hover.point.x),
    };
  const bounds = zone.getBoundingClientRect();
  return {
    paneId: pane.id,
    position: explorer
      ? "center"
      : resolveSplitDropPosition({
          width: bounds.width,
          height: bounds.height,
          x: hover.point.x - bounds.left,
          y: hover.point.y - bounds.top,
        }),
  };
}

function samePreview(current: WindowDropPreview, next: WindowDropPreview): boolean {
  return (
    current.tabId === next.tabId &&
    current.pane?.paneId === next.pane?.paneId &&
    current.pane?.position === next.pane?.position &&
    current.tab?.paneId === next.tab?.paneId &&
    current.tab?.insertionIndex === next.tab?.insertionIndex
  );
}

export function useWorkspaceWindowDropPreview(input: WindowDropPreviewInput): WindowDropPreview {
  const bridge = getDesktopHost()?.workspaceWindows;
  const [preview, setPreview] = useState(EMPTY_WINDOW_DROP_PREVIEW);
  const onHover = useStableEvent((hover: WorkspaceWindowDragHover | null) => {
    if (!input.active) return;
    if (hover && hover.workspaceKey !== input.workspaceKey) return;
    const target = hover ? resolveDropTarget(input, hover) : null;
    if (hover) bridge?.reportDropTarget(hover.requestId, target);
    const next: WindowDropPreview =
      target && hover
        ? {
            tabId: hover.tabId,
            pane:
              target.tabIndex === undefined
                ? { paneId: target.paneId, position: target.position }
                : null,
            tab:
              target.tabIndex === undefined
                ? null
                : {
                    paneId: target.paneId,
                    insertionIndex: target.tabIndex,
                    indicatorIndex: target.tabIndex,
                  },
          }
        : EMPTY_WINDOW_DROP_PREVIEW;
    setPreview((current) => (samePreview(current, next) ? current : next));
  });
  useEffect(() => bridge?.onDragHover(onHover), [bridge, onHover]);
  return input.active ? preview : EMPTY_WINDOW_DROP_PREVIEW;
}

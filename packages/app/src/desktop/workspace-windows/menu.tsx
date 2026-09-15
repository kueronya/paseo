import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  MenuItem,
  MenuSeparator,
  MenuSubTrigger,
  type MenuPageDefinition,
} from "@/components/ui/menu";
import { useWorkspaceWindows } from "./provider";

function WindowDestination({
  id,
  disabled,
  onSelect,
  action,
}: {
  id: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
  action: "move" | "show";
}) {
  const { t } = useTranslation();
  const select = useCallback(() => onSelect(id), [onSelect, id]);
  let label = t("workspaceWindows.windowNumber", { number: id });
  if (id === "new") label = t("workspaceWindows.newWindow");
  if (id === "main") label = t("workspaceWindows.mainWindow");
  return (
    <MenuItem testID={`workspace-window-${action}-${id}`} disabled={disabled} onSelect={select}>
      {label}
    </MenuItem>
  );
}

export function useWindowMoveMenu(input: { tabId: string } | { paneId: string }) {
  const windows = useWorkspaceWindows();
  const { t } = useTranslation();
  const tabId = "tabId" in input ? input.tabId : null;
  const paneId = "paneId" in input ? input.paneId : null;
  const title = t(paneId ? "workspaceWindows.movePane" : "workspaceWindows.moveTab");
  const move = useCallback(
    (destination: string) => {
      if (!windows || (!tabId && !paneId)) return;
      const tabIds = tabId ? [tabId] : windows.paneTabIds(paneId ?? "");
      windows.move({ tabIds, destination, asPane: paneId !== null });
    },
    [windows, tabId, paneId],
  );
  const pages = useMemo<MenuPageDefinition[]>(() => {
    if (!windows) return [];
    const destinations = ["main", ...windows.windowIds].filter((id) => id !== windows.windowId);
    const movePage: MenuPageDefinition = {
      id: "move-window",
      title,
      content: (
        <>
          <WindowDestination id="new" action="move" disabled={windows.pending} onSelect={move} />
          {destinations.length > 0 ? <MenuSeparator /> : null}
          {destinations.map((id) => (
            <WindowDestination
              key={id}
              id={id}
              action="move"
              disabled={windows.pending}
              onSelect={move}
            />
          ))}
        </>
      ),
    };
    const showPage: MenuPageDefinition = {
      id: "show-window",
      title: t("workspaceWindows.showWindow"),
      content: (
        <>
          {["main", ...windows.windowIds].map((id) => (
            <WindowDestination key={id} id={id} action="show" onSelect={windows.open} />
          ))}
        </>
      ),
    };
    return [movePage, showPage];
  }, [windows, move, title, t]);
  const trigger = windows ? (
    <MenuSubTrigger id="move-window" disabled={windows.pending} testID="workspace-window-move-menu">
      {title}
    </MenuSubTrigger>
  ) : null;
  const showTrigger = windows ? (
    <MenuSubTrigger id="show-window" testID="workspace-window-show-menu">
      {t("workspaceWindows.showWindow")}
    </MenuSubTrigger>
  ) : null;
  return { pages, trigger, showTrigger };
}

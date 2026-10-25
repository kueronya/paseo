import { useCallback, useMemo, useState, type RefObject } from "react";
import { View, type GestureResponderEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronDown } from "lucide-react-native";
import { useFetchQuery } from "@/data/query";
import { useTranslation } from "react-i18next";
import { Combobox } from "@/components/ui/combobox";
import { useMenuContext } from "@/components/ui/menu";
import { MENU_ITEM_HEIGHT } from "@/components/ui/menu/menu-geometry";
import { Button } from "@/components/ui/button";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { Alert } from "@/components/ui/alert";
import { useSessionStore } from "@/stores/session-store";
import type { MergeTargetControl } from "./types";

const ThemedChevron = withUnistyles(ChevronDown, (theme) => ({
  color: theme.colors.foregroundMuted,
}));

interface MergeTargetPickerProps {
  anchorRef: RefObject<View | null>;
  target: MergeTargetControl;
  disabled: boolean;
}

export function MergeTargetPicker({ anchorRef, target, disabled }: MergeTargetPickerProps) {
  const { t } = useTranslation();
  const { selectItem } = useMenuContext("MergeTargetPicker");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const client = useSessionStore((state) => state.sessions[target.serverId]?.client ?? null);
  const branches = useFetchQuery({
    queryKey: ["mergeTargetBranches", target.serverId, target.cwd, query],
    queryFn: async () => {
      if (!client) throw new Error(t("common.errors.daemonClientUnavailable"));
      const response = await client.getBranchSuggestions({ cwd: target.cwd, query, limit: 200 });
      if (response.error) throw new Error(response.error);
      return (response.branchDetails ?? []).filter((branch) => branch.hasLocal);
    },
    enabled: open && target.available,
    dataShape: "list",
    staleTimeMs: 0,
    retry: false,
  });
  const options = (branches.data ?? [])
    .filter((branch) => branch.name !== target.currentBranch)
    .map((branch) => ({ id: branch.name, label: branch.name }));
  const emptyText = branches.isFetching
    ? t("common.states.loading")
    : t("workspace.git.actions.mergeBranch.empty");
  let error: string | null = null;
  if (!target.available) error = t("workspace.git.actions.mergeBranch.updateHost");
  else if (branches.error) error = branches.error.message;
  const { refresh } = target;
  const openPicker = useCallback(() => {
    refresh();
    setOpen(true);
  }, [refresh]);
  const handlePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      selectItem(openPicker, false);
    },
    [selectItem, openPicker],
  );
  const itemDataSet = useMemo(
    () => ({ menuItem: "true", menuDisabled: disabled ? "true" : "false" }),
    [disabled],
  );
  const { refetch } = branches;
  const retry = useCallback(() => void refetch(), [refetch]);
  const footer = useMemo(
    () =>
      branches.error ? (
        <View style={styles.error}>
          <Alert variant="error" description={branches.error.message} />
          <Button variant="outline" size="sm" onPress={retry}>
            {t("common.actions.retry")}
          </Button>
        </View>
      ) : undefined,
    [branches.error, retry, t],
  );

  return (
    <View style={styles.container}>
      <ToolbarButton
        testID="merge-target-picker-trigger"
        disabled={disabled}
        onPress={handlePress}
        style={styles.trigger}
        label={`${t("workspace.git.actions.mergeBranch.target")}: ${target.branch}`}
        selected={open}
        aria-expanded={open}
        dataSet={itemDataSet}
        tabIndex={-1}
      >
        <ThemedChevron size={14} />
      </ToolbarButton>
      <Combobox
        anchorRef={anchorRef}
        options={options}
        value={target.branch}
        onSelect={target.onSelect}
        open={open}
        onOpenChange={setOpen}
        searchable
        onSearchQueryChange={setQuery}
        searchPlaceholder={t("branchSwitcher.searchPlaceholder")}
        title={t("workspace.git.actions.mergeBranch.target")}
        emptyText={branches.error ? "" : (error ?? emptyText)}
        desktopPlacement="bottom-start"
        desktopPreventInitialFlash
        desktopMinWidth={280}
        footer={footer}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { marginRight: theme.spacing[1] },
  trigger: {
    alignItems: "center",
    justifyContent: "center",
    width: MENU_ITEM_HEIGHT,
    height: MENU_ITEM_HEIGHT,
    borderLeftWidth: theme.borderWidth[1],
    borderLeftColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.md,
  },
  error: { padding: theme.spacing[3], gap: theme.spacing[2] },
}));

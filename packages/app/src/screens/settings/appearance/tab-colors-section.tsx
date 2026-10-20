import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import { useAppSettings, type AppSettingsUpdate } from "@/hooks/use-settings";
import { identityColor } from "@/styles/identity-colors";
import { ICON_SIZE } from "@/styles/theme";
import {
  DEFAULT_WORKSPACE_TAB_COLORS,
  WORKSPACE_TAB_COLOR_KINDS,
  WORKSPACE_TAB_COLOR_OPTIONS,
  type WorkspaceTabColor,
  type WorkspaceTabColors,
} from "@/workspace-tabs/colors";

function ColorSwatch({ color }: { color: WorkspaceTabColor }) {
  const style = useMemo(
    () => [styles.swatch, color === "none" ? null : { backgroundColor: identityColor(color) }],
    [color],
  );
  return <View style={style} />;
}

interface ColorOptionProps {
  color: WorkspaceTabColor;
  selected: boolean;
  onChange: (color: WorkspaceTabColor) => void;
}

function ColorOption({ color, selected, onChange }: ColorOptionProps) {
  const { t } = useTranslation();
  const select = useCallback(() => onChange(color), [color, onChange]);
  const leading = useMemo(() => <ColorSwatch color={color} />, [color]);
  return (
    <DropdownMenuItem selected={selected} onSelect={select} leading={leading}>
      {t(`settings.host.appearance.color.options.${color}`)}
    </DropdownMenuItem>
  );
}

interface TabColorRowProps {
  kind: keyof WorkspaceTabColors;
  color: WorkspaceTabColor;
  disabled: boolean;
  onChange: (update: AppSettingsUpdate) => void;
}

function TabColorRow({ kind, color, disabled, onChange }: TabColorRowProps) {
  const { t } = useTranslation();
  const label = t(`settings.appearance.tabColors.types.${kind}`);
  const colorLabel = t(`settings.host.appearance.color.options.${color}`);
  const leading = useMemo(() => <ColorSwatch color={color} />, [color]);
  const change = useCallback(
    (next: WorkspaceTabColor) =>
      onChange((current) => ({ tabColors: { ...current.tabColors, [kind]: next } })),
    [kind, onChange],
  );
  return (
    <SettingsRow label={label}>
      <DropdownMenu>
        <DropdownTrigger
          disabled={disabled}
          accessibilityLabel={`${label}: ${colorLabel}`}
          testID={`tab-color-${kind}`}
          leading={leading}
        >
          {colorLabel}
        </DropdownTrigger>
        <DropdownMenuContent side="bottom" align="end" width={200} scrollable>
          {WORKSPACE_TAB_COLOR_OPTIONS.map((option) => (
            <ColorOption
              key={option}
              color={option}
              selected={option === color}
              onChange={change}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsRow>
  );
}

export function TabColorsSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const { mutate, isPending, isError } = useMutation({ mutationFn: updateSettings });
  const toggle = useCallback((tabColorsEnabled: boolean) => mutate({ tabColorsEnabled }), [mutate]);
  const reset = useCallback(() => mutate({ tabColors: DEFAULT_WORKSPACE_TAB_COLORS }), [mutate]);

  return (
    <SettingsSection title={t("settings.appearance.tabColors.title")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("settings.appearance.tabColors.enabled")}
          hint={t(
            isPending
              ? "settings.appearance.tabColors.saving"
              : "settings.appearance.tabColors.hint",
          )}
          error={isError ? t("settings.appearance.tabColors.saveError") : undefined}
          value={settings.tabColorsEnabled}
          onValueChange={toggle}
          disabled={isPending}
        />
        {settings.tabColorsEnabled
          ? WORKSPACE_TAB_COLOR_KINDS.map((kind) => (
              <TabColorRow
                key={kind}
                kind={kind}
                color={settings.tabColors[kind]}
                disabled={isPending}
                onChange={mutate}
              />
            ))
          : null}
        {settings.tabColorsEnabled ? (
          <SettingsRow label={t("settings.appearance.tabColors.defaults")}>
            <Button variant="outline" size="sm" onPress={reset} disabled={isPending}>
              {t("settings.appearance.tabColors.reset")}
            </Button>
          </SettingsRow>
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  swatch: {
    width: ICON_SIZE.md,
    height: ICON_SIZE.md,
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
}));

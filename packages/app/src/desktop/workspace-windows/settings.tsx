import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { SettingsSection, SettingsCard, SettingsSwitch } from "@/components/settings";
import { useDesktopSettings } from "@/desktop/settings/desktop-settings";

export function WorkspaceWindowsSettings() {
  const { t } = useTranslation();
  const { settings, updateSettings, isLoading, isSaving, error } = useDesktopSettings();
  const handleRaiseOnFocusChange = useCallback(
    (raiseOnFocus: boolean) => {
      void updateSettings({ workspaceWindows: { raiseOnFocus } }).catch(() => {
        // useDesktopSettings owns the user-visible IPC error.
      });
    },
    [updateSettings],
  );
  const isDisabled = isLoading || isSaving || error !== null;

  return (
    <SettingsSection title={t("workspaceWindows.settingsTitle")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("workspaceWindows.raiseOnFocus")}
          value={settings.workspaceWindows.raiseOnFocus}
          onValueChange={handleRaiseOnFocusChange}
          disabled={isDisabled}
          testID="settings-workspace-windows-raise-on-focus"
        />
      </SettingsCard>
    </SettingsSection>
  );
}

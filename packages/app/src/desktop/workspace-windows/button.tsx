import { CopyPlus } from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import type { Theme } from "@/styles/theme";
import { useWorkspaceWindows } from "./provider";

const WindowIcon = withUnistyles(CopyPlus);
const Spinner = withUnistyles(LoadingSpinner);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function NewWorkspaceWindowButton() {
  const windows = useWorkspaceWindows();
  const { t } = useTranslation();
  if (!windows) return null;
  const label = t("workspaceWindows.newWindow");
  return (
    <HeaderToggleButton
      testID="workspace-new-window-button"
      accessibilityRole="button"
      accessibilityLabel={label}
      tooltipLabel={label}
      tooltipKeys={[]}
      tooltipSide="bottom"
      onPress={windows.create}
      disabled={windows.pending}
    >
      {windows.pending ? (
        <Spinner size="small" uniProps={mutedColor} />
      ) : (
        <WindowIcon size={16} uniProps={mutedColor} />
      )}
    </HeaderToggleButton>
  );
}

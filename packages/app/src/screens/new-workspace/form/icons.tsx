import type { ReactElement } from "react";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  Cloud,
  Folder,
  FolderGit2,
  FolderPlus,
  GitBranch,
  GitPullRequest,
} from "lucide-react-native";
import { ProjectIconView } from "@/components/project-icon-view";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { projectIconPlaceholderLabelFromDisplayName } from "@/utils/project-display-name";
import { pickerItemRemoteName, type PickerItem } from "../../new-workspace-picker-item";

const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const ThemedFolder = withUnistyles(Folder, mutedColor);
const ThemedFolderGit = withUnistyles(FolderGit2, mutedColor);
const ThemedFolderPlus = withUnistyles(FolderPlus, mutedColor);
const ThemedGitBranch = withUnistyles(GitBranch, mutedColor);
const ThemedCloud = withUnistyles(Cloud, mutedColor);
const ThemedGitPullRequest = withUnistyles(GitPullRequest, mutedColor);

export const folderIcon = <ThemedFolder size={ICON_SIZE.sm} />;
export const existingWorktreeIcon = <ThemedFolderGit size={ICON_SIZE.sm} />;
export const addProjectIcon = <ThemedFolderPlus size={ICON_SIZE.sm} />;
export const branchIcon = <ThemedGitBranch size={ICON_SIZE.sm} />;
const remoteBranchIcon = <ThemedCloud size={ICON_SIZE.sm} />;
export const pullRequestIcon = <ThemedGitPullRequest size={ICON_SIZE.sm} />;

export function pickerItemIcon(item: PickerItem | undefined): ReactElement {
  if (item?.kind === "github-pr") return pullRequestIcon;
  return pickerItemRemoteName(item) ? remoteBranchIcon : branchIcon;
}

// Single uppercase initial inside an iconSize.md (16px) square — below the smallest font-size
// token, so it stays a literal sized to the box.
const PROJECT_ICON_FALLBACK_FONT_SIZE = 10;

export function ProjectIcon({
  projectViewKey,
  projectName,
  iconDataUri,
}: {
  projectViewKey: string;
  projectName: string;
  iconDataUri: string | null;
}): ReactElement {
  const placeholderLabel = projectIconPlaceholderLabelFromDisplayName(projectName);
  return (
    <ProjectIconView
      iconDataUri={iconDataUri}
      initial={placeholderLabel.charAt(0).toUpperCase() || "?"}
      projectViewKey={projectViewKey}
      size={ICON_SIZE.md}
      textStyle={styles.fallbackText}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  fallbackText: {
    fontSize: PROJECT_ICON_FALLBACK_FONT_SIZE,
    fontWeight: theme.fontWeight.semibold,
  },
}));

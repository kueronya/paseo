import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopHost, type DesktopOpenerBridge } from "@/desktop/host";
import { useStableEvent } from "@/hooks/use-stable-event";
import { resolveWorkspaceFilePaths } from "@/workspace/file-open";

export type GetWorkspaceFileRunAction = (path: string) => (() => void) | undefined;
type RunFileInput = Parameters<NonNullable<DesktopOpenerBridge["runExecutable"]>>[0];

interface WorkspaceFileRunOptions {
  isLocalExecution: boolean;
  workspaceRoot: string;
  onError?: (message: string) => void;
}

export function useWorkspaceFileRun({
  isLocalExecution,
  workspaceRoot,
  onError,
}: WorkspaceFileRunOptions) {
  const { t } = useTranslation();
  const desktop = getDesktopHost();
  const opener = isLocalExecution && desktop?.platform === "win32" ? desktop.opener : undefined;
  const workspacePath = workspaceRoot.trim().replaceAll("\\", "/");
  const [isRunning, setIsRunning] = useState(false);
  const running = useRef(false);
  const launch = useStableEvent(async (input: RunFileInput) => {
    if (!opener?.runExecutable || input.workspacePath !== workspacePath || running.current) return;
    running.current = true;
    setIsRunning(true);
    try {
      await opener.runExecutable(input);
    } catch (error) {
      onError?.(error instanceof Error ? error.message : t("workspace.fileActions.runFailed"));
    } finally {
      running.current = false;
      setIsRunning(false);
    }
  });

  const getRunFileAction = useCallback<GetWorkspaceFileRunAction>(
    (path) => {
      if (!opener?.runExecutable) return undefined;
      const paths = resolveWorkspaceFilePaths({ path, workspaceRoot: workspacePath });
      if (!paths?.relativePath) return undefined;
      const fileName = paths.relativePath.split("/").at(-1) ?? "";
      const dot = fileName.lastIndexOf(".");
      if (dot <= 0 || !opener.runExtensions?.includes(fileName.slice(dot).toLowerCase()))
        return undefined;
      return () => void launch({ workspacePath, filePath: paths.absolutePath });
    },
    [launch, opener, workspacePath],
  );
  return { getRunFileAction, isRunning };
}

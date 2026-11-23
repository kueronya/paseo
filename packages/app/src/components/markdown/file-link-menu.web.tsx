import { useLayoutEffect, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { normalizeInlinePathTarget, type InlinePathTarget } from "@/assistant-file-links";
import { resolveInlinePathOpen } from "@/assistant-file-links/path-open";
import type {
  AssistantFileLinkResolverConfig,
  AssistantFileLinkResolverContextValue,
} from "@/assistant-file-links/provider";
import { FileActionsContextMenuContent } from "@/components/file-actions-menu";
import type { Rect } from "@/components/ui/anchor";
import { ContextMenu, useContextMenu } from "@/components/ui/context-menu";
import { getDesktopHost } from "@/desktop/host";
import { useFileDownload } from "@/hooks/use-file-download";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { useStableEvent } from "@/hooks/use-stable-event";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { openDesktopTarget, useDesktopOpenTargets } from "@/workspace/desktop-open-targets";
import { resolveWorkspaceFilePaths } from "@/workspace/file-open";

export interface FileLinkMenuTarget {
  position: Rect;
  serverId: string;
  workspaceRoot: string;
  path: string;
  fileKind: "file" | "directory";
  toast: AssistantFileLinkResolverConfig["toast"];
}

export async function openFileLinkMenu(
  event: MouseEvent<HTMLAnchorElement>,
  configRef: AssistantFileLinkResolverContextValue["configRef"],
  resolveTarget: () => Promise<InlinePathTarget | null>,
): Promise<FileLinkMenuTarget | null> {
  const { serverId, workspaceRoot, client, toast } = configRef.current;
  if (!serverId || !workspaceRoot) return null;
  event.preventDefault();
  event.stopPropagation();
  const anchor = event.currentTarget;
  const linkHref = anchor.getAttribute("href");
  const pointer = event.button === 2;
  const anchorRect = pointer ? null : anchor.getBoundingClientRect();
  const position: Rect = {
    x: anchorRect?.left ?? event.pageX,
    y: anchorRect?.bottom ?? event.pageY,
    width: 0,
    height: 0,
  };
  // A later context click anywhere in the document supersedes this lookup.
  const pending = new AbortController();
  anchor.ownerDocument.addEventListener("contextmenu", () => pending.abort(), {
    capture: true,
    once: true,
    signal: pending.signal,
  });
  const isCurrent = () =>
    !pending.signal.aborted &&
    anchor.isConnected &&
    anchor.getAttribute("href") === linkHref &&
    configRef.current.serverId === serverId &&
    configRef.current.workspaceRoot === workspaceRoot;

  try {
    const target = await resolveTarget();
    if (!target || !isCurrent()) return null;
    const normalized = normalizeInlinePathTarget(target.path, workspaceRoot);
    if (!normalized) return null;
    const destination = await resolveInlinePathOpen({
      ...normalized,
      lineStart: target.lineStart,
      workspaceRoot,
      client: client?.listDirectory ? { listDirectory: client.listDirectory.bind(client) } : null,
    });
    if (!isCurrent()) return null;
    return {
      position,
      serverId,
      workspaceRoot,
      path: target.path,
      fileKind: destination.kind === "file" ? "file" : "directory",
      toast,
    };
  } catch (error) {
    if (isCurrent() && error instanceof Error) {
      toast?.show(error.message, { variant: "error" });
    }
    return null;
  } finally {
    pending.abort();
  }
}

interface FileLinkMenuProps {
  menu: FileLinkMenuTarget;
  onOpen: () => void;
  onClose: () => void;
}

export function FileLinkMenu({ menu, onOpen, onClose }: FileLinkMenuProps) {
  const handleOpenChange = useStableEvent((open: boolean) => {
    if (!open) onClose();
  });
  return (
    <ContextMenu defaultOpen onOpenChange={handleOpenChange}>
      <FileLinkMenuContent menu={menu} onOpen={onOpen} />
    </ContextMenu>
  );
}

function getWindowsFileRunner(fileName: string | undefined) {
  const desktopHost = getDesktopHost();
  if (!fileName || desktopHost?.platform !== "win32") return undefined;
  const extensionStart = fileName.lastIndexOf(".");
  if (extensionStart <= 0) return undefined;
  const extension = fileName.slice(extensionStart).toLowerCase();
  const opener = desktopHost.opener;
  return opener?.runExtensions?.includes(extension) ? opener.runExecutable : undefined;
}

function FileLinkMenuContent({ menu, onOpen }: Omit<FileLinkMenuProps, "onClose">) {
  const { setAnchorRect } = useContextMenu();
  const { position, serverId, workspaceRoot, path, fileKind, toast } = menu;
  useLayoutEffect(() => {
    setAnchorRect(position);
  }, [position, setAnchorRect]);

  const { t } = useTranslation();
  const isLocalDaemon = useIsLocalDaemon(serverId);
  const { targets } = useDesktopOpenTargets({
    isLocalExecution: isLocalDaemon,
    workspacePath: workspaceRoot,
  });
  const fileManager = targets.find((target) => target.kind === "file-manager");
  const download = useFileDownload({ serverId, workspaceRoot });
  const paths = resolveWorkspaceFilePaths({ path, workspaceRoot });
  const relativePath = paths?.relativePath;
  const absolutePath = paths?.absolutePath;
  const fileName = relativePath?.slice(relativePath.lastIndexOf("/") + 1);
  const runExecutable = isLocalDaemon ? getWindowsFileRunner(fileName) : undefined;
  const run = useStableEvent(async () => {
    if (!runExecutable || !absolutePath) return;
    try {
      await runExecutable({ workspacePath: workspaceRoot, filePath: absolutePath });
    } catch (error) {
      toast?.show(error instanceof Error ? error.message : t("workspace.fileActions.runFailed"), {
        variant: "error",
      });
    }
  });
  const copyPath = useStableEvent(() => {
    void copyToClipboard(absolutePath ?? path);
  });
  const reveal = useStableEvent(async () => {
    if (!fileManager || !absolutePath) return;
    try {
      await openDesktopTarget({
        editorId: fileManager.id,
        workspacePath: workspaceRoot,
        filePath: absolutePath,
      });
    } catch (error) {
      toast?.show(
        error instanceof Error ? error.message : t("workspace.fileExplorer.errors.revealFailed"),
        { variant: "error" },
      );
    }
  });
  const downloadFile = useStableEvent(() => {
    if (relativePath && fileName) download({ fileName, path: relativePath });
  });

  return (
    <FileActionsContextMenuContent
      fileKind={fileKind}
      onOpenFile={onOpen}
      onRunExecutable={runExecutable && absolutePath ? run : undefined}
      onCopyPath={copyPath}
      onReveal={fileManager && absolutePath ? reveal : undefined}
      revealTargetName={fileManager?.label}
      onDownload={relativePath && fileName ? downloadFile : undefined}
      testIDPrefix="markdown-file-link"
    />
  );
}

import { useCallback, useEffect, useLayoutEffect, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { normalizeInlinePathTarget, type InlinePathTarget } from "@/assistant-file-links";
import { UnresolvedFileLinkError } from "@/assistant-file-links/resolver";
import type { UseFileLinkResult } from "@/assistant-file-links/use-file-link";
import { getFileNameFromPath } from "@/attachments/utils";
import type {
  AssistantFileLinkResolverConfig,
  AssistantFileLinkResolverContextValue,
} from "@/assistant-file-links/provider";
import { FileActionsContextMenuContent } from "@/components/file-actions-menu";
import type { Rect } from "@/components/ui/anchor";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  useContextMenu,
} from "@/components/ui/context-menu";
import {
  resolveFilePreviewReadTarget,
  type FilePreviewReadTarget,
} from "@/file-explorer/preview-target";
import { useFileDownload } from "@/hooks/use-file-download";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { useStableEvent } from "@/hooks/use-stable-event";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { openDesktopTarget, useDesktopOpenTargets } from "@/workspace/desktop-open-targets";
import { resolveWorkspaceFilePaths } from "@/workspace/file-open";
import { useWorkspaceFileRun } from "@/workspace/use-workspace-file-run";

interface FileLinkMenuEntry {
  target: InlinePathTarget;
  fileKind: "file" | "directory";
  readTarget: FilePreviewReadTarget;
}

export interface FileLinkMenuRequest {
  position: Rect;
  serverId: string;
  workspaceRoot: string;
  relativePathBase: string | undefined;
  href: string | null;
  target: InlinePathTarget | null;
  toast: AssistantFileLinkResolverConfig["toast"];
  load(): Promise<FileLinkMenuEntry>;
}

export function visibleFileLinkMenu(
  menu: FileLinkMenuRequest | null,
  environment: AssistantFileLinkResolverConfig,
  href: string | undefined,
): FileLinkMenuRequest | null {
  if (!menu) return null;
  const sameLocation =
    menu.serverId === environment.serverId &&
    menu.workspaceRoot === environment.workspaceRoot &&
    menu.relativePathBase === environment.relativePathBase;
  return sameLocation && menu.href === (href ?? null) ? menu : null;
}

export function openFileLinkMenu(
  event: MouseEvent<HTMLAnchorElement>,
  configRef: AssistantFileLinkResolverContextValue["configRef"],
  link: Pick<UseFileLinkResult, "target" | "resolveTarget">,
): FileLinkMenuRequest | null {
  const { serverId, workspaceRoot, relativePathBase, toast } = configRef.current;
  if (!serverId || !workspaceRoot) return null;
  event.preventDefault();
  event.stopPropagation();
  const anchor = event.currentTarget;
  const href = anchor.getAttribute("href");
  const pointer = event.button === 2;
  const anchorRect = pointer ? null : anchor.getBoundingClientRect();
  const position: Rect = {
    x: anchorRect?.left ?? event.pageX,
    y: anchorRect?.bottom ?? event.pageY,
    width: 0,
    height: 0,
  };
  return {
    position,
    serverId,
    workspaceRoot,
    relativePathBase,
    href,
    target: link.target,
    toast,
    async load() {
      const { client } = configRef.current;
      const target = await link.resolveTarget();
      if (!target) throw new UnresolvedFileLinkError(href ?? "");
      return lookupFileLinkEntry({ target, workspaceRoot, client });
    },
  };
}

async function lookupFileLinkEntry({
  target,
  workspaceRoot,
  client,
}: {
  target: InlinePathTarget;
  workspaceRoot: string;
  client: AssistantFileLinkResolverConfig["client"];
}): Promise<FileLinkMenuEntry> {
  const normalized = normalizeInlinePathTarget(target.path, workspaceRoot);
  if (!normalized) throw new UnresolvedFileLinkError(target.raw);
  const path = normalized.file ?? (normalized.directory === "." ? "." : target.path);
  const readTarget = resolveFilePreviewReadTarget({ path, workspaceRoot });
  if (!readTarget || !client?.listDirectory) throw new UnresolvedFileLinkError(target.raw);
  if (!normalized.file) {
    await client.listDirectory(readTarget.cwd, readTarget.path);
    return { target, readTarget, fileKind: "directory" };
  }

  // Listing the parent checks type and existence without reading file contents.
  const parent = path.slice(0, path.lastIndexOf("/") + 1) || ".";
  const name = getFileNameFromPath(path);
  const { entries } = await client.listDirectory(readTarget.cwd, parent);
  const windows = /^[A-Za-z]:[\\/]/.test(readTarget.cwd);
  const exact = entries.find((candidate) => candidate.name === name);
  const entry =
    exact ??
    (windows
      ? entries.find((candidate) => candidate.name.toLowerCase() === name?.toLowerCase())
      : undefined);
  if (!entry) throw new UnresolvedFileLinkError(target.raw);
  return { target, readTarget, fileKind: entry.kind };
}

interface FileLinkMenuProps {
  menu: FileLinkMenuRequest;
  onOpen: (target: InlinePathTarget) => void;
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

function FileLinkMenuContent({ menu, onOpen }: Omit<FileLinkMenuProps, "onClose">) {
  const { setAnchorRect } = useContextMenu();
  useLayoutEffect(() => {
    setAnchorRect(menu.position);
  }, [menu.position, setAnchorRect]);
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    menu: FileLinkMenuRequest;
    attempt: number;
    result: { kind: "ready"; entry: FileLinkMenuEntry } | { kind: "error"; error: unknown };
  } | null>(null);
  const retry = useCallback(() => setAttempt((previous) => previous + 1), []);
  const reference = menu.target?.path ?? menu.href;
  const copyReference = useStableEvent(async () => {
    if (!reference) return;
    const paths = resolveWorkspaceFilePaths({ path: reference, workspaceRoot: menu.workspaceRoot });
    try {
      await copyToClipboard(menu.target ? (paths?.absolutePath ?? reference) : reference);
      menu.toast?.copied(t("workspace.tabs.toasts.filePathCopiedLabel"));
    } catch {
      menu.toast?.error(t("workspace.tabs.toasts.copyFailed"));
    }
  });
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const entry = await menu.load();
        if (active) setLoaded({ menu, attempt, result: { kind: "ready", entry } });
      } catch (error) {
        if (active) setLoaded({ menu, attempt, result: { kind: "error", error } });
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [attempt, menu]);
  const result = loaded?.menu === menu && loaded.attempt === attempt ? loaded.result : null;
  if (result?.kind === "ready")
    return <ResolvedFileLinkMenu menu={menu} entry={result.entry} onOpen={onOpen} />;
  return (
    <ContextMenuContent testID="markdown-file-link-context-menu">
      {result?.kind === "error" ? (
        <>
          <ContextMenuLabel>
            {result.error instanceof Error
              ? result.error.message
              : t("common.errors.noFileFound", { token: menu.href ?? "" })}
          </ContextMenuLabel>
          <ContextMenuItem onSelect={retry} closeOnSelect={false}>
            {t("common.actions.retry")}
          </ContextMenuItem>
          {reference ? (
            <ContextMenuItem onSelect={copyReference}>
              {t(
                menu.target
                  ? "workspace.fileActions.copyPath"
                  : "workspace.fileActions.copyRelativePath",
              )}
            </ContextMenuItem>
          ) : null}
        </>
      ) : (
        <ContextMenuItem status="pending" disabled>
          {t("panels.file.loading")}
        </ContextMenuItem>
      )}
    </ContextMenuContent>
  );
}

function ResolvedFileLinkMenu({
  menu,
  entry,
  onOpen,
}: Omit<FileLinkMenuProps, "onClose"> & { entry: FileLinkMenuEntry }) {
  const { t } = useTranslation();
  const { serverId, workspaceRoot, toast } = menu;
  const { target, fileKind, readTarget } = entry;
  const { path } = target;
  const isLocalDaemon = useIsLocalDaemon(serverId);
  const { getRunFileAction } = useWorkspaceFileRun({
    isLocalExecution: isLocalDaemon,
    workspaceRoot,
    onError: toast?.error,
  });
  const { targets } = useDesktopOpenTargets({
    isLocalExecution: isLocalDaemon,
    workspacePath: workspaceRoot,
  });
  const fileManager = targets.find((candidate) => candidate.kind === "file-manager");
  const download = useFileDownload({ serverId, workspaceRoot: readTarget.cwd });
  const paths = resolveWorkspaceFilePaths({ path, workspaceRoot });
  const relativePath = paths?.relativePath;
  const absolutePath = paths?.absolutePath;
  const fileName = getFileNameFromPath(path);
  const open = useStableEvent(() => onOpen(target));
  const copyPath = useStableEvent(() => {
    void copyToClipboard(absolutePath ?? path);
  });
  const copyRelativePath = useStableEvent(() => {
    if (relativePath) void copyToClipboard(relativePath);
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
    if (fileName) download({ fileName, path: readTarget.path });
  });

  return (
    <FileActionsContextMenuContent
      fileKind={fileKind}
      onOpenFile={open}
      onShowInFiles={readTarget.cwd === workspaceRoot ? open : undefined}
      onRunExecutable={getRunFileAction(path)}
      onCopyPath={copyPath}
      onCopyRelativePath={relativePath ? copyRelativePath : undefined}
      onReveal={fileManager && absolutePath ? reveal : undefined}
      revealTargetName={fileManager?.label}
      onDownload={fileName ? downloadFile : undefined}
      testIDPrefix="markdown-file-link"
    />
  );
}

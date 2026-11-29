import { Text } from "react-native";
import {
  forwardRef,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ComponentProps,
  type MouseEvent,
} from "react";
import type {
  CodeBlockRendererProps,
  LinkRendererProps,
  MarkdownRenderers,
} from "react-native-enriched-markdown";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useFileLink, type InlinePathTarget } from "@/assistant-file-links";
import { useAssistantFileLinkResolverContext } from "@/assistant-file-links/provider";
import { MARKDOWN_COPY_RECOGNIZED_LINK_ATTRIBUTE } from "@/assistant-selection-copy/markup";
import { useForgeShorthand } from "@/git/forge-shorthand";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { HighlightedCodeBlock } from "@/components/highlighted-code-block";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { Theme } from "@/styles/theme";
import { useOpenLinkMenu } from "./link-menu";
import { MermaidFence, MermaidStreamingContext } from "./fence/mermaid";
import { isRecognizedLink, markdownLinkSource } from "./source";
import {
  FileLinkMenu,
  openFileLinkMenu,
  visibleFileLinkMenu,
  type FileLinkMenuRequest,
} from "./file-link-menu.web";
import { WebBlockquote } from "./quote-block.web";

const ThemedCodeBlock = withUnistyles(HighlightedCodeBlock);
const codeStyle = (theme: Theme) => ({
  inheritedStyles: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
  textStyle: { backgroundColor: theme.colors.surface2, padding: 12, borderRadius: 8 },
});
function WebCodeBlock({ code, language }: CodeBlockRendererProps) {
  const streaming = useContext(MermaidStreamingContext);
  if (language?.toLowerCase() === "mermaid") return <MermaidFence code={code} />;
  return (
    <ThemedCodeBlock code={code} language={language} streaming={streaming} uniProps={codeStyle} />
  );
}

// The library styles links inline, so a stylesheet :hover rule cannot underline them.
const LINK_HOVER_STYLE = { textDecoration: "underline" } as const;

function WebLink({
  link,
  anchorProps,
  children,
  fileMenuEnabled = true,
}: LinkRendererProps & { fileMenuEnabled?: boolean }) {
  const forgeShorthand = useForgeShorthand();
  const { configRef } = useAssistantFileLinkResolverContext();
  const environment = configRef.current;
  // A forge reference like `#12` carries its web URL so hover, copy and new-tab opens work.
  const forgeUrl = link.sourceType === "text" ? forgeShorthand?.resolve(link.url) : null;
  const { tooltipPath, onHoverIn, canResolveFile, resolveTarget, target } = useFileLink(
    forgeUrl ? markdownLinkSource(forgeUrl) : markdownLinkSource(link.url, link.sourceType),
  );
  const tooltip = forgeUrl ?? tooltipPath;
  const [hovered, setHovered] = useState(false);
  const [fileMenu, setFileMenu] = useState<FileLinkMenuRequest | null>(null);
  const visibleFileMenu = visibleFileLinkMenu(fileMenu, environment, anchorProps.href);
  const handleMouseEnter = useCallback(() => setHovered(true), []);
  const handleMouseLeave = useCallback(() => setHovered(false), []);
  const canShowFileMenu =
    fileMenuEnabled &&
    canResolveFile &&
    !!environment.serverId &&
    !!environment.workspaceRoot &&
    !!environment.onOpenWorkspaceFile;
  const openLinkMenu = useOpenLinkMenu();
  const handleContextMenu = useStableEvent((event: MouseEvent<HTMLAnchorElement>) => {
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) {
      anchorProps.onContextMenu?.(event);
      return;
    }
    const fileRequest = canShowFileMenu
      ? openFileLinkMenu(event, configRef, { resolveTarget, target })
      : null;
    if (openLinkMenu) {
      if (
        openLinkMenu(
          {
            url: link.url,
            sourceType: link.sourceType,
            lookupFile: fileRequest
              ? async () => {
                  const entry = await fileRequest.load();
                  return { path: entry.target.path, kind: entry.fileKind };
                }
              : undefined,
          },
          fileRequest?.position ?? { x: event.pageX, y: event.pageY },
        )
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (fileRequest) setFileMenu(fileRequest);
    else anchorProps.onContextMenu?.(event);
  });
  const openMenuTarget = useStableEvent((resolvedTarget: InlinePathTarget) => {
    configRef.current.onOpenWorkspaceFile?.(resolvedTarget, "preferred");
  });
  const closeFileMenu = useCallback(() => setFileMenu(null), []);
  const anchorStyle = useMemo(
    () => ({
      ...anchorProps.style,
      overflowWrap: "anywhere" as const,
      ...(hovered ? LINK_HOVER_STYLE : null),
    }),
    [anchorProps.style, hovered],
  );
  // Selection copy pastes a link Paseo recognized as the text the reply showed.
  const recognized = isRecognizedLink(link);
  const copyAnchorProps = useMemo(
    () =>
      recognized
        ? { ...anchorProps, [MARKDOWN_COPY_RECOGNIZED_LINK_ATTRIBUTE]: "true" }
        : anchorProps,
    [anchorProps, recognized],
  );
  const anchor = (
    <a
      {...copyAnchorProps}
      href={forgeUrl ?? anchorProps.href}
      style={anchorStyle}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onContextMenu={handleContextMenu}
    >
      {children}
    </a>
  );
  return (
    <Tooltip delayDuration={400} open={visibleFileMenu ? false : undefined}>
      <TooltipTrigger asChild onHoverIn={onHoverIn}>
        <InlineLinkTrigger>{anchor}</InlineLinkTrigger>
      </TooltipTrigger>
      {tooltip ? (
        <TooltipContent side="top" align="start" maxWidth={520}>
          <Text selectable={false} style={styles.tooltipPath}>
            {tooltip}
          </Text>
        </TooltipContent>
      ) : null}
      {visibleFileMenu ? (
        <FileLinkMenu menu={visibleFileMenu} onOpen={openMenuTarget} onClose={closeFileMenu} />
      ) : null}
    </Tooltip>
  );
}
// TooltipTrigger also supplies native Pressable handlers; forward only DOM events.
// A View renders a div, which is invalid inside the library's prose paragraphs.
const InlineLinkTrigger = forwardRef<HTMLSpanElement, ComponentProps<"span">>(
  function InlineLinkTrigger({ children, onMouseEnter, onMouseLeave, onFocus, onBlur }, ref) {
    return (
      <span
        ref={ref}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {children}
      </span>
    );
  },
);
const styles = StyleSheet.create((theme) => ({
  tooltipPath: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
}));

export const WEB_RENDERERS: MarkdownRenderers = {
  codeBlock: WebCodeBlock,
  link: WebLink,
  blockquote: WebBlockquote,
};
export const EXTERNAL_WEB_RENDERERS: MarkdownRenderers = {
  codeBlock: WebCodeBlock,
  link: (props) => <WebLink {...props} fileMenuEnabled={false} />,
  blockquote: WebBlockquote,
};

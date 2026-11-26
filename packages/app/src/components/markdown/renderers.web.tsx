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
import { useFileLink } from "@/assistant-file-links";
import { useAssistantFileLinkResolverContext } from "@/assistant-file-links/provider";
import { MARKDOWN_COPY_RECOGNIZED_LINK_ATTRIBUTE } from "@/assistant-selection-copy/markup";
import { useForgeShorthand } from "@/git/forge-shorthand";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { HighlightedCodeBlock } from "@/components/highlighted-code-block";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { Theme } from "@/styles/theme";
import { MermaidFence, MermaidStreamingContext } from "./fence/mermaid";
import { isRecognizedLink, markdownLinkSource } from "./source";
import { FileLinkMenu, openFileLinkMenu, type FileLinkMenuTarget } from "./file-link-menu.web";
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
  const { tooltipPath, onHoverIn, onPress, canResolveFile, resolveTarget } = useFileLink(
    forgeUrl ? markdownLinkSource(forgeUrl) : markdownLinkSource(link.url, link.sourceType),
  );
  const tooltip = forgeUrl ?? tooltipPath;
  const [hovered, setHovered] = useState(false);
  const [fileMenu, setFileMenu] = useState<FileLinkMenuTarget | null>(null);
  const visibleFileMenu =
    fileMenu?.serverId === environment.serverId &&
    fileMenu?.workspaceRoot === environment.workspaceRoot
      ? fileMenu
      : null;
  const handleMouseEnter = useCallback(() => setHovered(true), []);
  const handleMouseLeave = useCallback(() => setHovered(false), []);
  const canShowFileMenu =
    fileMenuEnabled &&
    canResolveFile &&
    !!environment.serverId &&
    !!environment.workspaceRoot &&
    !!environment.onOpenWorkspaceFile;
  const handleContextMenu = useStableEvent(async (event: MouseEvent<HTMLAnchorElement>) => {
    const selection = event.currentTarget.ownerDocument.getSelection();
    if (
      !canShowFileMenu ||
      (selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true))
    ) {
      anchorProps.onContextMenu?.(event);
      return;
    }
    const menu = await openFileLinkMenu(event, configRef, resolveTarget);
    if (menu) setFileMenu(menu);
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
        <FileLinkMenu menu={visibleFileMenu} onOpen={onPress} onClose={closeFileMenu} />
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

import { useMemo } from "react";
import { Image, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { RenderRules } from "react-native-markdown-display";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { MarkdownRenderer, createSharedMarkdownRules } from "@/components/markdown/renderer";
import { useAssistantImage } from "@/assistant-image/use-assistant-image";
import { createAssistantMarkdownParser } from "@/utils/assistant-markdown-parser";

const parser = createAssistantMarkdownParser();
const styles = StyleSheet.create((theme) => ({
  image: { width: "100%", height: 180 },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
}));

interface TVMarkdownContext {
  client: DaemonClient | null;
  serverId: string;
  workspaceRoot: string;
  occurrenceKey: string;
}

export function TVMarkdown({
  text,
  client,
  serverId,
  workspaceRoot,
  occurrenceKey,
}: TVMarkdownContext & { text: string }) {
  const rules = useMemo<RenderRules>(
    () => ({
      ...createSharedMarkdownRules(),
      image: (node) => (
        <TVMessageImage
          key={node.key}
          source={String(node.attributes?.src ?? "")}
          alt={String(node.attributes?.alt ?? "Image")}
          client={client}
          serverId={serverId}
          workspaceRoot={workspaceRoot}
          occurrenceKey={`${occurrenceKey}:${node.key}`}
        />
      ),
    }),
    [client, serverId, workspaceRoot, occurrenceKey],
  );
  return <MarkdownRenderer text={text} markdownit={parser} rules={rules} enableHtmlish={false} />;
}

function TVMessageImage({
  source,
  alt,
  ...context
}: TVMarkdownContext & { source: string; alt: string }) {
  const image = useAssistantImage({ source, ...context });
  const binding = image.status === "failed" ? null : image.binding;
  const imageSource = useMemo(() => ({ uri: binding?.uri ?? "" }), [binding?.uri]);
  if (image.status === "failed") return <Text style={styles.hint}>{image.message}</Text>;
  if (!binding) return <Text style={styles.hint}>Loading image…</Text>;
  return (
    <View>
      <Image
        ref={binding.onRef}
        accessibilityLabel={alt}
        source={imageSource}
        resizeMode="contain"
        style={styles.image}
        onLoad={binding.onLoad}
        onError={binding.onError}
      />
    </View>
  );
}

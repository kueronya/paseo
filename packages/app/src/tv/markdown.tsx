import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { MarkdownRenderer } from "@/components/markdown/renderer";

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
  return (
    <MarkdownRenderer
      key={occurrenceKey}
      text={text}
      client={client}
      serverId={serverId}
      workspaceRoot={workspaceRoot}
    />
  );
}

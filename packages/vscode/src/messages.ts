import { z } from "zod";
import type { PaseoAgent, PaseoAgentConfig, PaseoWorkspace } from "@getpaseo/client";
import type { FetchAgentTimelineResponseMessage } from "@getpaseo/protocol/messages";

export type TimelinePage = FetchAgentTimelineResponseMessage["payload"];
export type TimelineEntry = TimelinePage["entries"][number];
export const ChatViewStateSchema = z.object({
  draft: z.string().default(""),
  messageId: z.string().default(""),
  scrollTop: z.number().nonnegative().default(0),
  followTail: z.boolean().default(true),
});
export type ChatViewState = z.infer<typeof ChatViewStateSchema>;
export const WorkspaceViewStateSchema = z.object({
  draftId: z.string().nullable().default(null),
  selectedAgentId: z.string().nullable().default(null),
  chatsCollapsed: z.boolean().default(false),
  chats: z.record(z.string(), ChatViewStateSchema).default({}),
  newChat: z
    .object({ provider: z.string(), modeId: z.string().optional() })
    .nullable()
    .default(null),
});
export type WorkspaceViewState = z.infer<typeof WorkspaceViewStateSchema>;

export const ChatEditorStateSchema = z.object({
  serverId: z.string(),
  workspaceId: z.string(),
  target: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("agent"), agentId: z.string() }),
    z.object({ kind: z.literal("draft"), draftId: z.string() }),
  ]),
});
export type ChatEditorState = z.infer<typeof ChatEditorStateSchema>;

const AgentActionSchema = z.object({ agentId: z.string() });
export const WebviewMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  z.object({
    type: z.literal("command"),
    command: z.enum([
      "connect",
      "startService",
      "switchWorkspace",
      "showWorkspaces",
      "openWorkspace",
      "createWorkspace",
      "newChat",
      "setPassword",
      "showLogs",
    ]),
  }),
  z.object({ type: z.literal("selectWorkspace"), workspaceId: z.string() }),
  z.object({
    type: z.literal("createWorkspace"),
    sourceDirectory: z.string().optional(),
    projectId: z.string().optional(),
    displayName: z.string().optional(),
  }),
  z.object({ type: z.literal("selectChat"), agentId: z.string().nullable() }),
  z.object({ type: z.literal("collapseChats"), collapsed: z.boolean() }),
  z.object({
    type: z.literal("saveView"),
    workspaceId: z.string(),
    chatId: z.string(),
    view: ChatViewStateSchema,
  }),
  z.object({
    type: z.literal("send"),
    workspaceId: z.string(),
    agentId: z.string().nullable(),
    text: z.string().min(1).max(1_000_000),
    messageId: z.string().min(1),
  }),
  AgentActionSchema.extend({ type: z.literal("interrupt") }),
  z.object({ type: z.literal("closeEditor") }),
  AgentActionSchema.extend({ type: z.literal("loadOlder") }),
  AgentActionSchema.extend({ type: z.literal("retryTimeline") }),
  AgentActionSchema.extend({
    type: z.literal("permission"),
    requestId: z.string(),
    behavior: z.enum(["allow", "deny"]),
    selectedActionId: z.string().optional(),
    answers: z.record(z.string(), z.string()).optional(),
  }),
  z.object({ type: z.literal("openLink"), href: z.string() }),
  z.object({ type: z.literal("dismissError") }),
]);
export type WebviewMessage = z.infer<typeof WebviewMessageSchema>;

export interface ChatTimeline {
  entries: TimelineEntry[];
  hasOlder: boolean;
  loading: boolean;
  error: string | null;
}
export interface ViewSnapshot {
  page: "workspaces" | "chat" | "new-workspace";
  newWorkspaceContext: Pick<
    Extract<WebviewMessage, { type: "createWorkspace" }>,
    "sourceDirectory" | "projectId" | "displayName"
  >;
  draftId: string | null;
  type: "snapshot";
  connection: "connected" | "connecting" | "disconnected";
  endpoint: string;
  serverId: string | null;
  workspace: PaseoWorkspace | null;
  workspaces: PaseoWorkspace[];
  agents: PaseoAgent[];
  activeAgent: PaseoAgent | null;
  newChat: PaseoAgentConfig | null;
  view: ChatViewState;
  chatId: string;
  chatsCollapsed: boolean;
  timeline: ChatTimeline;
  editorAgentIds: string[];
  surface: "sidebar" | "editor";
  editor: ChatEditorState | null;
  visible: boolean;
  focused: boolean;
  pending: string | null;
  error: string | null;
  activity: { running: number; permissions: number };
}

export class ExtensionError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ExtensionError";
  }
}
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

import { z } from "zod";
import type { ViewSnapshot } from "./messages";

const SocketIdSchema = z.string().min(1).max(100);
export const EmbeddedRequestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("embedded.ready") }),
  z.object({ type: z.literal("embedded.surface.ready") }),
  z.object({
    type: z.literal("embedded.action.result"),
    requestId: z.string(),
    error: z.string().nullable(),
  }),
  z.object({
    type: z.literal("embedded.socket.open"),
    socketId: SocketIdSchema,
    url: z.string().url(),
  }),
  z.object({
    type: z.literal("embedded.socket.send"),
    socketId: SocketIdSchema,
    data: z.string(),
    binary: z.boolean(),
  }),
  z.object({ type: z.literal("embedded.socket.close"), socketId: SocketIdSchema }),
  z.object({
    type: z.literal("embedded.storage.set"),
    requestId: z.string(),
    key: z.string(),
    value: z.string().nullable(),
  }),
  z.object({
    type: z.literal("embedded.navigate"),
    serverId: z.string(),
    workspaceId: z.string(),
    agentId: z.string().optional(),
  }),
  z.object({ type: z.literal("embedded.select"), agentId: z.string() }),
  z.object({ type: z.literal("embedded.retarget"), agentId: z.string() }),
  z.object({ type: z.literal("embedded.log"), message: z.string() }),
  z.object({ type: z.literal("embedded.notice"), message: z.string() }),
]);
export type EmbeddedRequest = z.infer<typeof EmbeddedRequestSchema>;
export type EmbeddedEvent =
  | { type: "embedded.init"; snapshot: ViewSnapshot; storage: Record<string, string> }
  | {
      type: "embedded.socket.event";
      socketId: string;
      event: "open" | "close" | "error" | "message";
      data?: string;
      binary?: boolean;
    }
  | { type: "embedded.storage.result"; requestId: string; error: string | null }
  | { type: "embedded.storage.changed"; key: string; value: string | null }
  | { type: "embedded.selection"; requestId: string; text: string }
  | { type: "embedded.flush"; requestId: string }
  | ViewSnapshot;

// COMPAT(customBackgroundTasks): added in custom v0.15.0, remove after 2027-05-13.
// Retained wire declarations for older custom clients; the daemon delegates to background work.
import { z } from "zod";

export const AgentBackgroundTaskSchema = z.object({
  id: z.string(),
  command: z.string(),
  cwd: z.string(),
  pid: z.number().int().nonnegative().nullable().optional(),
  cpuPercent: z.number().nonnegative().nullable().optional(),
  memoryKb: z.number().nonnegative().nullable().optional(),
});

export const AgentBackgroundTasksSchema = z.object({
  supported: z.boolean(),
  tasks: z.array(AgentBackgroundTaskSchema),
});

export type AgentBackgroundTask = z.infer<typeof AgentBackgroundTaskSchema>;
export type AgentBackgroundTasks = z.infer<typeof AgentBackgroundTasksSchema>;

export const AgentBackgroundTasksListRequestSchema = z.object({
  type: z.literal("agent.background_tasks.list.request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const AgentBackgroundTasksListResponseSchema = z.object({
  type: z.literal("agent.background_tasks.list.response"),
  payload: AgentBackgroundTasksSchema.extend({
    agentId: z.string(),
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});

export const AgentBackgroundTasksTerminateRequestSchema = z.object({
  type: z.literal("agent.background_tasks.terminate.request"),
  agentId: z.string(),
  taskId: z.string(),
  requestId: z.string(),
});

export const AgentBackgroundTasksTerminateResponseSchema = z.object({
  type: z.literal("agent.background_tasks.terminate.response"),
  payload: z.object({
    agentId: z.string(),
    taskId: z.string(),
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});

export const AgentBackgroundTasksCleanRequestSchema = z.object({
  type: z.literal("agent.background_tasks.clean.request"),
  agentId: z.string(),
  requestId: z.string(),
});

export const AgentBackgroundTasksCleanResponseSchema = z.object({
  type: z.literal("agent.background_tasks.clean.response"),
  payload: z.object({
    agentId: z.string(),
    requestId: z.string(),
    error: z.string().nullable(),
  }),
});

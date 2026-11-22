import { z } from "zod";

export const AgentGoalSchema = z.object({
  objective: z.string(),
  status: z.string(),
  tokenBudget: z.number().nullable().optional(),
  tokensUsed: z.number().optional(),
  timeBudgetSeconds: z.number().nullable().optional(),
  timeUsedSeconds: z.number().optional(),
});

export type AgentGoal = z.infer<typeof AgentGoalSchema>;

export const AgentGoalUpdateSchema = z.object({
  objective: z.string().min(1).optional(),
  status: z.enum(["active", "paused"]).optional(),
  tokenBudget: z.number().int().positive().nullable().optional(),
});

export type AgentGoalUpdate = z.infer<typeof AgentGoalUpdateSchema>;

export const AgentGoalGetRequestSchema = z.object({
  type: z.literal("agent.goal.get.request"),
  requestId: z.string(),
  agentId: z.string(),
});

export const AgentGoalSetRequestSchema = z.object({
  type: z.literal("agent.goal.set.request"),
  requestId: z.string(),
  agentId: z.string(),
  update: AgentGoalUpdateSchema,
});

export const AgentGoalClearRequestSchema = z.object({
  type: z.literal("agent.goal.clear.request"),
  requestId: z.string(),
  agentId: z.string(),
});

const AgentGoalResponsePayloadSchema = z.object({
  requestId: z.string(),
  agentId: z.string(),
  accepted: z.boolean(),
  goal: AgentGoalSchema.nullable(),
  error: z.string().nullable(),
});

export const AgentGoalGetResponseSchema = z.object({
  type: z.literal("agent.goal.get.response"),
  payload: AgentGoalResponsePayloadSchema,
});

export const AgentGoalSetResponseSchema = z.object({
  type: z.literal("agent.goal.set.response"),
  payload: AgentGoalResponsePayloadSchema,
});

export const AgentGoalClearResponseSchema = z.object({
  type: z.literal("agent.goal.clear.response"),
  payload: AgentGoalResponsePayloadSchema,
});

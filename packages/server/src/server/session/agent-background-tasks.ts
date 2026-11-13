import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { AgentManager } from "../agent/agent-manager.js";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";

interface BackgroundTasksSession {
  manager: Pick<
    AgentManager,
    "listBackgroundTasks" | "terminateBackgroundTask" | "cleanBackgroundTasks"
  >;
  emit: (message: SessionOutboundMessage) => void;
}

// COMPAT(customBackgroundTasks): added in custom v0.15.0, remove after 2027-05-13.
// Keep accepted custom RPCs as adapters over the shared background-work owner.
export function dispatchAgentBackgroundTasks(
  session: BackgroundTasksSession,
  message: SessionInboundMessage,
): Promise<void> | undefined {
  switch (message.type) {
    case "agent.background_tasks.list.request":
      return listTasks(session, message);
    case "agent.background_tasks.terminate.request":
      return terminateTask(session, message);
    case "agent.background_tasks.clean.request":
      return cleanTasks(session, message);
    default:
      return undefined;
  }
}

async function listTasks(
  session: BackgroundTasksSession,
  message: Extract<SessionInboundMessage, { type: "agent.background_tasks.list.request" }>,
): Promise<void> {
  const { agentId, requestId } = message;
  try {
    const inventory = await session.manager.listBackgroundTasks(agentId);
    session.emit({
      type: "agent.background_tasks.list.response",
      payload: { agentId, requestId, ...inventory, error: null },
    });
  } catch (error) {
    session.emit({
      type: "agent.background_tasks.list.response",
      payload: { agentId, requestId, supported: false, tasks: [], error: getErrorMessage(error) },
    });
  }
}

async function terminateTask(
  session: BackgroundTasksSession,
  message: Extract<SessionInboundMessage, { type: "agent.background_tasks.terminate.request" }>,
): Promise<void> {
  const { agentId, taskId, requestId } = message;
  let error: string | null = null;
  try {
    await session.manager.terminateBackgroundTask(agentId, taskId);
  } catch (cause) {
    error = getErrorMessage(cause);
  }
  session.emit({
    type: "agent.background_tasks.terminate.response",
    payload: { agentId, taskId, requestId, error },
  });
}

async function cleanTasks(
  session: BackgroundTasksSession,
  message: Extract<SessionInboundMessage, { type: "agent.background_tasks.clean.request" }>,
): Promise<void> {
  const { agentId, requestId } = message;
  let error: string | null = null;
  try {
    await session.manager.cleanBackgroundTasks(agentId);
  } catch (cause) {
    error = getErrorMessage(cause);
  }
  session.emit({
    type: "agent.background_tasks.clean.response",
    payload: { agentId, requestId, error },
  });
}

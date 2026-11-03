export class AgentBackgroundTasksUnavailableError extends Error {
  constructor(readonly agentId: string) {
    super(`Background tasks are unavailable for agent '${agentId}'`);
    this.name = "AgentBackgroundTasksUnavailableError";
  }
}

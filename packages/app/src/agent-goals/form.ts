import type { AgentGoal, AgentGoalUpdate } from "@getpaseo/protocol/agent-goals";

export interface GoalFormState {
  objective: string;
  tokenBudget: string;
  invalidBudget: boolean;
  submission: AgentGoalUpdate | null;
}

export function openGoalForm(goal: AgentGoal | null) {
  const listeners = new Set<() => void>();
  let closed = false;
  let state = deriveGoalForm(goal?.objective ?? "", goal?.tokenBudget?.toString() ?? "");

  function publish(objective: string, tokenBudget: string): void {
    if (closed) return;
    state = deriveGoalForm(objective, tokenBudget);
    for (const listener of listeners) listener();
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setObjective(objective: string) {
      publish(objective, state.tokenBudget);
    },
    setTokenBudget(tokenBudget: string) {
      publish(state.objective, tokenBudget);
    },
    close() {
      closed = true;
      listeners.clear();
    },
  };
}

function deriveGoalForm(objective: string, tokenBudget: string): GoalFormState {
  const budgetText = tokenBudget.trim();
  const budget = budgetText.length ? Number(budgetText) : null;
  const validNumber = budget !== null && Number.isSafeInteger(budget) && budget > 0;
  const invalidBudget = budgetText.length > 0 && (!/^\d+$/.test(budgetText) || !validNumber);
  const canSubmit = objective.trim().length > 0 && !invalidBudget;
  const submission: AgentGoalUpdate | null = canSubmit
    ? { objective: objective.trim(), tokenBudget: budget }
    : null;
  return { objective, tokenBudget, invalidBudget, submission };
}

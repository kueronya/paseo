import { describe, expect, it } from "vitest";
import type { AgentGoalUpdate } from "@getpaseo/protocol/agent-goals";
import { openGoalForm } from "./form";

describe("goal form", () => {
  it("requires an objective and submits an unlimited goal without an invented budget", () => {
    const form = openGoalForm(null);
    expect(form.getState().submission).toBeNull();
    form.setObjective("  Finish the importer  ");
    expect(form.getState().submission).toEqual({
      objective: "Finish the importer",
      tokenBudget: null,
    });
  });

  it.each(["-1", "0", "1.5", "1e4", "no", "9007199254740992"])(
    "rejects invalid budget %s",
    (budget) => {
      const form = openGoalForm({ objective: "Ship", status: "active" });
      form.setTokenBudget(budget);
      expect(form.getState().invalidBudget).toBe(true);
      expect(form.getState().submission).toBeNull();
    },
  );

  it("seeds edits from their own goal and permits removing a budget", () => {
    const first = openGoalForm({ objective: "Ship", status: "paused", tokenBudget: 2000 });
    first.setObjective("Changed");
    first.close();
    const second = openGoalForm({ objective: "Review", status: "active", tokenBudget: 5000 });
    expect(second.getState().objective).toBe("Review");
    expect(second.getState().tokenBudget).toBe("5000");
    second.setTokenBudget("");
    expect(second.getState().submission).toEqual({ objective: "Review", tokenBudget: null });
  });

  it("publishes valid edits and stops publishing after close", () => {
    const form = openGoalForm(null);
    const submissions: Array<AgentGoalUpdate | null> = [];
    form.subscribe(() => submissions.push(form.getState().submission));
    form.setObjective("Ship");
    form.setTokenBudget("12000");
    expect(submissions).toEqual([
      { objective: "Ship", tokenBudget: null },
      { objective: "Ship", tokenBudget: 12000 },
    ]);
    form.close();
    form.setObjective("Ignored");
    expect(submissions).toHaveLength(2);
  });
});

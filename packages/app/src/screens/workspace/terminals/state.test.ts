import { describe, expect, it } from "vitest";
import {
  collectKnownTerminalIds,
  collectAutoOpenTerminalIds,
  reconcilePendingScriptTerminals,
  removeTerminalFromPayload,
  upsertCreatedTerminalPayload,
  type ListTerminalsPayload,
} from "@/screens/workspace/terminals/state";
import type { CreateTerminalResponse } from "@getpaseo/protocol/messages";
import {
  collectAllTabs,
  createDefaultLayout,
  findPaneById,
  reconcileWorkspaceTabs,
  type WorkspaceTabReconcileState,
} from "@/stores/workspace-layout-actions";

function listedTerminal(id: string): ListTerminalsPayload["terminals"][number] {
  return { id, name: id, title: id };
}

function createdTerminal(id: string): NonNullable<CreateTerminalResponse["payload"]["terminal"]> {
  return { id, name: id, cwd: "/repo", title: id };
}

describe("workspace terminal state", () => {
  it.each(["scripts-first", "terminals-first"])(
    "opens an automatically started service once in the background (%s)",
    (order) => {
      const terminal = listedTerminal("service-terminal");
      const scripts = [{ type: "service" as const, terminalId: terminal.id }];
      let state: WorkspaceTabReconcileState = {
        layout: createDefaultLayout(),
        explorerSidebarPaneId: null,
      };
      state = reconcileWorkspaceTabs(state, {
        agentsHydrated: true,
        terminalsHydrated: false,
        activeAgentIds: ["working-agent"],
        autoOpenAgentIds: ["working-agent"],
        autoOpenTerminalIds: [],
      });
      const focusedTabId = findPaneById(
        state.layout.root,
        state.layout.focusedPaneId,
      )?.focusedTabId;
      const updates = [
        {
          terminals: order === "terminals-first" ? [terminal] : [],
          scripts: order === "scripts-first" ? scripts : [],
        },
        { terminals: [terminal], scripts },
        { terminals: [terminal], scripts },
      ];

      for (const update of updates) {
        state = reconcileWorkspaceTabs(state, {
          agentsHydrated: true,
          terminalsHydrated: true,
          activeAgentIds: ["working-agent"],
          autoOpenAgentIds: ["working-agent"],
          knownTerminalIds: update.terminals.map((entry) => entry.id),
          autoOpenTerminalIds: collectAutoOpenTerminalIds({
            terminals: update.terminals,
            scripts: update.scripts,
            pendingScriptTerminalIds: new Map(),
          }),
        });
      }

      const terminalTabs = collectAllTabs(state.layout.root).filter(
        (tab) => tab.target.kind === "terminal",
      );
      expect(terminalTabs.map((tab) => tab.target)).toEqual([
        { kind: "terminal", terminalId: terminal.id },
      ]);
      expect(findPaneById(state.layout.root, state.layout.focusedPaneId)?.focusedTabId).toBe(
        focusedTabId,
      );
    },
  );

  it("keeps pending script terminals until they appear or a fresher list arrives", () => {
    const pending = new Map([
      ["older-than-list", 10],
      ["now-live", 20],
      ["still-pending", 30],
    ]);

    const reconciled = reconcilePendingScriptTerminals(["now-live"], 20)(pending);

    expect(reconciled).toEqual(new Map([["still-pending", 30]]));
  });

  it("returns the same pending map when reconciliation changes nothing", () => {
    const pending = new Map([["still-pending", 30]]);

    const reconciled = reconcilePendingScriptTerminals([], 20)(pending);

    expect(reconciled).toBe(pending);
  });

  it("combines live and pending terminal ids without duplicating script terminals", () => {
    const pendingScriptTerminalIds = new Map([
      ["script-pending", 10],
      ["terminal-1", 10],
    ]);

    expect(
      collectKnownTerminalIds({
        liveTerminalIds: ["terminal-1", "terminal-2"],
        pendingScriptTerminalIds,
      }),
    ).toEqual(["terminal-1", "terminal-2", "script-pending"]);
  });

  it("discovers service and standalone terminals while leaving plain scripts and pending starts explicit", () => {
    expect(
      collectAutoOpenTerminalIds({
        terminals: [
          listedTerminal("standalone"),
          listedTerminal("service-live"),
          listedTerminal("script-live"),
          listedTerminal("service-pending"),
        ],
        scripts: [
          { type: "service", terminalId: "service-live" },
          { type: "script", terminalId: "script-live" },
          { type: "service", terminalId: "service-pending" },
          { type: "service", terminalId: "not-listed" },
        ],
        pendingScriptTerminalIds: new Map([["service-pending", 10]]),
      }),
    ).toEqual(["standalone", "service-live"]);
  });

  it("updates terminal cache entries for created and closed terminals", () => {
    const current: ListTerminalsPayload = {
      cwd: "/repo",
      requestId: "existing",
      terminals: [listedTerminal("terminal-1")],
    };

    expect(
      upsertCreatedTerminalPayload({
        current,
        terminal: createdTerminal("terminal-2"),
        workspaceDirectory: "/repo",
      }),
    ).toEqual({
      cwd: "/repo",
      requestId: "existing",
      terminals: [
        listedTerminal("terminal-1"),
        { id: "terminal-2", name: "terminal-2", title: "terminal-2" },
      ],
    });
    expect(removeTerminalFromPayload("terminal-1")(current)).toEqual({
      cwd: "/repo",
      requestId: "existing",
      terminals: [],
    });
  });
});

import { describe, expect, it } from "vitest";
import { isSidebarTabKind, mergeReorderedStripTabs } from "./model";

describe("sidebar tab placement", () => {
  it("moves agent drafts and subagents together while leaving other types in the strip", () => {
    expect(isSidebarTabKind("draft", ["agents"])).toBe(true);
    expect(isSidebarTabKind("agent", ["agents"])).toBe(true);
    expect(isSidebarTabKind("provider_subagent", ["agents"])).toBe(true);
    expect(isSidebarTabKind("terminal", ["agents"])).toBe(false);
    expect(isSidebarTabKind("file", ["agents", "files"])).toBe(true);
    expect(isSidebarTabKind("new_tab", ["agents", "files"])).toBe(false);
    expect(isSidebarTabKind("agent", [])).toBe(false);
  });
  it("reorders the remaining strip without losing tabs shown in the sidebar", () => {
    const agent = { tabId: "agent" };
    const firstFile = { tabId: "file-a" };
    const terminal = { tabId: "terminal" };
    const secondFile = { tabId: "file-b" };
    expect(
      mergeReorderedStripTabs([agent, firstFile, terminal, secondFile], [secondFile, firstFile]),
    ).toEqual([agent, secondFile, terminal, firstFile]);
    expect(mergeReorderedStripTabs([agent], [])).toEqual([agent]);
  });
});

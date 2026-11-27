/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as layout from "@/constants/layout";
import { AgentControlTrigger } from "./control";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(cleanup);

function TestIcon() {
  return null;
}
function ModeIcon() {
  return <span>Mode icon</span>;
}
function CloseIcon() {
  return <span>Close icon</span>;
}

describe("AgentControlTrigger", () => {
  it("shows a close icon on hover and restores the mode icon when the pointer leaves", () => {
    const onPress = vi.fn();
    const view = render(
      <AgentControlTrigger
        icon={ModeIcon}
        hoverIcon={CloseIcon}
        surface="toolbar"
        label="Plan"
        onPress={onPress}
        accessibilityLabel="Clear plan"
      />,
    );
    const trigger = view.getByRole("button", { name: "Clear plan" });
    expect(view.queryByText("Mode icon")).not.toBeNull();
    fireEvent.mouseEnter(trigger);
    expect(view.queryByText("Close icon")).not.toBeNull();
    expect(view.queryByText("Mode icon")).toBeNull();
    fireEvent.mouseLeave(trigger);
    expect(view.queryByText("Mode icon")).not.toBeNull();
    fireEvent.click(trigger);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
  it("shows the cancel action before a compact web user touches the mode control", () => {
    const compact = vi.spyOn(layout, "useIsCompactFormFactor").mockReturnValue(true);
    try {
      const onPress = vi.fn();
      const view = render(
        <AgentControlTrigger
          icon={ModeIcon}
          hoverIcon={CloseIcon}
          surface="toolbar"
          label="Plan"
          onPress={onPress}
          accessibilityLabel="Clear plan"
        />,
      );
      expect(view.queryByText("Close icon")).not.toBeNull();
      fireEvent.click(view.getByRole("button", { name: "Clear plan" }));
      expect(onPress).toHaveBeenCalledOnce();
    } finally {
      compact.mockRestore();
    }
  });
  it("forwards interaction handlers to the rendered trigger", () => {
    const onPointerEnter = vi.fn();
    const onFocus = vi.fn();
    const onPress = vi.fn();
    const view = render(
      <AgentControlTrigger
        icon={TestIcon}
        surface="toolbar"
        label="Mode"
        onPress={onPress}
        onPointerEnter={onPointerEnter}
        onFocus={onFocus}
        accessibilityLabel="Select mode"
      />,
    );
    const trigger = view.getByRole("button", { name: "Select mode" });

    fireEvent.pointerEnter(trigger);
    fireEvent.focus(trigger);

    expect(onPointerEnter).toHaveBeenCalledTimes(1);
    expect(onFocus).toHaveBeenCalledTimes(1);
  });
});

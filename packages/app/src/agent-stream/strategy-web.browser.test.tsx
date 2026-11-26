import React, { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTENT_MAX_WIDTH } from "@/styles/theme";
import type { StreamItem } from "@/types/stream";
import type { DisclosureTriggerEdge, StreamRenderInput, StreamViewportHandle } from "./strategy";
import { createWebStreamStrategy } from "./strategy-web";
import { buildAgentStreamRenderModel } from "./model";
import { DisclosureRow, useDisclosureHold } from "./disclosure";
import { createToolCallExpansion, type ToolCallExpansion } from "@/tool-calls/expansion";
import { createFindViewport } from "./chat-find/viewport.web";
import { createAssistantSelectionClipboardContent } from "@/assistant-selection-copy/content.web";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const VIEWPORT_HEIGHT = 100;
const ROW_HEIGHT = 40;
const COLLAPSED_TOOL_ROW_STYLE = { height: ROW_HEIGHT };
const EXPANDED_TOOL_ROW_STYLE = { height: 160 };
const TOOL_CODE_STYLE = { margin: 0 };

// A row's height comes from its text, so a disclosure that opens or grows a row is a new item
// for that row, as it is in the app.
function row(index: number, height = ROW_HEIGHT): Extract<StreamItem, { kind: "user_message" }> {
  return {
    kind: "user_message",
    id: `message-${index}`,
    text: String(height),
    timestamp: new Date(`2026-04-20T00:00:${String(index % 60).padStart(2, "0")}.000Z`),
  };
}

const rowStyleByHeight = new Map<number, { height: number }>();

function renderRow(item: StreamItem) {
  const height = item.kind === "user_message" ? Number(item.text) : ROW_HEIGHT;
  let style = rowStyleByHeight.get(height);
  if (!style) {
    style = { height };
    rowStyleByHeight.set(height, style);
  }
  return <div style={style}>{item.id}</div>;
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  host.style.cssText = `display:flex;flex-direction:column;width:500px;height:${VIEWPORT_HEIGHT}px`;
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  window.getSelection()?.removeAllRanges();
  CSS.highlights.delete("long-turn-test");
  host.remove();
});

type OlderHistoryInput = Pick<
  StreamRenderInput,
  "onNearHistoryStart" | "hasOlderHistory" | "olderHistoryProgressKey"
>;

function mountTimeline(
  historyMounted: StreamItem[],
  options: {
    olderHistory?: OlderHistoryInput;
    historyVirtualized?: StreamItem[];
    liveHead?: StreamItem[];
    isMobileBreakpoint?: boolean;
    viewportRef?: React.RefObject<StreamViewportHandle | null>;
    renderRow?: StreamRenderInput["renderers"]["renderHistoryMountedRow"];
  } = {},
) {
  const historyVirtualized = options.historyVirtualized ?? [];
  const liveHead = options.liveHead ?? [];
  const strategy = createWebStreamStrategy({
    isMobileBreakpoint: options.isMobileBreakpoint ?? true,
  });
  const viewportRef = options.viewportRef ?? React.createRef<StreamViewportHandle>();
  const renderer = options.renderRow ?? renderRow;
  const input: StreamRenderInput = {
    agentId: "agent",
    segments: { historyVirtualized, historyMounted, liveHead },
    boundary: {
      hasVirtualizedHistory: historyVirtualized.length > 0,
      hasMountedHistory: historyMounted.length > 0,
      hasLiveHead: liveHead.length > 0,
    },
    renderers: {
      renderHistoryVirtualizedRow: renderer,
      renderHistoryMountedRow: renderer,
      renderLiveHeadRow: renderer,
      renderLiveAuxiliary: () => null,
    },
    listEmptyComponent: null,
    viewportRef,
    routeBottomAnchorRequest: null,
    isAuthoritativeHistoryReady: true,
    onNearBottomChange: () => {},
    onNearHistoryStart: async () => true,
    isLoadingOlderHistory: false,
    hasOlderHistory: false,
    olderHistoryProgressKey: null,
    scrollEnabled: true,
    listStyle: null,
    baseListContentContainerStyle: null,
    forwardListContentContainerStyle: null,
    contentMaxWidth: DEFAULT_CONTENT_MAX_WIDTH,
    ...options.olderHistory,
  };
  const render = (segments: Partial<StreamRenderInput["segments"]>) =>
    root.render(strategy.render({ ...input, segments: { ...input.segments, ...segments } }));
  act(() => render({}));

  const scrollContainer = host.querySelector<HTMLElement>('[data-testid="agent-chat-scroll"]');
  if (!scrollContainer) throw new Error("Expected agent chat scroll container");
  const rowElement = (id: string) => {
    const element = host.querySelector<HTMLElement>(`[data-history-row-id="${id}"]`);
    if (!element) throw new Error(`Expected row ${id}`);
    return element;
  };

  return {
    viewportRef,
    scrollContainer,
    rowElement,
    render: (segments: Partial<StreamRenderInput["segments"]>) => act(() => render(segments)),
    hold: (rowId: string, apply: () => void, triggerEdge: DisclosureTriggerEdge = "top") =>
      act(() => viewportRef.current!.holdRow(rowId, apply, triggerEdge)),
    rowTop: (id: string) =>
      rowElement(id).getBoundingClientRect().top - scrollContainer.getBoundingClientRect().top,
    rowBottom: (id: string) =>
      rowElement(id).getBoundingClientRect().bottom - scrollContainer.getBoundingClientRect().top,
    scrollTo: (top: number) => {
      scrollContainer.scrollTop = top;
    },
    // A wheel listener runs before the browser applies the scroll the wheel causes.
    wheelUpTo: (top: number) => {
      scrollContainer.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -1000 }));
      scrollContainer.scrollTop = top;
    },
    distanceFromEnd: () =>
      scrollContainer.scrollHeight - scrollContainer.clientHeight - scrollContainer.scrollTop,
    scrollTop: () => scrollContainer.scrollTop,
    scrollUp: (distance: number) =>
      act(() => {
        scrollContainer.dispatchEvent(new WheelEvent("wheel", { deltaY: -distance }));
        scrollContainer.scrollTop -= distance;
        scrollContainer.dispatchEvent(new Event("scroll"));
      }),
    // Resize observers and the hold's settle run on animation frames.
    settle: () =>
      act(async () => {
        for (let frame = 0; frame < 4; frame += 1) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      }),
  };
}

function LongTurnTool({ item, expansion }: { item: StreamItem; expansion: ToolCallExpansion }) {
  const open = useSyncExternalStore(
    (listener) => expansion.subscribeCall(item.id, listener),
    () => expansion.isCallExpanded(item.id, false),
  );
  const hold = useDisclosureHold();
  const toggle = React.useCallback(
    () =>
      hold(() => expansion.setCallExpanded({ callId: item.id, expanded: !open, standalone: true })),
    [expansion, hold, item.id, open],
  );
  return (
    <div
      style={open ? EXPANDED_TOOL_ROW_STYLE : COLLAPSED_TOOL_ROW_STYLE}
      data-testid="assistant-message"
    >
      <button type="button" onClick={toggle}>
        {open ? "Collapse" : "Expand"}
      </button>
      <div data-message-text="true">
        <pre style={TOOL_CODE_STYLE}>
          <code>{`needle ${item.id}`}</code>
        </pre>
      </div>
    </div>
  );
}

describe("long-turn DOM virtualization", () => {
  it("pins a multi-row range before a queued selectionchange can run", async () => {
    const tools = createLongTurnTools(1_000);
    const modelFor = (tail: StreamItem[]) =>
      buildAgentStreamRenderModel({
        isTurnActive: true,
        activeTurnStartedAt: new Date(0),
        tail,
        head: [],
        platform: "web",
        isMobileBreakpoint: false,
      });
    const model = modelFor(tools);
    const timeline = mountTimeline(model.segments.historyMounted, {
      historyVirtualized: model.segments.historyVirtualized,
      isMobileBreakpoint: false,
    });
    await timeline.settle();
    const firstRow = timeline.rowElement("tool-980");
    const lastRow = timeline.rowElement("tool-981");
    const range = document.createRange();
    range.setStartBefore(firstRow);
    range.setEndAfter(lastRow);
    const selection = window.getSelection()!;
    selection.addRange(range);
    const selected = selection.toString();
    expect(selected).toContain("tool-980");
    expect(selected).toContain("tool-981");

    timeline.render(modelFor([...tools, ...createLongTurnTools(65, 1_000)]).segments);
    await timeline.settle();

    expect(selection.toString()).toBe(selected);
    expect(firstRow.isConnected).toBe(true);
    expect(lastRow.isConnected).toBe(true);
  });

  it("retains an offscreen selection as tools arrive and releases rows when selection clears", async () => {
    const tools = createLongTurnTools(1_000);
    const modelFor = (tail: StreamItem[]) =>
      buildAgentStreamRenderModel({
        isTurnActive: true,
        activeTurnStartedAt: new Date(0),
        tail,
        head: [],
        platform: "web",
        isMobileBreakpoint: false,
      });
    const model = modelFor(tools);
    const viewportRef = React.createRef<StreamViewportHandle>();
    const timeline = mountTimeline(model.segments.historyMounted, {
      historyVirtualized: model.segments.historyVirtualized,
      isMobileBreakpoint: false,
      viewportRef,
    });
    await timeline.settle();
    act(() => viewportRef.current!.scrollToMessage!("tool-980"));
    await timeline.settle();
    const selectedRow = timeline.rowElement("tool-980");
    const range = document.createRange();
    range.selectNodeContents(selectedRow);
    const selection = window.getSelection()!;
    selection.addRange(range);
    timeline.scrollTo(timeline.scrollContainer.scrollHeight);
    await timeline.settle();
    expect(selection.toString()).toBe("tool-980");

    timeline.render(modelFor([...tools, ...createLongTurnTools(65, 1_000)]).segments);
    await timeline.settle();
    expect(selection.toString()).toBe("tool-980");
    expect(selectedRow.isConnected).toBe(true);
    expect(timeline.rowElement("tool-980")).toBe(selectedRow);

    selection.removeAllRanges();
    await vi.waitFor(() => expect(selectedRow.isConnected).toBe(false));
    expect(host.querySelectorAll("[data-history-row-id]").length).toBeLessThan(110);
  });

  it("bounds 1000 active-turn tools while preserving navigation, find, copy and disclosure state", async () => {
    const tools: StreamItem[] = Array.from({ length: 1000 }, (_, index) => ({
      kind: "tool_call",
      id: `tool-${index}`,
      turnId: "long-turn",
      timestamp: new Date(index * 1000),
      payload: {
        source: "orchestrator",
        data: {
          toolCallId: `tool-${index}`,
          toolName: "Shell",
          arguments: "echo hi",
          status: "completed",
        },
      },
    }));
    const head: Extract<StreamItem, { kind: "assistant_message" }>[] = [
      {
        kind: "assistant_message",
        id: "live",
        turnId: "long-turn",
        timestamp: new Date(1000000),
        text: "Working",
      },
    ];
    const model = buildAgentStreamRenderModel({
      isTurnActive: true,
      activeTurnStartedAt: new Date(0),
      tail: tools,
      head,
      platform: "web",
      isMobileBreakpoint: false,
    });
    expect(model.segments.historyMounted).toHaveLength(60);
    expect(model.segments.historyVirtualized).toHaveLength(940);
    const viewportRef = React.createRef<StreamViewportHandle>();
    const expansion = createToolCallExpansion();
    const renderer = (item: StreamItem) => (
      <DisclosureRow rowId={item.id} viewportRef={viewportRef}>
        <LongTurnTool item={item} expansion={expansion} />
      </DisclosureRow>
    );
    const timeline = mountTimeline(model.segments.historyMounted, {
      historyVirtualized: model.segments.historyVirtualized,
      liveHead: model.segments.liveHead,
      isMobileBreakpoint: false,
      viewportRef,
      renderRow: renderer,
    });
    await timeline.settle();
    expect(timeline.distanceFromEnd()).toBeLessThanOrEqual(1);
    expect(host.querySelectorAll("[data-history-row-id]").length).toBeLessThan(110);
    expect(host.querySelector('[data-history-row-id="tool-0"]')).toBeNull();

    const find = createFindViewport({
      getRoot: () => host,
      highlightName: "long-turn-test",
      getBindings: () => ({
        viewportRef,
        revealLoadedMessage: () => false,
        visibleMessageIds: { has: (id) => id.startsWith("tool-") },
      }),
    });
    let found;
    await act(async () => {
      found = await find.reveal("tool-500", "needle", 0, new AbortController().signal);
    });
    expect(found).toEqual({ occurrence: 0, count: 1 });
    await timeline.settle();
    expect(host.querySelectorAll("[data-history-row-id]").length).toBeLessThan(110);
    const triggerTop = timeline.rowTop("tool-500");
    act(() => timeline.rowElement("tool-500").querySelector("button")!.click());
    await timeline.settle();
    expect(Math.abs(timeline.rowTop("tool-500") - triggerTop)).toBeLessThanOrEqual(1);
    expect(timeline.rowElement("tool-500").textContent).toContain("Collapse");

    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(timeline.rowElement("tool-500").querySelector("code")!);
    selection.addRange(range);
    expect(createAssistantSelectionClipboardContent(selection)?.plainText).toBe("needle tool-500");
    timeline.render({ liveHead: [{ ...head[0], text: "Still working" }] });
    await timeline.settle();
    expect(selection.toString()).toBe("needle tool-500");
    selection.removeAllRanges();

    act(() => viewportRef.current!.scrollToMessage!("tool-10"));
    await vi.waitFor(() =>
      expect(host.querySelector('[data-history-row-id="tool-500"]')).toBeNull(),
    );
    act(() => viewportRef.current!.scrollToMessage!("tool-500"));
    await vi.waitFor(() =>
      expect(timeline.rowElement("tool-500").textContent).toContain("Collapse"),
    );
    await timeline.settle();
    expect(host.querySelectorAll("[data-history-row-id]").length).toBeLessThan(110);
  });
});

function createLongTurnTools(count: number, first = 0): StreamItem[] {
  return Array.from({ length: count }, (_, offset) => {
    const index = first + offset;
    const id = `tool-${index}`;
    return {
      kind: "tool_call",
      id,
      turnId: "long-turn",
      timestamp: new Date(index * 1_000),
      payload: {
        source: "orchestrator",
        data: { toolCallId: id, toolName: "Shell", arguments: "echo hi", status: "completed" },
      },
    };
  });
}

describe("web disclosure hold", () => {
  it.each([{ isMobileBreakpoint: true }, { isMobileBreakpoint: false }])(
    "keeps the reading position when mounted history becomes virtualized (compact: $isMobileBreakpoint)",
    async (options) => {
      const history = Array.from({ length: 80 }, (_, index) => row(index));
      const timeline = mountTimeline(history, options);
      await timeline.settle();
      timeline.scrollUp(600);
      await timeline.settle();
      const offset = timeline.scrollTop();
      const readingTop = timeline.rowTop("message-64");
      expect(offset).toBeGreaterThan(0);

      timeline.render({
        historyVirtualized: history.slice(0, 60),
        historyMounted: history.slice(60),
      });
      await timeline.settle();

      expect(timeline.scrollTop()).toBe(offset);
      expect(timeline.rowTop("message-64")).toBe(readingTop);
    },
  );

  it.each([{ isMobileBreakpoint: true }, { isMobileBreakpoint: false }])(
    "keeps following output when mounted history becomes virtualized at the end (compact: $isMobileBreakpoint)",
    async (options) => {
      const history = Array.from({ length: 80 }, (_, index) => row(index));
      const timeline = mountTimeline(history, options);
      await timeline.settle();

      timeline.render({
        historyVirtualized: history.slice(0, 60),
        historyMounted: history.slice(60),
      });
      await timeline.settle();
      expect(timeline.distanceFromEnd()).toBeLessThanOrEqual(1);

      timeline.render({
        historyVirtualized: history.slice(0, 60),
        historyMounted: history.slice(60),
        liveHead: [row(80)],
      });
      await timeline.settle();
      expect(timeline.distanceFromEnd()).toBeLessThanOrEqual(1);
    },
  );

  it("keeps the trigger's top when an anchored toggle at the bottom opens rows below it, and stops following", async () => {
    const history = [1, 2, 3, 4, 5, 6].map((index) => row(index));
    const timeline = mountTimeline(history);
    await timeline.settle();
    expect(timeline.distanceFromEnd()).toBeLessThanOrEqual(1);
    const triggerTop = timeline.rowTop("message-5");

    timeline.hold("message-5", () =>
      timeline.render({ historyMounted: [...history.slice(0, 5), row(7, 200), history[5]!] }),
    );
    await timeline.settle();
    expect(timeline.rowTop("message-5")).toBe(triggerTop);

    timeline.render({ liveHead: [row(8)] });
    await timeline.settle();
    expect(timeline.rowTop("message-5")).toBe(triggerTop);
  });

  it("keeps the trigger's top when its row grows while following output", async () => {
    const history = [1, 2, 3, 4, 5, 6].map((index) => row(index));
    const timeline = mountTimeline(history);
    await timeline.settle();
    const triggerTop = timeline.rowTop("message-5");

    timeline.hold("message-5", () =>
      timeline.render({ historyMounted: [...history.slice(0, 4), row(5, 240), history[5]!] }),
    );
    await timeline.settle();
    expect(timeline.rowTop("message-5")).toBe(triggerTop);
  });

  // A long message's show more sits under the text it opens, on the bottom edge of its row.
  it("keeps the bottom of a bottom-trigger row through show more and show less while following output", async () => {
    const history = [1, 2, 3, 4, 5, 6].map((index) => row(index));
    const timeline = mountTimeline(history);
    await timeline.settle();
    const triggerBottom = timeline.rowBottom("message-5");

    timeline.hold(
      "message-5",
      () => timeline.render({ historyMounted: [...history.slice(0, 4), row(5, 240), history[5]!] }),
      "bottom",
    );
    await timeline.settle();
    expect(timeline.rowBottom("message-5")).toBe(triggerBottom);

    timeline.hold("message-5", () => timeline.render({ historyMounted: history }), "bottom");
    await timeline.settle();
    expect(timeline.rowBottom("message-5")).toBe(triggerBottom);
  });

  it("keeps the bottom of a bottom-trigger row through show more and show less when scrolled up", async () => {
    const history = [1, 2, 3, 4, 5, 6].map((index) => row(index));
    const timeline = mountTimeline(history);
    await timeline.settle();
    timeline.scrollTo(60);
    await timeline.settle();
    // message-2 is cut off at the top; message-3 is fully in view.
    for (const index of [2, 3]) {
      const triggerBottom = timeline.rowBottom(`message-${index}`);
      const grown = history.map((item, position) =>
        position === index - 1 ? row(index, 240) : item,
      );

      timeline.hold(`message-${index}`, () => timeline.render({ historyMounted: grown }), "bottom");
      await timeline.settle();
      expect(timeline.rowBottom(`message-${index}`)).toBe(triggerBottom);

      timeline.hold(
        `message-${index}`,
        () => timeline.render({ historyMounted: history }),
        "bottom",
      );
      await timeline.settle();
      expect(timeline.rowBottom(`message-${index}`)).toBe(triggerBottom);
    }
  });

  it("resumes following when collapsing an anchored row lands back at the end", async () => {
    const history = [1, 2, 3, 4, 5, 6].map((index) => row(index));
    const timeline = mountTimeline(history);
    await timeline.settle();
    timeline.hold("message-5", () =>
      timeline.render({ historyMounted: [...history.slice(0, 4), row(5, 240), history[5]!] }),
    );
    await timeline.settle();

    timeline.hold("message-5", () => timeline.render({ historyMounted: history }));
    await timeline.settle();

    timeline.render({ liveHead: [row(8)] });
    await timeline.settle();
    expect(timeline.distanceFromEnd()).toBeLessThanOrEqual(1);
  });
});

describe("web history start", () => {
  it("loads older history when an upward wheel lands at the start after the reader stopped following", async () => {
    let olderHistoryLoads = 0;
    const history = [1, 2, 3, 4, 5, 6].map((index) => row(index));
    const timeline = mountTimeline(history, {
      olderHistory: {
        hasOlderHistory: true,
        olderHistoryProgressKey: "epoch:1",
        onNearHistoryStart: async () => {
          olderHistoryLoads += 1;
          return true;
        },
      },
    });
    await timeline.settle();
    // Opening a row at the bottom stops following output without any scroll.
    timeline.hold("message-5", () =>
      timeline.render({ historyMounted: [...history.slice(0, 5), row(7, 200), history[5]!] }),
    );
    await timeline.settle();
    expect(olderHistoryLoads).toBe(0);

    timeline.wheelUpTo(0);
    await timeline.settle();

    expect(olderHistoryLoads).toBe(1);
  });
});

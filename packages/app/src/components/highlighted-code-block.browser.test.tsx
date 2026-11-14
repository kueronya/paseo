import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { getCachedHighlightTokens, MAX_HIGHLIGHT_CHARS } from "@/utils/highlight-cache";
import { RetainedPanel } from "@/components/retained-panel";
import { RetainedChatContent } from "@/panels/retained-chat-content.web";
import { HighlightedCodeBlock } from "./highlighted-code-block";

void testI18n;
let container: HTMLDivElement;
let root: Root;
const codeTextStyle = { backgroundColor: "#222222" };
const inheritedCodeStyles = {
  "#eeeeee": { fontFamily: "monospace", color: "#eeeeee" },
  "#111111": { fontFamily: "monospace", color: "#111111" },
};
beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  window.getSelection()?.removeAllRanges();
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface RenderCodeProps {
  code: string;
  streaming: boolean;
  color?: keyof typeof inheritedCodeStyles;
  language?: string;
  active?: boolean;
}

function render({
  code,
  streaming,
  color = "#eeeeee",
  language = "typescript",
  active,
}: RenderCodeProps) {
  const inheritedStyles = inheritedCodeStyles[color];
  const block = (
    <HighlightedCodeBlock
      code={code}
      streaming={streaming}
      language={language}
      inheritedStyles={inheritedStyles}
      textStyle={codeTextStyle}
    />
  );
  const surface =
    active === undefined ? (
      block
    ) : (
      <RetainedPanel active={active}>
        <RetainedChatContent>{block}</RetainedChatContent>
      </RetainedPanel>
    );
  act(() => root.render(surface));
}

function codeElement(): HTMLElement {
  const code = container.querySelector('[data-paseo-markdown-tag="code"]');
  if (!(code instanceof HTMLElement)) throw new Error("Code did not render");
  return code;
}

function selectFirstLine(code: HTMLElement): Selection {
  const selection = window.getSelection();
  if (!selection) throw new Error("Browser selection is unavailable");
  const range = document.createRange();
  range.setStart(code, 0);
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const newline = node.textContent?.indexOf("\n") ?? -1;
    if (newline >= 0) {
      range.setEnd(node, newline);
      break;
    }
  }
  selection.removeAllRanges();
  selection.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  return selection;
}

async function paintFrames(): Promise<void> {
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

function tokenCount(code: string, ext: string): number {
  const tokens = getCachedHighlightTokens(code, ext);
  if (!tokens) throw new Error("Completed highlight was not cached");
  return tokens.reduce((count, line) => count + line.length, 0);
}

it("keeps revealed code and browser selection exact while tokenization catches up and completes", async () => {
  const first = "const stableLine = 1;\nconst growingLine = '";
  render({ code: first, streaming: true });
  const code = () => container.querySelector('[data-paseo-markdown-tag="code"]')!;
  // Source appears in the committing frame, before scheduled parsing runs.
  expect(code().textContent).toBe(first);
  await vi.waitFor(() => expect(code().querySelectorAll("span").length).toBeGreaterThan(2));
  // Line memoization must not add a DOM/native text wrapper per source line.
  expect(code().querySelector(":scope > span > span")).toBeNull();
  const stableFirstToken = code().firstElementChild!;
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(code(), 0);
  const walker = document.createTreeWalker(code(), NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const newline = node.textContent?.indexOf("\n") ?? -1;
    if (newline >= 0) {
      range.setEnd(node, newline);
      break;
    }
  }
  selection.addRange(range);
  const selected = selection.toString();
  expect(selected).toBe("const stableLine = 1;");
  const next = `${first}current 😀';\nlastCall()`;
  render({ code: next, streaming: true });
  expect(code().textContent).toBe(next);
  expect(selection.toString()).toBe(selected);
  expect(code().firstElementChild).toBe(stableFirstToken);
  render({ code: next, streaming: false, color: "#111111" });
  await vi.waitFor(() => expect(getCachedHighlightTokens(next, "ts")).toBeDefined());
  expect(code().textContent).toBe(next);
  expect(selection.toString()).toBe(selected);
  expect(
    container
      .querySelector('[data-paseo-markdown-language="typescript"]')
      ?.getAttribute("data-paseo-markdown-language"),
  ).toBe("typescript");
  expect(
    container
      .querySelector('[data-paseo-markdown-ignore="true"]')
      ?.getAttribute("data-paseo-markdown-ignore"),
  ).toBe("true");
});

it("preserves first-paint selection and applies the latest coloring only after selection clears", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const firstLine = "const selectedBeforeColoring = 42;";
  const first = `${firstLine}\nconsole.log('initial');`;
  render({ code: first, streaming: true });
  await paintFrames();
  const code = codeElement();
  expect(code.textContent).toBe(first);
  expect(code.querySelectorAll("span")).toHaveLength(2);
  const firstToken = code.firstElementChild;
  const selection = window.getSelection();
  if (!selection) throw new Error("Browser selection is unavailable");
  act(() => {
    selectFirstLine(code);
  });
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(selection.toString()).toBe(firstLine);
  expect(code.firstElementChild).toBe(firstToken);
  expect(code.querySelectorAll("span")).toHaveLength(2);

  const appended = `${first}\nconst extra = 'visible immediately';`;
  render({ code: appended, streaming: true });
  expect(code.textContent).toBe(appended);
  expect(selection.toString()).toBe(firstLine);
  const latest = `${firstLine}\nconst replaced = 'latest';\nconsole.log(replaced);`;
  render({ code: latest, streaming: false, language: "javascript", color: "#111111" });
  expect(code.textContent).toBe(latest);
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(selection.toString()).toBe(firstLine);
  expect(code.firstElementChild).toBe(firstToken);
  expect(code.querySelectorAll("span")).toHaveLength(3);

  act(() => {
    selection.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(code.textContent).toBe(latest);
  expect(code.querySelectorAll("span")).toHaveLength(tokenCount(latest, "js"));
});

it("keeps token nodes stable from pointer-down until the selection gesture ends", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const source = "const pointerSelection = 42;\nconsole.log(pointerSelection);";
  render({ code: source, streaming: true });
  const code = codeElement();
  const firstToken = code.firstElementChild;
  act(() => {
    code.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 7, button: 0 }));
    code.dispatchEvent(new Event("selectstart", { bubbles: true }));
  });
  render({ code: source, streaming: false });
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(code.textContent).toBe(source);
  expect(code.firstElementChild).toBe(firstToken);
  expect(code.querySelectorAll("span")).toHaveLength(2);
  act(() => {
    document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 7 }));
  });
  expect(code.querySelectorAll("span")).toHaveLength(tokenCount(source, "ts"));
});

it("detaches hidden-panel selection listeners and preserves selected nodes through restoration", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const added = vi.spyOn(document, "addEventListener");
  const removed = vi.spyOn(document, "removeEventListener");
  const firstLine = "const retainedSelection = 7;";
  const source = `${firstLine}\nconsole.log(retainedSelection);`;
  render({ code: source, streaming: true, active: true });
  const code = codeElement();
  const firstToken = code.firstElementChild;
  const listeners = added.mock.calls
    .filter(([type]) => type === "selectionchange")
    .map(([, listener]) => listener);
  expect(listeners).toHaveLength(1);
  act(() => selectFirstLine(code));
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  render({ code: source, streaming: false, active: false });
  await paintFrames();
  expect(code.firstElementChild).toBe(firstToken);
  expect(
    removed.mock.calls.filter(
      ([type, listener]) => type === "selectionchange" && listeners.includes(listener),
    ),
  ).toHaveLength(1);

  render({ code: source, streaming: false, active: true });
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(window.getSelection()?.toString()).toBe(firstLine);
  expect(code.firstElementChild).toBe(firstToken);
  expect(added.mock.calls.filter(([type]) => type === "selectionchange")).toHaveLength(2);
  act(() => {
    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(code.querySelectorAll("span")).toHaveLength(tokenCount(source, "ts"));
});

it("keeps oversized streamed source in one plain fragment", () => {
  const source = "line\n".repeat(MAX_HIGHLIGHT_CHARS / 4) + "last();";
  render({ code: source, streaming: true });
  const code = codeElement();
  expect(code.textContent).toBe(source);
  expect(code.querySelectorAll("span")).toHaveLength(1);
  render({ code: source, streaming: false });
  expect(code.textContent).toBe(source);
  expect(code.querySelectorAll("span")).toHaveLength(1);
});

it("keeps unlabelled streamed source in one plain fragment", () => {
  const source = "plain log line\n".repeat(1000) + "last line";
  render({ code: source, streaming: true, language: "" });
  const code = codeElement();
  expect(code.textContent).toBe(source);
  expect(code.querySelectorAll("span")).toHaveLength(1);
  render({ code: source, streaming: false, language: "" });
  expect(code.textContent).toBe(source);
  expect(code.querySelectorAll("span")).toHaveLength(1);
});

it("retains selected colored nodes when the language clears until selection releases", async () => {
  const firstLine = "const languageSelection = 42;";
  const source = `${firstLine}\nconsole.log(languageSelection);`;
  render({ code: source, streaming: true });
  const code = codeElement();
  await vi.waitFor(() => expect(code.querySelectorAll("span").length).toBeGreaterThan(2));
  const firstToken = code.firstElementChild;
  act(() => selectFirstLine(code));
  render({ code: source, streaming: false, language: "" });
  expect(code.textContent).toBe(source);
  expect(window.getSelection()?.toString()).toBe(firstLine);
  expect(code.firstElementChild).toBe(firstToken);
  act(() => {
    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(code.textContent).toBe(source);
  expect(code.querySelectorAll("span")).toHaveLength(1);
});

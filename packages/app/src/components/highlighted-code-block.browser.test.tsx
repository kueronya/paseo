import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import { getCachedHighlightTokens } from "@/utils/highlight-cache";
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
});

function render(
  code: string,
  streaming: boolean,
  color: keyof typeof inheritedCodeStyles = "#eeeeee",
) {
  const inheritedStyles = inheritedCodeStyles[color];
  act(() =>
    root.render(
      <HighlightedCodeBlock
        code={code}
        streaming={streaming}
        language="typescript"
        inheritedStyles={inheritedStyles}
        textStyle={codeTextStyle}
      />,
    ),
  );
}

it("keeps revealed code and browser selection exact while tokenization catches up and completes", async () => {
  const first = "const stableLine = 1;\nconst growingLine = '";
  render(first, true);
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
  render(next, true);
  expect(code().textContent).toBe(next);
  expect(selection.toString()).toBe(selected);
  expect(code().firstElementChild).toBe(stableFirstToken);
  render(next, false, "#111111");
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

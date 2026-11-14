import React, { act, useCallback, useMemo, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditingTextInput as ComposerTextInput } from "@/components/ui/text-input/text-input.web";
import type { EditingTextInputHandle as ComposerTextInputHandle } from "@/components/ui/text-input";
import { useComposerHeight } from "./height.web";

interface MountedSurface {
  root: Root;
  container: HTMLDivElement;
}

interface MountedInput extends MountedSurface {
  textarea: HTMLTextAreaElement;
  inputRef: React.MutableRefObject<ComposerTextInputHandle | null>;
}

interface TextRecorder {
  changes: string[];
  onChangeText: (text: string) => void;
}

const mountedInputs: MountedSurface[] = [];
const VISIBLE_MEASURED_INPUT_STYLE: React.CSSProperties = { display: "block" };
const HIDDEN_MEASURED_INPUT_STYLE: React.CSSProperties = { display: "none" };

interface MeasuredInputProps {
  width?: number;
  hidden?: boolean;
  fullscreen?: boolean;
  maxHeight?: number;
  onLines?: (lines: number) => void;
}

function MeasuredInput({
  width = 220,
  hidden = false,
  fullscreen = false,
  maxHeight = 108,
  onLines,
}: MeasuredInputProps) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const text = useRef("");
  const getText = useCallback(() => text.current, []);
  const height = useComposerHeight({
    textareaRef: textarea,
    getText,
    minHeight: 28,
    maxHeight,
    onRenderedLinesChange: onLines,
    presentationKey: fullscreen,
  });
  const measuredHeight = height.style.height;
  const inputStyle = useMemo<React.CSSProperties>(() => {
    if (typeof measuredHeight !== "number") throw new Error("Expected a numeric composer height");
    return {
      height: measuredHeight,
      minHeight: 28,
      maxHeight,
      width,
      font: "14px / 20px monospace",
      padding: 4,
      border: 0,
      boxSizing: "border-box",
      resize: "none",
    };
  }, [maxHeight, measuredHeight, width]);
  const changeHeightForText = height.mode === "measured" ? height.onTextChange : undefined;
  const resetHeight = height.mode === "measured" ? height.reset : undefined;
  const handleInput = useCallback(
    (event: React.FormEvent<HTMLTextAreaElement>) => {
      const next = event.currentTarget.value;
      changeHeightForText?.(text.current, next);
      text.current = next;
    },
    [changeHeightForText],
  );
  const handleReset = useCallback(() => {
    text.current = "";
    if (textarea.current) textarea.current.value = "";
    resetHeight?.();
  }, [resetHeight]);
  return (
    <div style={hidden ? HIDDEN_MEASURED_INPUT_STYLE : VISIBLE_MEASURED_INPUT_STYLE}>
      <textarea ref={textarea} style={inputStyle} onInput={handleInput} />
      <button type="button" onClick={handleReset}>
        Reset
      </button>
    </div>
  );
}

interface MountedMeasuredInput extends MountedSurface {
  textarea: HTMLTextAreaElement;
}

function mountMeasuredInput(props: MeasuredInputProps = {}): MountedMeasuredInput {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<MeasuredInput {...props} />));
  const textarea = container.querySelector("textarea");
  if (!textarea) throw new Error("Measured input did not render");
  const mounted = { root, container, textarea };
  mountedInputs.push(mounted);
  return mounted;
}

function mountInput(
  onChangeText: (text: string) => void,
  inputRef: React.MutableRefObject<ComposerTextInputHandle | null> = React.createRef(),
): MountedInput {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <ComposerTextInput
        ref={inputRef}
        initialValue=""
        multiline={true}
        onChangeText={onChangeText}
        testID="composer-input"
      />,
    );
  });

  const textarea = container.querySelector("textarea");
  if (!textarea) {
    throw new Error("Composer text input did not render a textarea");
  }

  const mounted = { root, container, textarea, inputRef };
  mountedInputs.push(mounted);
  return mounted;
}

function dispatchComposition(
  textarea: HTMLTextAreaElement,
  type: "compositionstart" | "compositionend",
) {
  textarea.dispatchEvent(new CompositionEvent(type, { bubbles: true }));
}

function typeFromIme(textarea: HTMLTextAreaElement, text: string): void {
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  if (!valueSetter) {
    throw new Error("HTML textarea value setter is unavailable");
  }
  valueSetter.call(textarea, text);
  textarea.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
}

function ignoreTextChange(): void {}

function createTextRecorder(): TextRecorder {
  const changes: string[] = [];
  return {
    changes,
    onChangeText: (text) => changes.push(text),
  };
}

afterEach(() => {
  for (const mounted of mountedInputs.splice(0)) {
    act(() => mounted.root.unmount());
    mounted.container.remove();
  }
});

describe("composer height measurement", () => {
  it("commits a grown height in the measurement frame before paint", async () => {
    const { textarea } = mountMeasuredInput({ maxHeight: 1_000 });
    act(() => typeFromIme(textarea, "one\ntwo\nthree\nfour\nfive\nsix"));
    expect(textarea.style.height).toBe("28px");

    const firstFrameHeight = await new Promise<number>((resolve) => {
      requestAnimationFrame(() => resolve(textarea.clientHeight));
    });

    expect(firstFrameHeight).toBe(128);
    expect(textarea.scrollHeight).toBe(128);
  });

  it("publishes typed text immediately and measures only the latest edit before paint", async () => {
    const onLines = vi.fn<(lines: number) => void>();
    const { textarea } = mountMeasuredInput({ onLines });
    onLines.mockClear();
    const finalText = "one\ntwo\nthree\nfour\nfive\nsix";
    act(() => {
      typeFromIme(textarea, "one\ntwo");
      typeFromIme(textarea, "one\ntwo\nthree");
      typeFromIme(textarea, finalText);
    });

    expect(textarea.value).toBe(finalText);
    expect(textarea.style.height).toBe("28px");
    expect(onLines).not.toHaveBeenCalled();
    await expect.poll(() => textarea.style.height).toBe("108px");
    // A native scrollbar can change clientWidth and legitimately trigger an
    // additional ResizeObserver measurement. No intermediate edit is measured.
    expect(new Set(onLines.mock.calls.map(([lines]) => lines))).toEqual(new Set([6]));
  });

  it("does not restore a queued height after the draft is reset", async () => {
    const onLines = vi.fn<(lines: number) => void>();
    const { container, textarea } = mountMeasuredInput({ onLines });
    act(() => typeFromIme(textarea, "one\ntwo\nthree"));
    await expect.poll(() => textarea.style.height).toBe("68px");
    onLines.mockClear();
    act(() => {
      typeFromIme(textarea, "one\ntwo\nthree\nfour\nfive\nsix");
      container.querySelector("button")?.click();
    });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    expect(textarea.value).toBe("");
    expect(textarea.style.height).toBe("28px");
    expect(new Set(onLines.mock.calls.map(([lines]) => lines))).toEqual(new Set([1]));
  });

  it("keeps wrapping, Unicode and trailing-newline geometry current after width changes", async () => {
    const mounted = mountMeasuredInput({ width: 220, maxHeight: 1_000 });
    act(() => typeFromIme(mounted.textarea, "你好🙂 café ".repeat(14) + "\n"));
    await expect.poll(() => Number.parseFloat(mounted.textarea.style.height)).toBeGreaterThan(28);
    const wideHeight = Number.parseFloat(mounted.textarea.style.height);

    act(() => mounted.root.render(<MeasuredInput width={110} maxHeight={1_000} />));
    await expect
      .poll(() => Number.parseFloat(mounted.textarea.style.height))
      .toBeGreaterThan(wideHeight);
    expect(mounted.textarea.clientHeight).toBe(mounted.textarea.scrollHeight);
  });

  it("retains hidden geometry and remeasures when the panel returns", async () => {
    const mounted = mountMeasuredInput();
    act(() => typeFromIme(mounted.textarea, "one\ntwo\nthree"));
    await expect.poll(() => mounted.textarea.style.height).toBe("68px");

    act(() => mounted.root.render(<MeasuredInput hidden fullscreen maxHeight={40} />));
    expect(mounted.textarea.style.height).toBe("68px");
    act(() => mounted.root.render(<MeasuredInput fullscreen maxHeight={40} />));
    await expect.poll(() => mounted.textarea.style.height).toBe("40px");
    expect(mounted.textarea.value).toBe("one\ntwo\nthree");
  });
});

describe("ComposerTextInput web IME composition", () => {
  it("resets the composer text while preserving focus", () => {
    const mounted = mountInput(ignoreTextChange);
    act(() => {
      mounted.inputRef.current?.focus();
      typeFromIme(mounted.textarea, "line one\nline two");
    });

    act(() => mounted.inputRef.current?.reset());

    expect(mounted.textarea.value).toBe("");
    expect(mounted.inputRef.current?.getText()).toBe("");
    expect(document.activeElement).toBe(mounted.textarea);
  });

  it("keeps its editing handle and selection across a rerender during composition", () => {
    const recorder = createTextRecorder();
    const mounted = mountInput(recorder.onChangeText);
    const handle = mounted.inputRef.current;
    act(() => {
      handle?.focus();
      dispatchComposition(mounted.textarea, "compositionstart");
      typeFromIme(mounted.textarea, "你好");
      mounted.textarea.setSelectionRange(1, 2);
      mounted.root.render(
        <ComposerTextInput
          ref={mounted.inputRef}
          initialValue="stale publication"
          multiline
          onChangeText={recorder.onChangeText}
          placeholder="updated presentation"
        />,
      );
    });
    expect(mounted.inputRef.current).toBe(handle);
    expect(handle?.getNativeRef()).toBe(mounted.textarea);
    expect([mounted.textarea.selectionStart, mounted.textarea.selectionEnd]).toEqual([1, 2]);
    expect(document.activeElement).toBe(mounted.textarea);
    expect(recorder.changes).toEqual([]);
    act(() => dispatchComposition(mounted.textarea, "compositionend"));
    expect(recorder.changes).toEqual(["你好"]);
    expect(handle?.getText()).toBe("你好");
  });

  it("keeps locally typed text when its parent rerenders with a stale value", () => {
    const recorder = createTextRecorder();
    const mounted = mountInput(recorder.onChangeText);

    act(() => {
      typeFromIme(mounted.textarea, "locally typed");
      mounted.root.render(
        <ComposerTextInput
          initialValue=""
          multiline={true}
          onChangeText={recorder.onChangeText}
          placeholder="rerender with stale publication"
          testID="composer-input"
        />,
      );
    });

    expect(mounted.textarea.value).toBe("locally typed");
    expect(recorder.changes).toEqual(["locally typed"]);
  });

  it("keeps the DOM-owned candidate during composition and reports the committed text", () => {
    const recorder = createTextRecorder();
    const mounted = mountInput(recorder.onChangeText);

    act(() => {
      dispatchComposition(mounted.textarea, "compositionstart");
      mounted.textarea.value = "你好";
      mounted.root.render(
        <ComposerTextInput
          initialValue=""
          multiline={true}
          onChangeText={recorder.onChangeText}
          placeholder="rerender while composing"
          testID="composer-input"
        />,
      );
    });

    expect(mounted.textarea.value).toBe("你好");

    act(() => {
      dispatchComposition(mounted.textarea, "compositionend");
    });

    expect(recorder.changes).toEqual(["你好"]);
  });

  it("keeps the latest candidate across consecutive compositions", () => {
    const mounted = mountInput(ignoreTextChange);

    act(() => {
      dispatchComposition(mounted.textarea, "compositionstart");
      mounted.textarea.value = "你";
      dispatchComposition(mounted.textarea, "compositionend");
      dispatchComposition(mounted.textarea, "compositionstart");
      mounted.textarea.value = "你好";
      mounted.root.render(
        <ComposerTextInput
          initialValue="你"
          multiline={true}
          onChangeText={ignoreTextChange}
          placeholder="second composition"
          testID="composer-input"
        />,
      );
    });

    expect(mounted.textarea.value).toBe("你好");
  });

  it("defers Korean IME input events until composition commits", () => {
    const changes: string[] = [];
    const mounted = mountInput((text) => changes.push(text));

    act(() => {
      dispatchComposition(mounted.textarea, "compositionstart");
      typeFromIme(mounted.textarea, "ㅎ");
      typeFromIme(mounted.textarea, "하");
      typeFromIme(mounted.textarea, "한");
    });

    expect(changes).toEqual([]);

    act(() => {
      dispatchComposition(mounted.textarea, "compositionend");
    });

    expect(changes).toEqual(["한"]);
  });

  it("reads the live DOM value for send-path text extraction during composition", () => {
    const inputRef = React.createRef<ComposerTextInputHandle>();
    const mounted = mountInput(ignoreTextChange, inputRef);
    let queuedText = "";

    act(() => {
      dispatchComposition(mounted.textarea, "compositionstart");
      typeFromIme(mounted.textarea, "old한");
      queuedText = mounted.inputRef.current?.getText() ?? "";
    });

    expect(queuedText).toBe("old한");
    expect(mounted.textarea.value).toBe("old한");

    act(() => {
      mounted.inputRef.current?.replaceText("");
    });

    expect(mounted.textarea.value).toBe("");
  });
});

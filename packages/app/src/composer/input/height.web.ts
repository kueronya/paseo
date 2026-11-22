import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { RefObject } from "react";
import type { ComposerHeightResult } from "./height.types";

interface ComposerHeightArgs {
  getText: () => string;
  textareaRef: RefObject<HTMLElement | null>;
  minHeight: number;
  maxHeight: number;
  onRenderedLinesChange?: (lines: number) => void;
  presentationKey?: boolean;
}

interface MeasurementOptions {
  beforePaint?: boolean;
}

const COPIED_STYLES = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "fontVariant",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "textTransform",
  "textIndent",
  "whiteSpace",
  "wordWrap",
  "overflowWrap",
  "wordBreak",
  "tabSize",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
] as const;

export function useComposerHeight({
  getText,
  textareaRef,
  minHeight,
  maxHeight,
  onRenderedLinesChange,
  presentationKey,
}: ComposerHeightArgs): ComposerHeightResult {
  const [height, setHeight] = useState(minHeight);
  const heightRef = useRef(minHeight);
  const paramsRef = useRef({ getText, minHeight, maxHeight, onRenderedLinesChange });
  paramsRef.current = { getText, minHeight, maxHeight, onRenderedLinesChange };
  const mirrorRef = useRef<HTMLTextAreaElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const pendingTextRef = useRef<string | null>(null);

  const cancelMeasurement = useCallback(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    pendingTextRef.current = null;
  }, []);

  const setBoundedHeight = useCallback((nextHeight: number, options?: MeasurementOptions) => {
    const { minHeight: currentMin, maxHeight: currentMax } = paramsRef.current;
    const bounded = Math.max(currentMin, Math.min(currentMax, nextHeight));
    if (Math.abs(heightRef.current - bounded) < 1) return;
    heightRef.current = bounded;
    if (options?.beforePaint) {
      // A default-priority React update from rAF can commit after that frame paints.
      flushSync(() => setHeight(bounded));
    } else {
      setHeight(bounded);
    }
  }, []);

  const measure = useCallback(
    (text: string, options?: MeasurementOptions) => {
      const mirror = mirrorRef.current;
      const source = textareaRef.current;
      if (!mirror || !source || typeof window === "undefined") return;
      const sourceWidth = source.clientWidth;
      if (sourceWidth <= 0 || source.clientHeight <= 0) return;

      const computedStyle = window.getComputedStyle(source);
      for (const property of COPIED_STYLES) {
        const value = computedStyle[property];
        if (mirror.style[property] !== value) mirror.style[property] = value;
      }
      const width = `${sourceWidth}px`;
      if (mirror.style.width !== width) mirror.style.width = width;
      mirror.value = text.endsWith("\n") ? `${text} ` : text;
      const padding =
        parseFloat(computedStyle.paddingTop) + parseFloat(computedStyle.paddingBottom);
      const lineHeight = parseFloat(computedStyle.lineHeight);
      const measuredHeight = mirror.scrollHeight;
      if (lineHeight > 0)
        paramsRef.current.onRenderedLinesChange?.(
          Math.round((measuredHeight - padding) / lineHeight),
        );
      setBoundedHeight(measuredHeight, options);
    },
    [setBoundedHeight, textareaRef],
  );

  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    const mirror = document.createElement("textarea");
    mirror.setAttribute("aria-hidden", "true");
    mirror.setAttribute("tabindex", "-1");
    mirror.readOnly = true;
    mirror.rows = 1;
    Object.assign(mirror.style, {
      position: "absolute",
      top: "0",
      left: "0",
      visibility: "hidden",
      pointerEvents: "none",
      overflow: "hidden",
      border: "0",
      margin: "0",
      resize: "none",
      zIndex: "-1",
      boxSizing: "border-box",
      contain: "layout style paint",
    });
    document.body.appendChild(mirror);
    mirrorRef.current = mirror;
    measure(paramsRef.current.getText());
    return () => {
      cancelMeasurement();
      mirror.remove();
      mirrorRef.current = null;
    };
  }, [cancelMeasurement, measure]);

  useLayoutEffect(() => {
    cancelMeasurement();
    measure(getText());
  }, [maxHeight, minHeight, getText, measure, presentationKey, cancelMeasurement]);

  useEffect(() => {
    const source = textareaRef.current;
    if (!source || typeof ResizeObserver === "undefined") return;
    let previousWidth: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      // Hint padding changes the width text wraps at even when clientWidth stays fixed.
      const nextWidth = entry.contentRect.width;
      if (nextWidth === previousWidth) return;
      previousWidth = nextWidth;
      measure(paramsRef.current.getText());
    });
    observer.observe(source);
    return () => observer.disconnect();
  }, [measure, textareaRef, presentationKey]);

  const onTextChange = useCallback(
    (_previousText: string, nextText: string) => {
      pendingTextRef.current = nextText;
      if (frameRef.current !== null) return;
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null;
        const text = pendingTextRef.current;
        pendingTextRef.current = null;
        if (text !== null) measure(text, { beforePaint: true });
      });
    },
    [measure],
  );
  const reset = useCallback(() => {
    cancelMeasurement();
    setBoundedHeight(minHeight);
    if (paramsRef.current.getText() === "") {
      paramsRef.current.onRenderedLinesChange?.(1);
    }
  }, [cancelMeasurement, minHeight, setBoundedHeight]);
  const style = useMemo(() => ({ height, minHeight, maxHeight }), [height, maxHeight, minHeight]);

  return {
    mode: "measured",
    style,
    scrollEnabled: height >= maxHeight,
    onTextChange,
    reset,
  };
}

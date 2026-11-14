import { useMemo, useSyncExternalStore, type RefObject } from "react";
import { useRetainedPanelActive } from "@/components/retained-panel";
import type { CodeHighlightSelectionInput } from "./use-code-highlight-selection.types";

const noSelection = () => false;
const noSubscription = () => () => {};

function observeCodeSelection(codeRef: RefObject<unknown>) {
  let pointerId: number | null = null;
  let startingSelection = false;

  function element(): HTMLElement | null {
    const current = codeRef.current;
    return typeof HTMLElement !== "undefined" && current instanceof HTMLElement ? current : null;
  }

  function contains(target: EventTarget | null): boolean {
    return target instanceof Node && Boolean(element()?.contains(target));
  }

  function getSnapshot(): boolean {
    const code = element();
    if (!code?.isConnected) return false;
    if (pointerId !== null || startingSelection) return true;
    const selection = code.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed) return false;
    for (let index = 0; index < selection.rangeCount; index++) {
      if (selection.getRangeAt(index).intersectsNode(code)) return true;
    }
    return false;
  }

  function subscribe(notify: () => void): () => void {
    const code = element();
    if (!code) return () => {};
    const document = code.ownerDocument;
    const window = document.defaultView;
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || !contains(event.target)) return;
      pointerId = event.pointerId;
      notify();
    };
    const onSelectStart = (event: Event) => {
      if (!contains(event.target)) return;
      startingSelection = true;
      notify();
    };
    const onPointerEnd = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      pointerId = null;
      startingSelection = false;
      notify();
    };
    const onSelectionChange = () => {
      if (pointerId === null) startingSelection = false;
      notify();
    };
    const onKeyUp = () => {
      if (pointerId === null) startingSelection = false;
      notify();
    };
    const onBlur = () => {
      pointerId = null;
      startingSelection = false;
      notify();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("selectstart", onSelectStart, true);
    document.addEventListener("pointerup", onPointerEnd, true);
    document.addEventListener("pointercancel", onPointerEnd, true);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("keyup", onKeyUp, true);
    window?.addEventListener("blur", onBlur);
    return () => {
      pointerId = null;
      startingSelection = false;
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("selectstart", onSelectStart, true);
      document.removeEventListener("pointerup", onPointerEnd, true);
      document.removeEventListener("pointercancel", onPointerEnd, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("keyup", onKeyUp, true);
      window?.removeEventListener("blur", onBlur);
    };
  }

  return { getSnapshot, subscribe };
}

export function useCodeHighlightSelection({
  codeRef,
  enabled,
}: CodeHighlightSelectionInput): boolean {
  const active = useRetainedPanelActive();
  const selection = useMemo(() => observeCodeSelection(codeRef), [codeRef]);
  return useSyncExternalStore(
    enabled && active ? selection.subscribe : noSubscription,
    enabled ? selection.getSnapshot : noSelection,
    noSelection,
  );
}

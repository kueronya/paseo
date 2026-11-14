import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { highlightToKeyedLines } from "@/utils/highlight-cache";
import {
  projectHighlightedCode,
  projectCodeSource,
  StreamingCodeHighlighter,
  type HighlightedCodeRevision,
} from "@/utils/streaming-code-highlight";
import { useCodeHighlightSelection } from "./use-code-highlight-selection";

interface CodeHighlightInput {
  code: string;
  ext: string | null;
  streaming: boolean;
  codeRef: RefObject<unknown>;
}

export function useCodeHighlight({ code, ext, streaming, codeRef }: CodeHighlightInput) {
  // Completion must finish the budgeted parse rather than switch back to a synchronous one.
  const budgeted = useRef(streaming);
  if (streaming) budgeted.current = true;
  const useBudget = budgeted.current;
  const selectionHeld = useCodeHighlightSelection({ codeRef, enabled: useBudget });
  const presented = useRef<HighlightedCodeRevision | null>(null);
  const [revision, setRevision] = useState<HighlightedCodeRevision | null>(null);
  const [highlighter] = useState(() => new StreamingCodeHighlighter(setRevision));
  useEffect(() => {
    if (budgeted.current) highlighter.request(code, ext, streaming);
  }, [code, ext, highlighter, streaming]);
  useEffect(() => () => highlighter.cancel(), [highlighter]);
  const lines = useMemo(() => {
    if (!useBudget) return highlightToKeyedLines(code, ext);
    if (selectionHeld && presented.current)
      return projectCodeSource(code, presented.current, ext === null);
    return (
      projectHighlightedCode(revision, code, ext) ?? projectCodeSource(code, null, ext === null)
    );
  }, [code, ext, revision, useBudget, selectionHeld]);
  // Retain the committed text nodes while a selection or drag owns them. A suspended
  // render must not replace this checkpoint with a presentation that never painted.
  useLayoutEffect(() => {
    presented.current = lines ? { code, ext: ext ?? "", lines } : null;
  }, [code, ext, lines]);
  return lines;
}

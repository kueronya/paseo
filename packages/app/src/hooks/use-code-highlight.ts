import { useEffect, useMemo, useRef, useState } from "react";
import { highlightToKeyedLines } from "@/utils/highlight-cache";
import {
  projectHighlightedCode,
  StreamingCodeHighlighter,
  type HighlightedCodeRevision,
} from "@/utils/streaming-code-highlight";

export function useCodeHighlight(code: string, ext: string | null, streaming: boolean) {
  // Completion must finish the budgeted parse rather than switch back to a synchronous one.
  const budgeted = useRef(streaming);
  if (streaming) budgeted.current = true;
  const useBudget = budgeted.current;
  const [revision, setRevision] = useState<HighlightedCodeRevision | null>(null);
  const [highlighter] = useState(() => new StreamingCodeHighlighter(setRevision));
  useEffect(() => {
    if (budgeted.current) highlighter.request(code, ext, streaming);
  }, [code, ext, highlighter, streaming]);
  useEffect(() => () => highlighter.cancel(), [highlighter]);
  return useMemo(
    () =>
      useBudget ? projectHighlightedCode(revision, code, ext) : highlightToKeyedLines(code, ext),
    [code, ext, revision, useBudget],
  );
}

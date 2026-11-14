import type { RefObject } from "react";

export interface CodeHighlightSelectionInput {
  codeRef: RefObject<unknown>;
  enabled: boolean;
}

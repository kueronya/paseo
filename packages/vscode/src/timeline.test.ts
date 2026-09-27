import { expect, test } from "vitest";
import { mergeTimelineEntries } from "./timeline";
import type { TimelineEntry } from "./messages";

function entry(seqStart: number, seqEnd: number, text: string): TimelineEntry {
  return {
    provider: "codex",
    timestamp: "2026-09-25T00:00:00Z",
    seqStart,
    seqEnd,
    sourceSeqRanges: [{ startSeq: seqStart, endSeq: seqEnd }],
    collapsed: [],
    item: { type: "assistant_message", text },
  };
}

test("replaces overlapping projected messages while retaining earlier loaded history", () => {
  const older = entry(1, 2, "Earlier answer");
  const partial = entry(3, 4, "Hello");
  const completed = entry(3, 7, "Hello, world");
  expect(mergeTimelineEntries([older, partial], [completed])).toEqual([older, completed]);
  expect(mergeTimelineEntries([older, completed], [completed])).toEqual([older, completed]);
});

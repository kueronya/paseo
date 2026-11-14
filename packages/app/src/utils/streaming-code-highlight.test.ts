import { describe, expect, it } from "vitest";
import { highlightCode } from "@getpaseo/highlight";
import { getCachedHighlightTokens, type KeyedLine } from "./highlight-cache";
import {
  projectHighlightedCode,
  StreamingCodeHighlighter,
  type HighlightedCodeRevision,
} from "./streaming-code-highlight";

function text(lines: KeyedLine[] | null): string | null {
  return (
    lines?.map((line) => line.tokens.map(({ token }) => token.text).join("")).join("\n") ?? null
  );
}

function tokens(lines: KeyedLine[]) {
  return lines.map((line) => line.tokens.map(({ token }) => token));
}

function harness() {
  const yields: Array<() => void> = [];
  const revisions: HighlightedCodeRevision[] = [];
  const highlighter = new StreamingCodeHighlighter(
    (revision) => {
      if (revision) revisions.push(revision);
    },
    () => new Promise((resolve) => yields.push(resolve)),
  );
  async function drain() {
    // Promise continuations may enqueue another budgeted slice. No fake grammar or clock.
    for (let idle = 0; idle < 4; ) {
      const resume = yields.shift();
      if (resume) {
        resume();
        idle = 0;
      } else idle++;
      await Promise.resolve();
    }
  }
  return { highlighter, revisions, yields, drain };
}

describe("streaming code highlighting", () => {
  it("defers parsing and coalesces reveal frames without losing the final highlighting", async () => {
    const { highlighter, revisions, yields, drain } = harness();
    const first = "const streamingHighlightStart = 1;";
    const final = `${first}\nconst finalValue = 'done';`;
    highlighter.request(first, "ts", true);
    highlighter.request(`${first}\nconst`, "ts", true);
    highlighter.request(final, "ts", false);
    expect(revisions).toEqual([]);
    expect(yields).toHaveLength(1);
    await drain();
    expect(revisions.map((revision) => revision.code)).toEqual([first, final]);
    const result = revisions.at(-1)!;
    expect(text(result.lines)).toBe(final);
    expect(tokens(result.lines)).toEqual(highlightCode(final, "x.ts"));
    expect(getCachedHighlightTokens(first, "ts")).toBeUndefined();
    expect(getCachedHighlightTokens(final, "ts")).toBeDefined();
    expect(result.lines[0]).toBe(revisions[0].lines[0]);
  });

  it("always projects the exact current source while preserving unchanged token lines", async () => {
    const { highlighter, revisions, drain } = harness();
    const first = 'const earlierLine = 1;\nconst text = "';
    highlighter.request(first, "ts", true);
    await drain();
    const revision = revisions.at(-1)!;
    const next = `${first}emoji 😀";\n\nnextLine()`;
    const projected = projectHighlightedCode(revision, next, "ts");
    expect(text(projected)).toBe(next);
    expect(projected?.[0]).toBe(revision.lines[0]);
    expect(projectHighlightedCode(revision, "changed()", "ts")).toBeNull();
    expect(projectHighlightedCode(revision, next, "py")).toBeNull();
    highlighter.request(next, "ts", false);
    await drain();
    expect(text(revisions.at(-1)!.lines)).toBe(next);
  });

  it("discards replaced-language/source requests and cancelled work", async () => {
    const { highlighter, revisions, drain } = harness();
    highlighter.request("const discarded = 1;", "ts", true);
    highlighter.request("def current():\n  return 2", "py", false);
    await drain();
    expect(revisions.map((revision) => revision.ext)).toEqual(["py"]);
    highlighter.request("const unmounted = 3;", "ts", true);
    highlighter.cancel();
    await drain();
    expect(revisions).toHaveLength(1);
    // React StrictMode can cancel and re-request identical source before a slice resumes.
    highlighter.request("const remounted = 4;", "ts", true);
    highlighter.cancel();
    highlighter.request("const remounted = 4;", "ts", false);
    await drain();
    expect(text(revisions.at(-1)!.lines)).toBe("const remounted = 4;");
  });

  it("caches only the completed source when completion arrives after parsing settled", async () => {
    const { highlighter, drain } = harness();
    const code = "const completedAfterHighlight = true;";
    highlighter.request(code, "ts", true);
    await drain();
    expect(getCachedHighlightTokens(code, "ts")).toBeUndefined();
    highlighter.request(code, "ts", false);
    expect(getCachedHighlightTokens(code, "ts")).toBeDefined();
  });
});

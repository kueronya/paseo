import { describe, expect, it } from "vitest";
import { highlightCode } from "@getpaseo/highlight";
import { getCachedHighlightTokens, MAX_HIGHLIGHT_CHARS, type KeyedLine } from "./highlight-cache";
import {
  projectHighlightedCode,
  projectCodeSource,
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
  it("projects exact selected source without replacing unchanged lines or appended token prefixes", () => {
    const code = "const selected = 1;\nconst growing = '";
    const lines = projectCodeSource(code, null);
    const previous = { code, ext: "ts", lines };
    const appended = `${code}current';\nnext();`;
    const projected = projectCodeSource(appended, previous);
    expect(text(projected)).toBe(appended);
    expect(projected[0]).toBe(lines[0]);
    expect(projected[1].tokens[0]).toBe(lines[1].tokens[0]);
    const replaced = "const selected = 1;\nconst replaced = true;";
    const edited = projectCodeSource(replaced, previous);
    expect(text(edited)).toBe(replaced);
    expect(edited[0]).toBe(lines[0]);
  });

  it("bounds oversized plain source and keeps source exact across cap and replacement", () => {
    const huge = "const firstLine = 1;\n" + "line\n".repeat(MAX_HIGHLIGHT_CHARS / 5);
    const initial = projectCodeSource(huge, null);
    expect(initial).toHaveLength(1);
    expect(initial[0].tokens).toHaveLength(1);
    expect(text(initial)).toBe(huge);
    const small = "const firstLine = 1;\nchanged();";
    expect(text(projectCodeSource(small, { code: huge, ext: "ts", lines: initial }))).toBe(small);

    const beginning = "const firstLine = 1;\nconst lastLine = 2;";
    const lines = projectCodeSource(beginning, null);
    const crossed = `${beginning}\n${"line\n".repeat(MAX_HIGHLIGHT_CHARS / 5)}`;
    const extended = projectCodeSource(crossed, { code: beginning, ext: "ts", lines });
    expect(extended).toHaveLength(lines.length);
    expect(extended[0]).toBe(lines[0]);
    expect(extended[1].tokens).toHaveLength(2);
    expect(extended[1].tokens[0]).toBe(lines[1].tokens[0]);
    expect(text(extended)).toBe(crossed);
    expect(text(projectCodeSource(small, { code: crossed, ext: "ts", lines: extended }))).toBe(
      small,
    );
    const replacedHuge = "const firstLine = 1;\n" + "replacement\n".repeat(10_000);
    const replaced = projectCodeSource(replacedHuge, { code: crossed, ext: "ts", lines: extended });
    expect(replaced).toHaveLength(2);
    expect(replaced[0]).toBe(lines[0]);
    expect(text(replaced)).toBe(replacedHuge);
  });

  it("bounds permanently plain fragments and preserves selected prefixes on replacement", () => {
    const code = "selected line\nplain log line\nlast line";
    const initial = projectCodeSource(code, null, true);
    expect(initial).toHaveLength(1);
    expect(initial[0].tokens).toHaveLength(1);
    expect(text(initial)).toBe(code);
    const replacement = "selected line\nchanged plain line";
    expect(text(projectCodeSource(replacement, { code, ext: "", lines: initial }, true))).toBe(
      replacement,
    );
    const selected = projectCodeSource(code, null);
    const kept = projectCodeSource(replacement, { code, ext: "ts", lines: selected }, true);
    expect(kept).toHaveLength(2);
    expect(kept[0]).toBe(selected[0]);
    expect(text(kept)).toBe(replacement);
  });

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

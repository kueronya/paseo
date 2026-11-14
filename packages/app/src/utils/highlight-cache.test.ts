import { describe, expect, it } from "vitest";
import {
  extensionFromPath,
  highlightToKeyedLines,
  HighlightTokenCache,
  MAX_HIGHLIGHT_CHARS,
  tokenizeToLines,
} from "./highlight-cache";

describe("extensionFromPath", () => {
  it("extracts a lowercased extension regardless of absolute/relative path", () => {
    expect(extensionFromPath("/repo/src/Index.TS")).toBe("ts");
    expect(extensionFromPath("src/index.ts")).toBe("ts");
    expect(extensionFromPath("a.b/c.tsx")).toBe("tsx");
  });

  it("returns null for paths without a usable extension", () => {
    expect(extensionFromPath(null)).toBeNull();
    expect(extensionFromPath(undefined)).toBeNull();
    expect(extensionFromPath("Makefile")).toBeNull();
    expect(extensionFromPath(".gitignore")).toBeNull();
    expect(extensionFromPath("trailingdot.")).toBeNull();
  });
});

describe("highlight token cache bounds", () => {
  it("evicts least recently used source when retained token bytes exceed the budget", () => {
    const cache = new HighlightTokenCache(200, 300);
    const first = [[{ text: "aaaa", style: null }]];
    const second = [[{ text: "bbbb", style: null }]];
    cache.set("aaaa", "ts", first);
    cache.set("bbbb", "ts", second);
    expect(cache.get("aaaa", "ts")).toBe(first);
    cache.set("cccc", "ts", [[{ text: "cccc", style: null }]]);
    expect(cache.get("bbbb", "ts")).toBeUndefined();
    expect(cache.get("aaaa", "ts")).toBe(first);
    // A single oversized entry cannot evict the useful bounded entries.
    cache.set("x".repeat(200), "ts", [[{ text: "x".repeat(200), style: null }]]);
    expect(cache.get("aaaa", "ts")).toBe(first);
    expect(cache.get("x".repeat(200), "ts")).toBeUndefined();
  });
});

describe("tokenizeToLines", () => {
  it("returns one token array per line for a supported language", () => {
    const lines = tokenizeToLines("const a = 1;\nconst b = 2;", "ts");
    expect(lines).not.toBeNull();
    expect(lines).toHaveLength(2);
    expect(lines?.[0].some((token) => token.style === "keyword")).toBe(true);
  });

  it("returns null when there is no extension", () => {
    expect(tokenizeToLines("whatever", null)).toBeNull();
  });

  it("falls back to style-less per-line tokens for an unknown extension", () => {
    const lines = tokenizeToLines("line one\nline two", "unknownext");
    expect(lines).toHaveLength(2);
    expect(lines?.[0]).toEqual([{ text: "line one", style: null }]);
  });

  it("returns null above the size cap so callers fall back to plain text", () => {
    const huge = "x".repeat(MAX_HIGHLIGHT_CHARS + 1);
    expect(tokenizeToLines(huge, "ts")).toBeNull();
  });

  it("serves a cached result on repeat calls (identity-stable)", () => {
    const first = tokenizeToLines("const cached = true;", "ts");
    const second = tokenizeToLines("const cached = true;", "ts");
    expect(first).toBe(second);
  });
});

describe("highlightToKeyedLines", () => {
  it("produces stable keys for lines and tokens", () => {
    const keyed = highlightToKeyedLines("const a = 1;", "ts");
    expect(keyed?.[0].key).toBe("line-0");
    expect(keyed?.[0].tokens[0].key).toBe("0-0");
  });

  it("returns null when highlighting is unavailable", () => {
    expect(highlightToKeyedLines("text", null)).toBeNull();
  });
});

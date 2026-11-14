import { highlightCode, type HighlightToken } from "@getpaseo/highlight";

// Shared, theme-independent tokenization + cache for syntax highlighting.
// Used by markdown code blocks, file preview, and tool-call detail blocks
// (Edit diff / Write / Read). Colors are applied at render time, so the cache
// key is just (extension, code) and one entry serves both light and dark.

export interface KeyedToken {
  key: string;
  token: HighlightToken;
}

export interface KeyedLine {
  key: string;
  tokens: KeyedToken[];
}

// Above this, highlighting a whole document on the main thread risks a visible
// stall when a large Read/Write block is expanded. Callers fall back to plain
// monospace text. Generous enough to cover the vast majority of real blocks.
export const MAX_HIGHLIGHT_CHARS = 100_000;
export const MAX_HIGHLIGHT_CACHE_BYTES = 8 * 1024 * 1024;

export class HighlightTokenCache {
  private readonly map = new Map<string, { lines: HighlightToken[][]; bytes: number }>();
  private bytes = 0;
  constructor(
    private readonly maxEntries = 200,
    private readonly maxBytes = MAX_HIGHLIGHT_CACHE_BYTES,
  ) {}

  get(code: string, ext: string): HighlightToken[][] | undefined {
    const key = `${ext}:${code}`;
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value.lines;
  }

  set(code: string, ext: string, lines: HighlightToken[][]): void {
    const key = `${ext}:${code}`;
    // Include retained source/token text and an allowance for array/token objects.
    let bytes = key.length * 2 + lines.length * 32;
    for (const line of lines) {
      for (const token of line) bytes += token.text.length * 2 + 64;
    }
    const existing = this.map.get(key);
    if (existing) {
      this.bytes -= existing.bytes;
      this.map.delete(key);
    }
    if (bytes > this.maxBytes) return;
    this.map.set(key, { lines, bytes });
    this.bytes += bytes;
    while (this.map.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.bytes -= this.map.get(oldest)!.bytes;
      this.map.delete(oldest);
    }
  }
}

const tokenizationCache = new HighlightTokenCache();

export function getCachedHighlightTokens(
  code: string,
  ext: string,
): HighlightToken[][] | undefined {
  return tokenizationCache.get(code, ext);
}

export function cacheHighlightTokens(code: string, ext: string, lines: HighlightToken[][]): void {
  tokenizationCache.set(code, ext, lines);
}

// Tokenize `code` to per-line tokens, cached. Returns null when the language is
// unsupported, the input is over the size cap, or parsing throws — callers then
// render plain text.
export function tokenizeToLines(code: string, ext: string | null): HighlightToken[][] | null {
  if (!ext) return null;
  if (code.length > MAX_HIGHLIGHT_CHARS) return null;
  const cached = getCachedHighlightTokens(code, ext);
  if (cached) return cached;
  let lines: HighlightToken[][];
  try {
    lines = highlightCode(code, `x.${ext}`);
  } catch {
    return null;
  }
  cacheHighlightTokens(code, ext, lines);
  return lines;
}

function toKeyedLine(tokens: HighlightToken[], lineIndex: number, previous?: KeyedLine): KeyedLine {
  if (
    previous?.tokens.length === tokens.length &&
    tokens.every(
      (token, index) =>
        token.text === previous.tokens[index].token.text &&
        token.style === previous.tokens[index].token.style,
    )
  ) {
    return previous;
  }
  return {
    key: `line-${lineIndex}`,
    tokens: tokens.map((token, tokenIndex) => ({
      key: `${lineIndex}-${tokenIndex}`,
      token,
    })),
  };
}

export function toKeyedLines(lines: HighlightToken[][], previous?: KeyedLine[]): KeyedLine[] {
  return lines.map((tokens, index) => toKeyedLine(tokens, index, previous?.[index]));
}

export function highlightToKeyedLines(code: string, ext: string | null): KeyedLine[] | null {
  const lines = tokenizeToLines(code, ext);
  return lines ? toKeyedLines(lines) : null;
}

// Extension for grammar selection from a file path. We only need the suffix —
// absolute vs relative paths are equivalent here.
export function extensionFromPath(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const name = filePath.split(/[\\/]/).pop() ?? filePath;
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  return name.slice(dot + 1).toLowerCase();
}

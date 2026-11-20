import { highlightCode, type HighlightToken } from "@getpaseo/highlight";

// Shared, theme-independent tokenization + cache for syntax highlighting.
// Used by markdown code blocks, file preview, and tool-call detail blocks
// (Edit diff / Write / Read). Colors are applied at render time, so the cache
// key is just (filename, code) and one entry serves both light and dark.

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

  get(code: string, filename: string): HighlightToken[][] | undefined {
    const key = `${filename.length}:${filename}${code}`;
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value.lines;
  }

  set(code: string, filename: string, lines: HighlightToken[][]): void {
    const key = `${filename.length}:${filename}${code}`;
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
  filename: string,
): HighlightToken[][] | undefined {
  return tokenizationCache.get(code, filename);
}

export function cacheHighlightTokens(
  code: string,
  filename: string,
  lines: HighlightToken[][],
): void {
  tokenizationCache.set(code, filename, lines);
}

// Tokenize `code` to per-line tokens, cached. Returns null when the filename is absent,
// the input exceeds the size cap, or parsing throws.
export function tokenizeToLines(code: string, filename: string | null): HighlightToken[][] | null {
  if (!filename) return null;
  if (code.length > MAX_HIGHLIGHT_CHARS) return null;
  const cached = getCachedHighlightTokens(code, filename);
  if (cached) return cached;
  let lines: HighlightToken[][];
  try {
    lines = highlightCode(code, filename);
  } catch {
    return null;
  }
  cacheHighlightTokens(code, filename, lines);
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

export function highlightToKeyedLines(code: string, filename: string | null): KeyedLine[] | null {
  const lines = tokenizeToLines(code, filename);
  return lines ? toKeyedLines(lines) : null;
}

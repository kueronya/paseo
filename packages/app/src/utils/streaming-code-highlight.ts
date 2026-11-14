import { highlightCodeWithBudget } from "@getpaseo/highlight";
import {
  cacheHighlightTokens,
  getCachedHighlightTokens,
  MAX_HIGHLIGHT_CHARS,
  toKeyedLines,
  type KeyedLine,
} from "./highlight-cache";

export interface HighlightedCodeRevision {
  code: string;
  ext: string;
  lines: KeyedLine[];
}

interface HighlightRequest {
  code: string;
  ext: string;
  streaming: boolean;
}

/**
 * One parser per mounted block. Append-only arrivals coalesce behind the current parse so
 * rapid reveal frames cannot continually cancel it before any highlighting finishes.
 */
export class StreamingCodeHighlighter {
  private requested: HighlightRequest | null = null;
  private running: { request: HighlightRequest; signal: { aborted: boolean } } | null = null;
  private accepted: HighlightedCodeRevision | null = null;

  constructor(
    private readonly publish: (revision: HighlightedCodeRevision | null) => void,
    private readonly yieldToEventLoop: () => Promise<void> = () =>
      new Promise((resolve) => setTimeout(resolve, 0)),
  ) {}

  request(code: string, ext: string | null, streaming: boolean): void {
    if (!ext || code.length > MAX_HIGHLIGHT_CHARS) {
      this.cancel();
      return;
    }
    this.requested = { code, ext, streaming };
    if (
      this.running &&
      (ext !== this.running.request.ext || !code.startsWith(this.running.request.code))
    ) {
      this.running.signal.aborted = true;
    }
    if (!this.running) this.start();
  }

  cancel(): void {
    this.requested = null;
    if (this.running) this.running.signal.aborted = true;
  }

  private start(): void {
    const request = this.requested;
    if (!request) return;
    if (this.accepted?.code === request.code && this.accepted.ext === request.ext) {
      if (!request.streaming) {
        cacheHighlightTokens(
          request.code,
          request.ext,
          this.accepted.lines.map((line) => line.tokens.map(({ token }) => token)),
        );
      }
      return;
    }
    const running = { request, signal: { aborted: false } };
    this.running = running;
    void this.parse(running);
  }

  private async parse(running: NonNullable<StreamingCodeHighlighter["running"]>): Promise<void> {
    const { request, signal } = running;
    try {
      // Even the first parser slice runs outside React's commit/input task.
      await this.yieldToEventLoop();
      if (signal.aborted) return;
      const cached = getCachedHighlightTokens(request.code, request.ext);
      const tokens =
        cached ??
        (await highlightCodeWithBudget(request.code, `x.${request.ext}`, {
          signal,
          yieldToEventLoop: this.yieldToEventLoop,
        }));
      const latest = this.requested;
      if (
        !tokens ||
        signal.aborted ||
        latest?.ext !== request.ext ||
        !latest.code.startsWith(request.code)
      ) {
        return;
      }
      const previous = this.accepted?.ext === request.ext ? this.accepted.lines : undefined;
      this.accepted = {
        code: request.code,
        ext: request.ext,
        lines: toKeyedLines(tokens, previous),
      };
      // Streaming prefixes live only in this controller, never in the shared LRU.
      if (!latest.streaming && latest.code === request.code) {
        cacheHighlightTokens(request.code, request.ext, tokens);
      }
      this.publish(this.accepted);
    } catch {
      // Unsupported/broken grammars retain the exact plain source, as static highlighting does.
    } finally {
      if (this.running === running) this.running = null;
      // Do not retry a failed parse until source changes.
      if (
        this.requested &&
        (signal.aborted ||
          this.requested.code !== request.code ||
          this.requested.ext !== request.ext)
      ) {
        this.start();
      }
    }
  }
}

/** Keep current text exact while a newer tokenization is pending. */
export function projectHighlightedCode(
  revision: HighlightedCodeRevision | null,
  code: string,
  ext: string | null,
): KeyedLine[] | null {
  if (
    !revision ||
    code.length > MAX_HIGHLIGHT_CHARS ||
    revision.ext !== ext ||
    !code.startsWith(revision.code)
  )
    return null;
  if (code === revision.code) return revision.lines;
  const last = revision.lines.at(-1);
  if (!last) return null;
  const suffix = code.slice(revision.code.length).split("\n");
  const lines = revision.lines.slice(0, -1);
  const lastIndex = lines.length;
  lines.push({
    key: last.key,
    tokens: [
      ...last.tokens,
      { key: `${lastIndex}-${last.tokens.length}`, token: { text: suffix[0], style: null } },
    ],
  });
  for (let index = 1; index < suffix.length; index++) {
    const lineIndex = lastIndex + index;
    lines.push({
      key: `line-${lineIndex}`,
      tokens: [{ key: `${lineIndex}-0`, token: { text: suffix[index], style: null } }],
    });
  }
  return lines;
}

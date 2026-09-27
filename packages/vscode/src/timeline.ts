import type { PaseoAgentHandle, PaseoAgentTimelineSubscription } from "@getpaseo/client";
import {
  errorMessage,
  ExtensionError,
  type ChatTimeline,
  type TimelinePage,
  type TimelineEntry,
} from "./messages";

export function mergeTimelineEntries(
  current: TimelineEntry[],
  incoming: TimelineEntry[],
): TimelineEntry[] {
  if (!incoming.length) return current;
  const remaining = current.filter(
    (entry) =>
      !incoming.some((next) => entry.seqStart <= next.seqEnd && next.seqStart <= entry.seqEnd),
  );
  return [...remaining, ...incoming].sort((left, right) => left.seqStart - right.seqStart);
}

export class Timeline {
  readonly state: ChatTimeline = { entries: [], hasOlder: false, loading: true, error: null };
  private startCursor: TimelinePage["startCursor"] = null;
  private endCursor: TimelinePage["endCursor"] = null;
  private subscription: PaseoAgentTimelineSubscription | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: Promise<void> | null = null;
  private dirty = false;
  private reset = true;
  private disposed = false;

  constructor(
    private readonly agent: PaseoAgentHandle,
    private readonly changed: () => void,
  ) {}

  async start(): Promise<void> {
    this.subscription?.();
    this.subscription = this.agent.timeline.subscribe((update) => {
      if (update.event.type === "error") {
        this.fail(update.event.error);
        return;
      }
      if (update.event.type === "replacement") this.reset = true;
      this.schedule();
    });
    try {
      await this.subscription.ready;
      await this.refresh();
    } catch (error) {
      this.fail(errorMessage(error));
    }
  }

  private fail(message: string): void {
    this.state.error = message;
    this.state.loading = false;
    this.changed();
  }

  private schedule(): void {
    this.dirty = true;
    if (this.pending || this.timer || this.disposed) return;
    // Coalesce live invalidations into authoritative projected reads, including tool replacements.
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh();
    }, 150);
  }

  async refresh(): Promise<void> {
    this.dirty = true;
    if (this.pending) return this.pending;
    this.pending = this.catchUp()
      .catch((error) => this.fail(errorMessage(error)))
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  private async catchUp(): Promise<void> {
    while (this.dirty && !this.disposed) {
      this.dirty = false;
      const replace = this.reset || this.endCursor === null;
      this.reset = false;
      const page = await this.agent.timeline.refetch({
        direction: replace ? "tail" : "after",
        cursor: replace ? undefined : this.endCursor!,
        limit: 100,
        projection: "projected",
      });
      if (this.disposed) return;
      if (page.error) throw new ExtensionError("TIMELINE_FAILED", page.error);
      if (this.reset) {
        this.dirty = true;
        continue;
      }
      if (!replace && (page.reset || page.staleCursor || page.gap)) {
        this.reset = true;
        this.dirty = true;
        continue;
      }
      this.state.entries = replace
        ? page.entries
        : mergeTimelineEntries(this.state.entries, page.entries);
      if (replace) {
        this.startCursor = page.startCursor;
        this.state.hasOlder = page.hasOlder;
      }
      this.endCursor = page.endCursor ?? this.endCursor;
      this.state.loading = false;
      this.state.error = null;
      if (page.hasNewer) this.dirty = true;
      this.changed();
    }
  }

  async loadOlder(): Promise<void> {
    if (this.pending) await this.pending;
    if (!this.startCursor || !this.state.hasOlder) return;
    const cursor = this.startCursor;
    this.state.loading = true;
    this.changed();
    try {
      const page = await this.agent.timeline.refetch({
        direction: "before",
        cursor,
        limit: 100,
        projection: "projected",
      });
      if (this.disposed) return;
      if (page.error) throw new ExtensionError("TIMELINE_FAILED", page.error);
      if (this.startCursor !== cursor) return;
      if (page.reset || page.staleCursor || page.gap) {
        this.reset = true;
        await this.refresh();
        return;
      }
      this.state.entries = mergeTimelineEntries(this.state.entries, page.entries);
      this.startCursor = page.startCursor;
      this.state.hasOlder = page.hasOlder;
      this.state.error = null;
    } catch (error) {
      this.state.error = errorMessage(error);
    } finally {
      this.state.loading = false;
      this.changed();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.subscription?.();
    if (this.timer) clearTimeout(this.timer);
  }
}

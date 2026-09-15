export interface AfterPaintScheduler {
  schedule: (callback: () => void) => () => void;
}

const pendingPublications = new Set<{ flush(): void }>();

/** Publish staged text before another renderer mounts the same composer. */
export function flushPendingComposerPublications(): void {
  for (const publication of pendingPublications) publication.flush();
}

export const browserAfterPaintScheduler: AfterPaintScheduler = {
  schedule: (callback) => {
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) callback();
      });
      return () => {
        cancelled = true;
      };
    }

    let timeoutId: number | null = null;
    const frameId = window.requestAnimationFrame(() => {
      timeoutId = window.setTimeout(callback, 0);
    });
    return () => {
      window.cancelAnimationFrame(frameId);
      if (timeoutId !== null) window.clearTimeout(timeoutId);
    };
  },
};

export class AfterPaintPublication<T> {
  private pending: T | null = null;
  private cancelScheduled: (() => void) | null = null;

  constructor(
    private readonly publish: (value: T) => void,
    private readonly scheduler: AfterPaintScheduler = browserAfterPaintScheduler,
  ) {}

  stage(value: T): void {
    pendingPublications.add(this);
    this.pending = value;
    if (this.cancelScheduled) return;
    this.cancelScheduled = this.scheduler.schedule(() => {
      this.cancelScheduled = null;
      this.flush();
    });
  }

  flush(): void {
    pendingPublications.delete(this);
    if (this.pending === null) return;
    this.cancelScheduled?.();
    this.cancelScheduled = null;
    const value = this.pending;
    this.pending = null;
    this.publish(value);
  }

  cancel(): void {
    pendingPublications.delete(this);
    this.cancelScheduled?.();
    this.cancelScheduled = null;
    this.pending = null;
  }
}

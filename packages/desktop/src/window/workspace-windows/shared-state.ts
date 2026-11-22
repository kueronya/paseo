import type { SharedWindowState } from "./contract.js";

/** Revisions serialize renderer edits; stale writers must replay against the accepted state. */
export class SharedWindowStates {
  private readonly states = new Map<string, SharedWindowState>();

  constructor(private readonly changed: (name: string, state: SharedWindowState) => void) {}

  read(name: string, seed: string): SharedWindowState {
    const existing = this.states.get(name);
    if (existing) return existing;
    const initial = { revision: 0, value: seed };
    this.states.set(name, initial);
    return initial;
  }

  commit(name: string, expectedRevision: number, value: string): SharedWindowState {
    const previous = this.states.get(name);
    if (!previous) throw new Error(`Shared window state is not initialized: ${name}`);
    if (previous.revision !== expectedRevision || previous.value === value) return previous;
    const next = { revision: previous.revision + 1, value };
    this.states.set(name, next);
    this.changed(name, next);
    return next;
  }
}

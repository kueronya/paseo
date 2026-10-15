import type { StateCreator, StoreApi } from "zustand";
import type { z } from "zod";
import { replaceEqualDeep } from "@tanstack/react-query";
import { getDesktopHost } from "@/desktop/host";
import type { SharedWindowState } from "../../../../desktop/src/window/workspace-windows/contract";

const initializers = new WeakMap<() => unknown, () => void>();

type UpdateArgs<T> =
  | [partial: T | Partial<T> | ((state: T) => T | Partial<T>), replace?: false]
  | [state: T | ((state: T) => T), replace: true];

function serialize(value: unknown): string {
  // Schema parsing and layout normalization insert keys in different orders. Comparing
  // those raw strings makes unchanged renderers publish revisions back and forth.
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item instanceof Set) return Array.from(item);
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.entries(item).sort(([left], [right]) => (left < right ? -1 : 1)),
    );
  });
}

/** Replay the whole synchronous action, including reads before set(), after a competing edit. */
export function sharedDesktopStore<T extends object>(
  name: string,
  schema: z.ZodType<Partial<T>>,
  creator: StateCreator<T>,
  select: (state: T) => object = (state) => state,
): StateCreator<T> {
  return (set, get, api) => {
    const availableBridge = getDesktopHost()?.workspaceWindows;
    if (!availableBridge) return creator(set, get, api);
    const bridge = availableBridge;
    let active = false;
    let depth = 0;
    let accepted: SharedWindowState = { revision: -1, value: "" };

    function receive(state: SharedWindowState, rollback?: T): void {
      if (state.revision <= accepted.revision && !rollback) return;
      const next = state.revision > accepted.revision ? state : accepted;
      const data = schema.parse(JSON.parse(next.value));
      accepted = next;
      set((current) => {
        const base = rollback ?? current;
        return { ...base, ...replaceEqualDeep(base, data) };
      }, true);
    }

    function transact<R>(action: () => R): R {
      if (!active || depth > 0) return action();
      receive(bridge.readState(name, serialize(select(get()))));
      for (;;) {
        const revision = accepted.revision;
        const beforeAttempt = get();
        let result: R;
        depth += 1;
        try {
          result = action();
        } finally {
          depth -= 1;
        }
        const value = serialize(select(get()));
        if (value === accepted.value) return result;
        const next = bridge.commitState(name, revision, value);
        if (next.value === value) {
          accepted = next;
          return result;
        }
        // Replay starts before speculative local edits too, such as consuming a compact sheet.
        receive(next, beforeAttempt);
      }
    }

    const update: StoreApi<T>["setState"] = (...args: UpdateArgs<T>) =>
      transact(() => {
        if (args[1] === true) set(args[0], true);
        else set(args[0], args[1]);
      });
    api.setState = update;
    const state = creator(update, get, api);
    for (const [key, method] of Object.entries(state)) {
      if (typeof method !== "function") continue;
      Object.defineProperty(state, key, {
        enumerable: true,
        configurable: true,
        value: (...args: unknown[]) => transact(() => Reflect.apply(method, undefined, args)),
      });
    }
    initializers.set(api.getState, () => {
      if (active) return;
      bridge.onState((changedName, next) => {
        if (changedName === name) receive(next);
      });
      receive(bridge.readState(name, serialize(select(get()))));
      active = true;
    });
    return state;
  };
}

export function connectSharedDesktopStore<T>(store: {
  getState: () => T;
  persist?: {
    hasHydrated: () => boolean;
    onFinishHydration: (callback: (state: T) => void) => () => void;
  };
}): void {
  const initialize = initializers.get(store.getState);
  if (!initialize) return;
  if (!store.persist || store.persist.hasHydrated()) initialize();
  else store.persist.onFinishHydration(initialize);
}

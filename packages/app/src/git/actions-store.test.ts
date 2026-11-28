import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonConnectionError, type DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { queryClient as appQueryClient } from "@/data/query-client";
import { useSessionStore } from "@/stores/session-store";
import {
  __resetCheckoutGitActionsStoreForTests,
  CheckoutMergeConflictError,
  useCheckoutGitActionsStore,
} from "@/git/actions-store";

const confirmHistory = vi.hoisted(() => vi.fn());
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: confirmHistory }));
const storedReceipts = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getAllKeys: async () => [...storedReceipts.keys()],
    getItem: async (key: string) => storedReceipts.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      storedReceipts.set(key, value);
    },
    removeItem: async (key: string) => {
      storedReceipts.delete(key);
    },
  },
}));

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("checkout-git-actions-store", () => {
  const serverId = "server-1";
  const cwd = "/tmp/repo/worktrees/feature";

  beforeEach(() => {
    vi.useFakeTimers();
    storedReceipts.clear();
    __resetCheckoutGitActionsStoreForTests();
    appQueryClient.clear();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetCheckoutGitActionsStoreForTests();
    appQueryClient.clear();
    useSessionStore.setState((state) => ({ ...state, sessions: {} }));
  });

  it.each([
    ["mergeBranch", "merge-branch"],
    ["mergeFromBase", "merge-from-base"],
  ] as const)(
    "%s keeps a conflict in the originating workspace until the merge succeeds",
    async (method, actionId) => {
      const message = "Merge conflict on src/app.ts";
      const merge = vi.fn().mockResolvedValueOnce({ error: { code: "MERGE_CONFLICT", message } });
      merge.mockResolvedValue({ error: null });
      const client = {
        checkoutMerge: merge,
        checkoutMergeFromBase: merge,
        checkoutPush: vi.fn(async () => ({ error: null })),
      };
      useSessionStore.setState((state) => ({
        sessions: { [serverId]: { client } as unknown as (typeof state.sessions)[string] },
      }));
      const workspaceKey = `${serverId}:feature`;
      const input = { serverId, cwd, baseRef: "main", workspaceKey };
      const store = useCheckoutGitActionsStore.getState();
      const getConflicts = () => useCheckoutGitActionsStore.getState().mergeConflictByWorkspace;

      const conflict = { actionId, baseRef: "main", viewed: false };
      await expect(store[method](input)).rejects.toThrow(CheckoutMergeConflictError);
      expect(getConflicts()).toEqual({ [workspaceKey]: conflict });
      await store.push(input);
      await store[method]({ ...input, workspaceKey: `${serverId}:other` });
      expect(getConflicts()).toEqual({ [workspaceKey]: conflict });

      await vi.advanceTimersByTimeAsync(1000);
      await store[method](input);
      expect(getConflicts()).toEqual({});
    },
  );

  it("shows a recovered merge conflict for the selected target without resubmitting", async () => {
    const timeout = new DaemonConnectionError("timed out", "DAEMON_REQUEST_TIMEOUT", {
      outcome: "unknown",
    });
    const client = {
      prepareCheckoutOperation: vi.fn().mockResolvedValue("prepared:merge"),
      checkoutMerge: vi.fn().mockRejectedValue(timeout),
      waitForCheckoutOperation: vi.fn().mockResolvedValue({
        state: "failed",
        error: { code: "MERGE_CONFLICT", message: "Conflicting changes" },
      }),
    };
    useSessionStore.setState((state) => ({
      sessions: {
        [serverId]: {
          client,
          serverInfo: {
            features: { checkoutOperationStatus: true, checkoutOperationPreparation: true },
          },
        } as unknown as (typeof state.sessions)[string],
      },
    }));
    const workspaceKey = `${serverId}:feature`;
    await expect(
      useCheckoutGitActionsStore.getState().mergeBranch({
        serverId,
        cwd,
        workspaceKey,
        targetBranch: "release",
      }),
    ).rejects.toThrow(CheckoutMergeConflictError);

    expect(client.checkoutMerge).toHaveBeenCalledOnce();
    expect(client.waitForCheckoutOperation).toHaveBeenCalledWith(cwd, "prepared:merge");
    expect(useCheckoutGitActionsStore.getState().mergeConflictByWorkspace).toEqual({
      [workspaceKey]: { actionId: "merge-branch", baseRef: "refs/heads/release", viewed: false },
    });
  });

  it("shares pending state per checkout and de-dupes in-flight calls", async () => {
    const deferred = createDeferred<unknown>();
    const client = {
      checkoutCommit: vi.fn(() => deferred.promise),
    };

    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    const store = useCheckoutGitActionsStore.getState();

    const first = store.commit({ serverId, cwd });
    const second = store.commit({ serverId, cwd });

    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("pending");

    const refresh = createDeferred<void>();
    const invalidate = vi
      .spyOn(appQueryClient, "invalidateQueries")
      .mockReturnValue(refresh.promise);
    deferred.resolve({});
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("success");
    } finally {
      refresh.resolve();
      invalidate.mockRestore();
    }
    await Promise.all([first, second]);

    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("success");

    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("idle");
  });

  it("recovers a timed-out commit after reconnect without submitting another write", async () => {
    const timeout = new DaemonConnectionError("timed out", "DAEMON_REQUEST_TIMEOUT", {
      outcome: "unknown",
    });
    const client = {
      prepareCheckoutOperation: vi.fn().mockResolvedValue("prepared:operation"),
      checkoutCommit: vi.fn().mockRejectedValue(timeout),
      waitForCheckoutOperation: vi
        .fn()
        .mockRejectedValueOnce(new DaemonConnectionError("offline"))
        .mockResolvedValue({ error: null }),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: {
          client,
          serverInfo: {
            features: { checkoutOperationStatus: true, checkoutOperationPreparation: true },
          },
        } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();
    await expect(store.commit({ serverId, cwd })).rejects.toThrow("offline");
    __resetCheckoutGitActionsStoreForTests(); // Reload loses all in-memory state.
    expect(await store.commit({ serverId, cwd })).toMatchObject({ variant: "info" });
    const id = client.checkoutCommit.mock.calls[0][1].operationId;
    expect(typeof id).toBe("string");
    expect(client.waitForCheckoutOperation.mock.calls).toEqual([
      [cwd, id],
      [cwd, id],
    ]);
    expect(client.checkoutCommit).toHaveBeenCalledTimes(1);
    expect(store.getStatus({ serverId, cwd, actionId: "commit" })).toBe("idle");
  });

  it("immediately retries a write that failed before transmission", async () => {
    const client = {
      prepareCheckoutOperation: vi.fn().mockResolvedValue("prepared:test"),
      checkoutCommit: vi
        .fn()
        .mockRejectedValueOnce(new DaemonConnectionError("offline"))
        .mockResolvedValue({ error: null }),
      waitForCheckoutOperation: vi.fn(),
    };
    useSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [serverId]: {
          client,
          serverInfo: {
            features: { checkoutOperationStatus: true, checkoutOperationPreparation: true },
          },
        } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();
    await expect(store.commit({ serverId, cwd })).rejects.toThrow("offline");
    expect(storedReceipts.size).toBe(0);
    await store.commit({ serverId, cwd });
    expect(client.checkoutCommit).toHaveBeenCalledTimes(2);
    expect(client.waitForCheckoutOperation).not.toHaveBeenCalled();
  });

  it("clears an unavailable receipt only after history is checked, without issuing a write", async () => {
    const receipt = "@paseo/git-write/" + JSON.stringify([serverId, cwd]) + "/prepared:unavailable";
    storedReceipts.set(receipt, "pending");
    confirmHistory.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const client = {
      checkoutCommit: vi.fn(),
      waitForCheckoutOperation: vi.fn().mockResolvedValue({
        state: "unknown",
        error: { message: "unavailable" },
      }),
    };
    useSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();
    await store.commit({ serverId, cwd });
    expect(storedReceipts.has(receipt)).toBe(true);
    await store.commit({ serverId, cwd });
    expect(storedReceipts.has(receipt)).toBe(false);
    expect(client.checkoutCommit).not.toHaveBeenCalled();
  });

  it("reports the previous write's failure separately when a different action is selected", async () => {
    storedReceipts.set(
      "@paseo/git-write/" + JSON.stringify([serverId, cwd]) + "/prepared:prior",
      "pending",
    );
    const client = {
      checkoutMerge: vi.fn(),
      waitForCheckoutOperation: vi.fn().mockResolvedValue({
        state: "failed",
        error: { message: "commit hook rejected" },
      }),
    };
    useSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();
    expect(await store.mergeBranch({ serverId, cwd, targetBranch: "main" })).toMatchObject({
      variant: "error",
      message: expect.stringContaining("commit hook rejected"),
    });
    expect(client.checkoutMerge).not.toHaveBeenCalled();
    expect(store.getStatus({ serverId, cwd, actionId: "merge-branch" })).toBe("idle");
  });

  it("does not report an earlier merge as success for a different target", async () => {
    const first = createDeferred<{ error: null }>();
    const client = { checkoutMerge: vi.fn(() => first.promise) };
    useSessionStore.setState((state) => ({
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));
    const store = useCheckoutGitActionsStore.getState();
    const merging = store.mergeBranch({ serverId, cwd, targetBranch: "main" });
    await expect(store.mergeBranch({ serverId, cwd, targetBranch: "release" })).rejects.toThrow();
    first.resolve({ error: null });
    await merging;
    expect(client.checkoutMerge).toHaveBeenCalledTimes(1);
  });

  it("runs pull then push sequentially for pull-and-push", async () => {
    const order: string[] = [];
    const client = {
      checkoutPull: vi.fn(async () => {
        order.push("pull");
        return {};
      }),
      checkoutPush: vi.fn(async () => {
        order.push("push");
        return {};
      }),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await useCheckoutGitActionsStore.getState().pullAndPush({ serverId, cwd });

    expect(order).toEqual(["pull", "push"]);
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "pull-and-push" }),
    ).toBe("success");
  });

  it("does not push when pull fails for pull-and-push", async () => {
    const client = {
      checkoutPull: vi.fn(async () => ({ error: { message: "pull conflict" } })),
      checkoutPush: vi.fn(async () => ({})),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(
      useCheckoutGitActionsStore.getState().pullAndPush({ serverId, cwd }),
    ).rejects.toThrow("pull conflict");
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "pull-and-push" }),
    ).toBe("idle");
  });

  it("surfaces push errors from pull-and-push after a successful pull", async () => {
    const client = {
      checkoutPull: vi.fn(async () => ({})),
      checkoutPush: vi.fn(async () => ({ error: { message: "push rejected" } })),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(
      useCheckoutGitActionsStore.getState().pullAndPush({ serverId, cwd }),
    ).rejects.toThrow("push rejected");
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "pull-and-push" }),
    ).toBe("idle");
  });

  it("refreshes git and GitHub state and reports success", async () => {
    const client = {
      checkoutRefresh: vi.fn(async () => ({ success: true, error: null })),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await useCheckoutGitActionsStore.getState().refresh({ serverId, cwd });

    expect(client.checkoutRefresh).toHaveBeenCalledWith(cwd);
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "refresh" }),
    ).toBe("success");
  });

  it("surfaces a refresh error and returns to idle", async () => {
    const client = {
      checkoutRefresh: vi.fn(async () => ({ error: { message: "not a git repository" } })),
    };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await expect(useCheckoutGitActionsStore.getState().refresh({ serverId, cwd })).rejects.toThrow(
      "not a git repository",
    );
    expect(
      useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId: "refresh" }),
    ).toBe("idle");
  });

  it("discards selected paths through the shared checkout action workflow", async () => {
    const checkoutDiscardChanges = vi.fn(async () => ({ success: true, error: null }));
    const client = { checkoutDiscardChanges };
    useSessionStore.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        [serverId]: { client } as unknown as (typeof state.sessions)[string],
      },
    }));

    await useCheckoutGitActionsStore
      .getState()
      .discardChanges({ serverId, cwd, paths: ["renamed.ts", "original.ts"] });

    expect(checkoutDiscardChanges).toHaveBeenCalledWith(cwd, {
      paths: ["renamed.ts", "original.ts"],
    });
    expect(
      useCheckoutGitActionsStore
        .getState()
        .getStatus({ serverId, cwd, actionId: "discard-changes" }),
    ).toBe("success");
  });

  for (const rpc of [
    {
      label: "forge",
      method: "checkoutForgeSetAutoMerge",
      feature: "checkoutForgeSetAutoMerge",
    },
    {
      label: "legacy GitHub",
      method: "checkoutGithubSetAutoMerge",
      feature: "checkoutGithubSetAutoMerge",
    },
  ] as const) {
    it(`enables PR auto-merge through the ${rpc.label} RPC`, async () => {
      const setAutoMerge = vi.fn(async () => ({
        enabled: true,
        success: true,
        error: null,
      }));
      const client = { [rpc.method]: setAutoMerge };
      useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: null,
        features: { [rpc.feature]: true },
      });

      await useCheckoutGitActionsStore
        .getState()
        .enablePrAutoMerge({ serverId, cwd, method: "squash" });

      expect(setAutoMerge).toHaveBeenCalledWith(cwd, {
        enabled: true,
        method: "squash",
      });
      expect(
        useCheckoutGitActionsStore
          .getState()
          .getStatus({ serverId, cwd, actionId: "enable-pr-auto-merge-squash" }),
      ).toBe("success");
    });

    it(`disables PR auto-merge through the ${rpc.label} RPC`, async () => {
      const setAutoMerge = vi.fn(async () => ({
        enabled: false,
        success: true,
        error: null,
      }));
      const client = { [rpc.method]: setAutoMerge };
      useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: null,
        features: { [rpc.feature]: true },
      });

      await useCheckoutGitActionsStore.getState().disablePrAutoMerge({ serverId, cwd });

      expect(setAutoMerge).toHaveBeenCalledWith(cwd, { enabled: false });
      expect(
        useCheckoutGitActionsStore
          .getState()
          .getStatus({ serverId, cwd, actionId: "disable-pr-auto-merge" }),
      ).toBe("success");
    });
  }

  it("does not call PR auto-merge RPCs when the daemon lacks the feature flag", async () => {
    const client = {
      checkoutForgeSetAutoMerge: vi.fn(async () => ({
        enabled: true,
        success: true,
        error: null,
      })),
    };
    useSessionStore.getState().initializeSession(serverId, client as unknown as DaemonClient);
    useSessionStore.getState().updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: null,
      features: {},
    });

    await expect(
      useCheckoutGitActionsStore.getState().enablePrAutoMerge({ serverId, cwd, method: "merge" }),
    ).rejects.toThrow("Update the host to use auto-merge actions.");

    expect(client.checkoutForgeSetAutoMerge).not.toHaveBeenCalled();
    expect(
      useCheckoutGitActionsStore
        .getState()
        .getStatus({ serverId, cwd, actionId: "enable-pr-auto-merge-merge" }),
    ).toBe("idle");
  });
});

import AsyncStorage from "@react-native-async-storage/async-storage";
import { confirmDialog } from "@/utils/confirm-dialog";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import type { CheckoutPrMergeMethod } from "@getpaseo/protocol/messages";
import { create } from "zustand";
import { queryClient as appQueryClient } from "@/data/query-client";
import { useSessionStore } from "@/stores/session-store";
import { invalidateCheckoutGitQueriesForClient } from "@/git/query-keys";
import { i18n } from "@/i18n/i18next";

const SUCCESS_DISPLAY_MS = 1000;

export type CheckoutGitActionStatus = "idle" | "pending" | "success";

export type CheckoutGitAsyncActionId =
  | "commit"
  | "pull"
  | "push"
  | "pull-and-push"
  | "refresh"
  | "create-pr"
  | "merge-pr-squash"
  | "merge-pr-merge"
  | "merge-pr-rebase"
  | "enable-pr-auto-merge-squash"
  | "enable-pr-auto-merge-merge"
  | "enable-pr-auto-merge-rebase"
  | "disable-pr-auto-merge"
  | "merge-branch"
  | "merge-from-base"
  | "discard-changes";

type CheckoutKey = string;
type StatusMap = Partial<Record<CheckoutGitAsyncActionId, CheckoutGitActionStatus>>;
type CheckoutMergeActionId = "merge-branch" | "merge-from-base";

interface CheckoutMergeInput {
  serverId: string;
  cwd: string;
  workspaceKey?: string | null;
}

export interface CheckoutMergeConflict {
  actionId: CheckoutMergeActionId;
  baseRef: string;
  viewed: boolean;
}

export class CheckoutMergeConflictError extends Error {}

function gitWriteError(error: { message: string; code?: string }): Error {
  return error.code === "MERGE_CONFLICT"
    ? new CheckoutMergeConflictError(error.message)
    : new Error(error.message);
}

function checkoutKey(serverId: string, cwd: string): CheckoutKey {
  return `${serverId}::${cwd}`;
}

function resolveClient(serverId: string) {
  const session = useSessionStore.getState().sessions[serverId];
  const client = session?.client ?? null;
  if (!client) {
    throw new Error(i18n.t("common.errors.daemonClientUnavailable"));
  }
  return client;
}

type AutoMergeActionsRpc = "forge" | "github";

function resolveAutoMergeActionsRpc(serverId: string): AutoMergeActionsRpc {
  const session = useSessionStore.getState().sessions[serverId];
  if (session?.serverInfo?.features?.checkoutForgeSetAutoMerge === true) {
    return "forge";
  }
  // COMPAT(githubAutoMergeRpc): use the legacy GitHub RPC with daemons that
  // predate checkout.forge.set_auto_merge.*. Remove after 2027-01-17 once the
  // supported daemon floor is >= v0.2.0.
  if (session?.serverInfo?.features?.checkoutGithubSetAutoMerge === true) {
    return "github";
  }
  throw new Error("Update the host to use auto-merge actions.");
}

function setStatus(
  key: CheckoutKey,
  actionId: CheckoutGitAsyncActionId,
  status: CheckoutGitActionStatus,
) {
  useCheckoutGitActionsStore.setState((state) => {
    const current = state.statusByCheckout[key]?.[actionId] ?? "idle";
    if (current === status) {
      return state;
    }
    return {
      ...state,
      statusByCheckout: {
        ...state.statusByCheckout,
        [key]: {
          ...state.statusByCheckout[key],
          [actionId]: status,
        },
      },
    };
  });
}

// One entry per ID lets two desktop windows retire their own receipts independently.
type GitActionResult = void | { message: string; variant: "info" | "error" };
const activeWrites = new Set<string>();

async function runGitWrite(
  serverId: string,
  cwd: string,
  submit: (
    client: ReturnType<typeof resolveClient>,
    operationId?: string,
  ) => Promise<{ error?: { message: string; code?: string } | null }>,
): Promise<GitActionResult> {
  const checkout = JSON.stringify([serverId, cwd]);
  if (activeWrites.has(checkout)) throw new Error(i18n.t("workspace.git.recovery.busy"));
  activeWrites.add(checkout);
  const prefix = "@paseo/git-write/" + checkout + "/";
  try {
    const client = resolveClient(serverId);
    const keys = await AsyncStorage.getAllKeys();
    const previous = keys.find((key) => key.startsWith(prefix));
    const resolveReceipt = async (key: string, priorTap: boolean): Promise<GitActionResult> => {
      const outcome = await resolveClient(serverId).waitForCheckoutOperation(
        cwd,
        key.slice(prefix.length),
      );
      if (outcome.state === "unknown") {
        const checked = await confirmDialog({
          title: i18n.t("workspace.git.recovery.title"),
          message: i18n.t("workspace.git.recovery.verifyHistory"),
          confirmLabel: i18n.t("workspace.git.recovery.acknowledge"),
          cancelLabel: i18n.t("common.actions.cancel"),
        });
        if (checked) await AsyncStorage.removeItem(key);
        return {
          variant: "info",
          message: checked
            ? i18n.t("workspace.git.recovery.cleared")
            : i18n.t("workspace.git.recovery.unconfirmed"),
        };
      }
      await AsyncStorage.removeItem(key);
      if (priorTap)
        return outcome.error
          ? {
              variant: "error",
              message: i18n.t("workspace.git.recovery.previousFailed", {
                error: outcome.error.message,
              }),
            }
          : { variant: "info", message: i18n.t("workspace.git.recovery.previousFinished") };
      if (outcome.error) throw gitWriteError(outcome.error);
    };
    if (previous) return await resolveReceipt(previous, true);

    const features = useSessionStore.getState().sessions[serverId]?.serverInfo?.features;
    const id = features?.checkoutOperationPreparation
      ? await client.prepareCheckoutOperation(cwd)
      : undefined;
    const key = id ? prefix + id : undefined;
    if (key) await AsyncStorage.setItem(key, "pending");
    let result;
    try {
      result = await submit(client, id);
    } catch (error) {
      if (key && error instanceof DaemonConnectionError && error.outcome === "unknown") {
        return await resolveReceipt(key, false);
      }
      if (key) await AsyncStorage.removeItem(key);
      throw error;
    }
    if (key) await AsyncStorage.removeItem(key);
    if (result.error) throw gitWriteError(result.error);
  } finally {
    activeWrites.delete(checkout);
  }
}

const successTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlight = new Map<string, { promise: Promise<GitActionResult>; intent?: string }>();

function inFlightKey(key: CheckoutKey, actionId: CheckoutGitAsyncActionId): string {
  return `${key}::${actionId}`;
}

interface CheckoutGitActionsStoreState {
  statusByCheckout: Record<CheckoutKey, StatusMap>;
  mergeConflictByWorkspace: Partial<Record<string, CheckoutMergeConflict>>;
  viewMergeConflict: (workspaceKey: string, conflict: CheckoutMergeConflict) => void;
  dismissMergeConflict: (workspaceKey: string, conflict: CheckoutMergeConflict) => void;

  getStatus: (params: {
    serverId: string;
    cwd: string;
    actionId: CheckoutGitAsyncActionId;
  }) => CheckoutGitActionStatus;

  commit: (params: { serverId: string; cwd: string }) => Promise<GitActionResult>;
  pull: (params: { serverId: string; cwd: string }) => Promise<void>;
  push: (params: { serverId: string; cwd: string }) => Promise<void>;
  pullAndPush: (params: { serverId: string; cwd: string }) => Promise<void>;
  refresh: (params: { serverId: string; cwd: string }) => Promise<void>;
  createPr: (params: { serverId: string; cwd: string }) => Promise<void>;
  mergePr: (params: {
    serverId: string;
    cwd: string;
    method: CheckoutPrMergeMethod;
  }) => Promise<void>;
  enablePrAutoMerge: (params: {
    serverId: string;
    cwd: string;
    method: CheckoutPrMergeMethod;
  }) => Promise<void>;
  disablePrAutoMerge: (params: { serverId: string; cwd: string }) => Promise<void>;
  mergeBranch: (
    params: CheckoutMergeInput & { baseRef?: string; targetBranch?: string },
  ) => Promise<GitActionResult>;
  mergeFromBase: (params: CheckoutMergeInput & { baseRef: string }) => Promise<GitActionResult>;
  discardChanges: (params: { serverId: string; cwd: string; paths: string[] }) => Promise<void>;
}

async function runCheckoutAction({
  serverId,
  cwd,
  actionId,
  intent,
  run,
}: {
  serverId: string;
  cwd: string;
  actionId: CheckoutGitAsyncActionId;
  intent?: string;
  run: () => Promise<GitActionResult>;
}): Promise<GitActionResult> {
  const key = checkoutKey(serverId, cwd);
  const inflightId = inFlightKey(key, actionId);

  const tracked =
    actionId === "commit" || actionId === "merge-branch" || actionId === "merge-from-base";
  if (
    tracked &&
    useCheckoutGitActionsStore.getState().getStatus({ serverId, cwd, actionId }) === "success"
  ) {
    throw new Error(i18n.t("workspace.git.recovery.refreshing"));
  }
  const existing = inFlight.get(inflightId);
  if (existing) {
    if (existing.intent !== intent) throw new Error(i18n.t("workspace.git.recovery.busy"));
    return existing.promise;
  }

  const prevTimer = successTimers.get(inflightId);
  if (prevTimer) {
    clearTimeout(prevTimer);
    successTimers.delete(inflightId);
  }

  setStatus(key, actionId, "pending");

  const promise = (async () => {
    try {
      const notice = await run();
      const refreshed = invalidateCheckoutGitQueriesForClient(
        appQueryClient,
        { serverId, cwd },
        tracked ? "git" : "all",
      );
      if (notice) {
        void refreshed.catch(() => undefined);
        setStatus(key, actionId, "idle");
        return notice;
      }
      if (!tracked) await refreshed;
      setStatus(key, actionId, "success");
      const clearSuccess = () => {
        const timer = setTimeout(() => {
          setStatus(key, actionId, "idle");
          successTimers.delete(inflightId);
        }, SUCCESS_DISPLAY_MS);
        successTimers.set(inflightId, timer);
      };
      if (tracked) void refreshed.then(clearSuccess, clearSuccess);
      else clearSuccess();
    } catch (error) {
      setStatus(key, actionId, "idle");
      throw error;
    } finally {
      inFlight.delete(inflightId);
    }
  })();

  inFlight.set(inflightId, { promise, intent });
  return promise;
}

async function runCheckoutMerge({
  workspaceKey,
  baseRef,
  ...action
}: Parameters<typeof runCheckoutAction>[0] & {
  actionId: CheckoutMergeActionId;
  workspaceKey?: string | null;
  baseRef?: string;
}): Promise<GitActionResult> {
  const { actionId } = action;
  let notice: GitActionResult;
  try {
    notice = await runCheckoutAction(action);
  } catch (error) {
    if (workspaceKey && baseRef && error instanceof CheckoutMergeConflictError) {
      useCheckoutGitActionsStore.setState((state) => ({
        mergeConflictByWorkspace: {
          ...state.mergeConflictByWorkspace,
          [workspaceKey]: { actionId, baseRef, viewed: false },
        },
      }));
    }
    throw error;
  }

  if (!workspaceKey || notice) return notice;
  const store = useCheckoutGitActionsStore.getState();
  const conflict = store.mergeConflictByWorkspace[workspaceKey];
  if (conflict?.actionId === actionId && conflict.baseRef === baseRef) {
    store.dismissMergeConflict(workspaceKey, conflict);
  }
}

export const useCheckoutGitActionsStore = create<CheckoutGitActionsStoreState>()((set, get) => ({
  statusByCheckout: {},
  mergeConflictByWorkspace: {},

  viewMergeConflict: (workspaceKey, conflict) => {
    set((state) => {
      if (conflict.viewed || state.mergeConflictByWorkspace[workspaceKey] !== conflict)
        return state;
      return {
        mergeConflictByWorkspace: {
          ...state.mergeConflictByWorkspace,
          [workspaceKey]: { ...conflict, viewed: true },
        },
      };
    });
  },

  dismissMergeConflict: (workspaceKey, conflict) => {
    set((state) => {
      if (state.mergeConflictByWorkspace[workspaceKey] !== conflict) return state;
      const mergeConflictByWorkspace = { ...state.mergeConflictByWorkspace };
      delete mergeConflictByWorkspace[workspaceKey];
      return { mergeConflictByWorkspace };
    });
  },

  getStatus: ({ serverId, cwd, actionId }) => {
    const key = checkoutKey(serverId, cwd);
    return get().statusByCheckout[key]?.[actionId] ?? "idle";
  },

  commit: async ({ serverId, cwd }) => {
    return runCheckoutAction({
      serverId,
      cwd,
      actionId: "commit",
      run: () =>
        runGitWrite(serverId, cwd, (client, id) =>
          client.checkoutCommit(cwd, { addAll: true, operationId: id }),
        ),
    });
  },

  pull: async ({ serverId, cwd }) => {
    await runCheckoutAction({
      serverId,
      cwd,
      actionId: "pull",
      run: async () => {
        const client = resolveClient(serverId);
        const payload = await client.checkoutPull(cwd);
        if (payload.error) {
          throw new Error(payload.error.message);
        }
      },
    });
  },

  push: async ({ serverId, cwd }) => {
    await runCheckoutAction({
      serverId,
      cwd,
      actionId: "push",
      run: async () => {
        const client = resolveClient(serverId);
        const payload = await client.checkoutPush(cwd);
        if (payload.error) {
          throw new Error(payload.error.message);
        }
      },
    });
  },

  refresh: async ({ serverId, cwd }) => {
    await runCheckoutAction({
      serverId,
      cwd,
      actionId: "refresh",
      run: async () => {
        const client = resolveClient(serverId);
        const payload = await client.checkoutRefresh(cwd);
        if (payload.error) {
          throw new Error(payload.error.message);
        }
      },
    });
  },

  pullAndPush: async ({ serverId, cwd }) => {
    await runCheckoutAction({
      serverId,
      cwd,
      actionId: "pull-and-push",
      run: async () => {
        const client = resolveClient(serverId);
        const pullPayload = await client.checkoutPull(cwd);
        if (pullPayload.error) {
          throw new Error(pullPayload.error.message);
        }
        const pushPayload = await client.checkoutPush(cwd);
        if (pushPayload.error) {
          throw new Error(pushPayload.error.message);
        }
      },
    });
  },

  createPr: async ({ serverId, cwd }) => {
    await runCheckoutAction({
      serverId,
      cwd,
      actionId: "create-pr",
      run: async () => {
        const client = resolveClient(serverId);
        const payload = await client.checkoutPrCreate(cwd, {});
        if (payload.error) {
          throw new Error(payload.error.message);
        }
      },
    });
  },

  mergePr: async ({ serverId, cwd, method }) => {
    await runCheckoutAction({
      serverId,
      cwd,
      actionId: `merge-pr-${method}`,
      run: async () => {
        const client = resolveClient(serverId);
        const payload = await client.checkoutPrMerge(cwd, { method });
        if (payload.error) {
          throw new Error(payload.error.message);
        }
      },
    });
  },

  enablePrAutoMerge: async ({ serverId, cwd, method }) => {
    const rpc = resolveAutoMergeActionsRpc(serverId);
    await runCheckoutAction({
      serverId,
      cwd,
      actionId: `enable-pr-auto-merge-${method}`,
      run: async () => {
        const client = resolveClient(serverId);
        // COMPAT(githubAutoMergeRpc): use the legacy GitHub RPC with daemons
        // that predate checkout.forge.set_auto_merge.*. Remove after 2027-01-17
        // once the supported daemon floor is >= v0.2.0.
        const payload =
          rpc === "forge"
            ? await client.checkoutForgeSetAutoMerge(cwd, { enabled: true, method })
            : await client.checkoutGithubSetAutoMerge(cwd, { enabled: true, method });
        if (payload.error) {
          throw new Error(payload.error.message);
        }
      },
    });
  },

  disablePrAutoMerge: async ({ serverId, cwd }) => {
    const rpc = resolveAutoMergeActionsRpc(serverId);
    await runCheckoutAction({
      serverId,
      cwd,
      actionId: "disable-pr-auto-merge",
      run: async () => {
        const client = resolveClient(serverId);
        // COMPAT(githubAutoMergeRpc): use the legacy GitHub RPC with daemons
        // that predate checkout.forge.set_auto_merge.*. Remove after 2027-01-17
        // once the supported daemon floor is >= v0.2.0.
        const payload =
          rpc === "forge"
            ? await client.checkoutForgeSetAutoMerge(cwd, { enabled: false })
            : await client.checkoutGithubSetAutoMerge(cwd, { enabled: false });
        if (payload.error) {
          throw new Error(payload.error.message);
        }
      },
    });
  },

  mergeBranch: ({ serverId, cwd, baseRef, targetBranch, workspaceKey }) => {
    return runCheckoutMerge({
      serverId,
      cwd,
      workspaceKey,
      baseRef: targetBranch ? `refs/heads/${targetBranch}` : baseRef,
      actionId: "merge-branch",
      intent: JSON.stringify([baseRef, targetBranch]),
      run: () =>
        runGitWrite(serverId, cwd, (client, id) =>
          client.checkoutMerge(cwd, {
            baseRef,
            targetBranch,
            strategy: "merge",
            requireCleanTarget: true,
            operationId: id,
          }),
        ),
    });
  },

  mergeFromBase: ({ serverId, cwd, baseRef, workspaceKey }) => {
    return runCheckoutMerge({
      serverId,
      cwd,
      workspaceKey,
      baseRef,
      actionId: "merge-from-base",
      intent: baseRef,
      run: () =>
        runGitWrite(serverId, cwd, (client, id) =>
          client.checkoutMergeFromBase(cwd, { baseRef, requireCleanTarget: true, operationId: id }),
        ),
    });
  },

  discardChanges: async ({ serverId, cwd, paths }) => {
    await runCheckoutAction({
      serverId,
      cwd,
      actionId: "discard-changes",
      run: async () => {
        const client = resolveClient(serverId);
        const payload = await client.checkoutDiscardChanges(cwd, { paths });
        if (!payload.success) {
          throw new Error(
            payload.error?.message ?? i18n.t("workspace.fileActions.confirmRevert.failed"),
          );
        }
      },
    });
  },
}));

export function __resetCheckoutGitActionsStoreForTests() {
  for (const timer of successTimers.values()) {
    clearTimeout(timer);
  }
  successTimers.clear();
  inFlight.clear();
  activeWrites.clear();
  useCheckoutGitActionsStore.setState({ statusByCheckout: {}, mergeConflictByWorkspace: {} });
}

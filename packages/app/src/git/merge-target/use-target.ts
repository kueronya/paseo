import { useCallback, useMemo, useState } from "react";
import { useSessionStore } from "@/stores/session-store";
import { useFetchQuery } from "@/data/query";
import { checkoutMergeStatusQueryKey } from "@/git/query-keys";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useRetainedPanelActive } from "@/components/retained-panel";
import type { MergeTargetControl } from "./types";

interface MergeTargetContext {
  serverId: string;
  cwd: string;
  currentBranch: string | null | undefined;
  baseRef: string | undefined;
}

export function useMergeTarget({
  serverId,
  cwd,
  currentBranch,
  baseRef,
  defaultBranch,
  onSelect,
}: MergeTargetContext & { defaultBranch: string; onSelect: () => void }) {
  // COMPAT(checkoutMergeTarget): added after v0.13.0; remove gate after 2027-04-25.
  const available = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.checkoutMergeTarget === true,
  );
  const [selection, setSelection] = useState<(MergeTargetContext & { branch: string }) | null>(
    null,
  );
  const matchesCheckout =
    selection?.serverId === serverId &&
    selection.cwd === cwd &&
    selection.currentBranch === currentBranch &&
    selection.baseRef === baseRef;
  const branch = matchesCheckout ? selection.branch : defaultBranch;
  const select = useCallback(
    (selectedBranch: string) => {
      setSelection({ serverId, cwd, currentBranch, baseRef, branch: selectedBranch });
      onSelect();
    },
    [serverId, cwd, currentBranch, baseRef, onSelect],
  );
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const active = useRetainedPanelActive();
  const enabled =
    available &&
    connected &&
    active &&
    Boolean(cwd && branch && currentBranch) &&
    branch !== currentBranch;
  const status = useFetchQuery({
    queryKey: [...checkoutMergeStatusQueryKey(serverId, cwd, branch), currentBranch],
    queryFn: async () => {
      if (!client) throw new Error("Host disconnected");
      const result = await client.getCheckoutMergeStatus({ cwd, targetBranch: branch });
      if (result.error) throw new Error(result.error.message);
      return result.hasCommitsToMerge;
    },
    enabled,
    dataShape: "value",
    staleTimeMs: 0,
    // Other local worktrees can update the selected target without changing this checkout's status.
    refetchInterval: 15_000,
    retry: false,
  });
  const { refetch } = status;
  const refresh = useCallback(() => {
    if (enabled) void refetch();
  }, [enabled, refetch]);
  const error = status.error?.message ?? null;
  const hasCommitsToMerge = connected && !error ? (status.data ?? null) : null;
  const mergeTarget = useMemo<MergeTargetControl>(
    () => ({
      serverId,
      cwd,
      currentBranch: currentBranch ?? null,
      branch,
      available,
      hasCommitsToMerge,
      error,
      refresh,
      onSelect: select,
    }),
    [serverId, cwd, currentBranch, branch, available, hasCommitsToMerge, error, refresh, select],
  );
  return { mergeTarget };
}

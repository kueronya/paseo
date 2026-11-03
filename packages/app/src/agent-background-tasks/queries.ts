import { useCallback, useEffect, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useFetchQuery } from "@/data/query";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { getHostRuntimeStore, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { AgentBackgroundTask } from "@getpaseo/protocol/agent-background-tasks";

type BackgroundTaskAction = { kind: "terminate"; taskId: string } | { kind: "clean" };
const EMPTY_TASKS: AgentBackgroundTask[] = [];

export function useAgentBackgroundTasks({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}) {
  const { t } = useTranslation();
  const active = useRetainedPanelActive();
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentBackgroundTasks === true,
  );
  const status = useSessionStore((state) => {
    const session = state.sessions[serverId];
    return (session?.agentDetails.get(agentId) ?? session?.agents.get(agentId))?.status;
  });
  const queryClient = useQueryClient();
  const queryKey = ["agent-background-tasks", serverId, agentId];
  const available =
    supported && status !== undefined && status !== "closed" && status !== "initializing";
  const enabled = available && active && connected;
  const requireClient = useCallback(() => {
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) throw new Error(t("agentBackgroundTasks.disconnected"));
    return client;
  }, [serverId, t]);
  const query = useFetchQuery({
    queryKey,
    queryFn: () => requireClient().listAgentBackgroundTasks(agentId),
    dataShape: "value",
    staleTimeMs: 3_000,
    enabled,
    retry: false,
    refetchInterval: (current) => (current.state.data?.supported === false ? false : 5_000),
  });
  const mutation = useMutation({
    mutationFn: async (action: BackgroundTaskAction) => {
      const client = requireClient();
      if (action.kind === "clean") return client.cleanAgentBackgroundTasks(agentId);
      return client.terminateAgentBackgroundTask(agentId, action.taskId);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
  const { mutate } = mutation;
  const { refetch } = query;
  // Reloading a provider can change native support under the same Paseo agent ID.
  const previousStatus = useRef(status);
  useEffect(() => {
    if (previousStatus.current === status) return;
    previousStatus.current = status;
    if (enabled)
      void queryClient.invalidateQueries({
        queryKey: ["agent-background-tasks", serverId, agentId],
      });
  }, [agentId, enabled, queryClient, serverId, status]);
  const stop = useCallback((taskId: string) => mutate({ kind: "terminate", taskId }), [mutate]);
  const stopAll = useCallback(() => mutate({ kind: "clean" }), [mutate]);
  const refresh = useCallback(() => {
    void refetch();
  }, [refetch]);
  const tasks = query.data?.tasks ?? EMPTY_TASKS;
  const visible = available && (tasks.length > 0 || mutation.isError || query.isError);
  return { visible, active, connected, tasks, query, mutation, stop, stopAll, refresh };
}

export type AgentBackgroundTasksView = ReturnType<typeof useAgentBackgroundTasks>;

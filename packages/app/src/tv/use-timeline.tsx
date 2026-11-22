import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  getHostRuntimeStore,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { selectAgentTimelineState, useSessionStore } from "@/stores/session-store";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useClientActivity } from "@/hooks/use-client-activity";
import { deriveAgentStreamTurnLiveness } from "@/timeline/session-stream-reducers";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import type { ViewedTimelineOwner } from "@/timeline/viewed-timeline-sync";

export function useTVTimeline(serverId: string, agentId: string) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const visible = useAppVisible();
  const [owner, setOwner] = useState<ViewedTimelineOwner | null>(null);

  useEffect(() => {
    if (!client) return;
    const runtime = getHostRuntimeStore();
    const sync = runtime.createViewedTimelineOwner(serverId, {
      observe: (agentIds) => {
        const observation = client.observeTimeline(agentIds);
        observation.subscribe({
          snapshot: () => {},
          update: (message) => {
            if (message.type === "agent_stream") {
              const { agentId: streamAgentId, event, timestamp, seq, epoch } = message.payload;
              const update = { event, timestamp: new Date(timestamp), seq, epoch };
              const liveness = deriveAgentStreamTurnLiveness([update]);
              if (liveness.length > 0)
                runtime.applyAgentTurnLiveness(serverId, streamAgentId, liveness);
              sync.enqueueStreamEvent(streamAgentId, update);
            } else if (message.type === "agent.timeline.replacement") {
              void runtime
                .fetchAgentTimeline(serverId, message.payload.agentId, planTimelineTailFetch())
                .catch((error: unknown) => console.warn("[TV] Timeline replacement failed", error));
            }
          },
        });
        return observation;
      },
      readCursor: (id) => {
        const timeline = selectAgentTimelineState(
          useSessionStore.getState().sessions[serverId],
          id,
        );
        return timeline.status === "synced" && timeline.range
          ? { epoch: timeline.range.epoch, endSeq: timeline.range.endSeq }
          : undefined;
      },
      fetchPage: (id, request) => runtime.fetchAgentTimeline(serverId, id, request),
      fetchLatestTail: (id) => runtime.fetchAgentTimeline(serverId, id, planTimelineTailFetch()),
      reportError: (error) => console.warn("[TV] Timeline synchronization failed", error),
      schedule: (task, delayMs) => {
        const timer = setTimeout(task, delayMs);
        return () => clearTimeout(timer);
      },
    });
    useSessionStore.getState().setViewedTimelineSync(serverId, sync);
    setOwner(sync);
    return () => {
      if (useSessionStore.getState().sessions[serverId]?.viewedTimelineSync === sync) {
        useSessionStore.getState().setViewedTimelineSync(serverId, null);
      }
      sync.dispose();
      setOwner(null);
    };
  }, [client, serverId]);

  useEffect(() => {
    owner?.setActive(visible);
    owner?.setConnected(connected);
    owner?.replaceVisibleAgentIds("tv-chat", [agentId]);
    useSessionStore.getState().setFocusedAgentId(serverId, agentId);
    return () => {
      owner?.replaceVisibleAgentIds("tv-chat", []);
      useSessionStore.getState().setFocusedAgentId(serverId, null);
    };
  }, [agentId, connected, owner, serverId, visible]);

  const subscribe = useCallback(
    (listener: () => void) => owner?.subscribe(listener) ?? (() => {}),
    [owner],
  );
  const readStatus = useCallback(
    () => owner?.getAgentTimelineStatus(agentId) ?? "pending",
    [agentId, owner],
  );
  const status = useSyncExternalStore(subscribe, readStatus, readStatus);
  return { client, connected, owner, status };
}

export function TVClientActivity({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string | null;
}) {
  const client = useHostRuntimeClient(serverId);
  return client ? (
    <TVClientActivityConnected
      key={`${serverId}:${getHostRuntimeStore().getSnapshot(serverId)?.clientGeneration}`}
      client={client}
      agentId={agentId}
    />
  ) : null;
}

function TVClientActivityConnected({
  client,
  agentId,
}: {
  client: NonNullable<ReturnType<typeof useHostRuntimeClient>>;
  agentId: string | null;
}) {
  useClientActivity({ client, focusedAgentId: agentId, focusedTerminalId: null });
  return null;
}

import { getAttentionKey } from "@getpaseo/protocol/agent-state-bucket";
import Check from "lucide-react-native/icons/check";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { Button } from "@/components/ui/button";
import { getStatusBucketLabel } from "@/hooks/sidebar-status-view-model";
import { useMarkAgentDone } from "@/hooks/use-mark-agent-done";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { selectAgentTurnPresentation, useSessionStore, type Agent } from "@/stores/session-store";
import { keepEditorFocused } from "./keyboard-scope";
import { composerPillStyles } from "./pill-styles";
import { ComposerTrackMark } from "./tracks";

type ReviewStatus = "attention" | "failed" | "needs_follow_up";

function getReviewStatus(agent: Agent | undefined): ReviewStatus {
  if (agent?.requiresAttention && agent.attentionReason === "error") return "failed";
  if (agent?.requiresAttention && agent.attentionReason === "finished") return "attention";
  return agent?.reviewResult?.followUpAt ? "needs_follow_up" : "attention";
}

export function ReviewResultPill({ serverId, agentId }: { serverId: string; agentId: string }) {
  const markDone = useMarkAgentDone(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const { resultId, reviewStatus, attentionKey, running } = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[serverId];
      const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
      return {
        resultId: agent?.reviewResult?.id,
        reviewStatus: getReviewStatus(agent),
        attentionKey: getAttentionKey({
          attentionReason: agent?.attentionReason,
          attentionTimestamp: agent?.attentionTimestamp?.toISOString(),
          reviewResult: agent?.reviewResult,
        }),
        running: selectAgentTurnPresentation(session, agentId).isActive,
      };
    }),
  );
  // The daemon can clear the result before the RPC resolves. Keep that result's
  // feedback mounted; a newer result gets its own button and request state.
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const id = resultId ?? submittedId;
  if (!id || !markDone || running) return null;
  return (
    <ReviewResultAction
      key={id}
      agentId={agentId}
      resultId={id}
      hasResult={Boolean(resultId)}
      reviewStatus={reviewStatus}
      attentionKey={attentionKey}
      connected={connected}
      onSubmit={setSubmittedId}
      markDone={markDone}
    />
  );
}

type SaveState =
  | { phase: "idle" | "success" | "dismissed" }
  | { phase: "pending"; reviewStatus: ReviewStatus };

// Saving and Done are live feedback even though the button no longer accepts presses.
const feedbackStyle = { opacity: 1 } as const;

function ReviewResultAction({
  agentId,
  resultId,
  hasResult,
  reviewStatus,
  attentionKey,
  connected,
  onSubmit,
  markDone,
}: {
  agentId: string;
  resultId: string;
  hasResult: boolean;
  reviewStatus: ReviewStatus;
  attentionKey: string | null;
  connected: boolean;
  onSubmit: (resultId: string) => void;
  markDone: (agentId: string, resultId: string, attentionKey: string | null) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<SaveState>({ phase: "idle" });
  const submitted = useRef(false);
  const press = useCallback(async () => {
    if (submitted.current || !hasResult || !connected) return;
    submitted.current = true;
    onSubmit(resultId);
    setState({ phase: "pending", reviewStatus });
    const saved = await markDone(agentId, resultId, attentionKey);
    submitted.current = saved;
    setState({ phase: saved ? "success" : "idle" });
  }, [agentId, attentionKey, connected, hasResult, markDone, reviewStatus, onSubmit, resultId]);
  useEffect(() => {
    if (state.phase !== "success") return;
    const timer = setTimeout(() => setState({ phase: "dismissed" }), 1200);
    return () => clearTimeout(timer);
  }, [state.phase]);
  const pending = state.phase === "pending";
  const success = state.phase === "success";
  const showingFeedback = pending || success;
  const bodyStyle = useMemo(
    () => [
      composerPillStyles.body,
      composerPillStyles.actionTarget,
      showingFeedback && feedbackStyle,
    ],
    [showingFeedback],
  );
  const shownStatus = pending ? state.reviewStatus : reviewStatus;
  const mark = useMemo(() => <ComposerTrackMark bucket={shownStatus} />, [shownStatus]);
  if (state.phase === "dismissed" || (state.phase === "idle" && !hasResult)) return null;

  const status = getStatusBucketLabel(shownStatus, t);
  const action = t(pending ? "common.states.saving" : "workspace.tabs.menu.markDone");
  const label = success ? t("sidebar.statusBucket.done") : `${status} · ${action}`;
  return (
    <Button
      testID="composer-mark-done"
      size="sm"
      variant="secondary"
      style={bodyStyle}
      hoverStyle={composerPillStyles.bodyActive}
      accessibilityLabel={label}
      accessibilityLiveRegion="polite"
      numberOfLines={1}
      loading={pending}
      disabled={!connected || state.phase !== "idle"}
      onPointerDown={keepEditorFocused}
      onPress={press}
      leftIcon={success ? Check : mark}
    >
      {success ? (
        label
      ) : (
        <>
          <Text style={composerPillStyles.label}>{status} · </Text>
          {action}
        </>
      )}
    </Button>
  );
}

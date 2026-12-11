import { useCallback, useMemo } from "react";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";
import { i18n } from "@/i18n/i18next";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { markWorkspaceUnread } from "@/workspace/mark-unread";

export interface WorkspaceReadStateController {
  hasClearableAttention: boolean;
  canMarkUnread: boolean;
  clearAttention: () => Promise<void>;
  markUnread: () => Promise<void>;
}

export function resolveWorkspaceReadStateFlags({
  statusBucket,
  supportsMarkUnread,
  supportsChatReview = false,
  attentionKeys,
}: {
  statusBucket: SidebarStateBucket;
  supportsMarkUnread: boolean;
  supportsChatReview?: boolean;
  attentionKeys?: WorkspaceDescriptor["attentionKeys"];
}): {
  hasClearableAttention: boolean;
  canMarkUnread: boolean;
} {
  return {
    hasClearableAttention: supportsChatReview
      ? Object.keys(attentionKeys ?? {}).length > 0
      : statusBucket === "attention" || statusBucket === "failed",
    canMarkUnread: !supportsChatReview && supportsMarkUnread && statusBucket === "done",
  };
}

export function useWorkspaceReadState({
  serverId,
  workspaceId,
  statusBucket,
  attentionKeys,
  reviewResults,
}: {
  serverId: string;
  workspaceId: string;
  statusBucket: SidebarStateBucket;
  attentionKeys?: WorkspaceDescriptor["attentionKeys"];
  reviewResults?: WorkspaceDescriptor["reviewResults"];
}): WorkspaceReadStateController {
  // COMPAT(agentFollowUp): added in v0.17.2, remove legacy sidebar action after 2027-05-22.
  const supportsChatReview = useHostFeature(serverId, "agentFollowUp");
  const supportsWorkspaceUnread = useHostFeature(serverId, "workspaceMarkUnread");
  const { hasClearableAttention, canMarkUnread } = resolveWorkspaceReadStateFlags({
    statusBucket,
    supportsChatReview,
    supportsMarkUnread: supportsWorkspaceUnread,
    attentionKeys,
  });

  const clearAttention = useCallback(async () => {
    if (!hasClearableAttention) {
      return;
    }
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) {
      throw new Error(i18n.t("workspace.terminal.hostDisconnected"));
    }
    await client.clearWorkspaceAttention(
      workspaceId,
      supportsChatReview
        ? {
            observedAttentionKeys: attentionKeys ?? {},
            observedResultIds: reviewResults?.map((result) => result.id) ?? [],
          }
        : undefined,
    );
  }, [
    hasClearableAttention,
    serverId,
    workspaceId,
    attentionKeys,
    reviewResults,
    supportsChatReview,
  ]);

  const markUnread = useCallback(async () => {
    if (canMarkUnread) await markWorkspaceUnread(serverId, workspaceId);
  }, [canMarkUnread, serverId, workspaceId]);

  return useMemo(
    () => ({ hasClearableAttention, canMarkUnread, clearAttention, markUnread }),
    [hasClearableAttention, canMarkUnread, clearAttention, markUnread],
  );
}

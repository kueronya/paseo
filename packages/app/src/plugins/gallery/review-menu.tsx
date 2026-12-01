import { useCallback, useMemo, useRef, useState } from "react";
import { ShieldQuestion } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import type { PluginListing } from "@getpaseo/protocol/plugin-registry";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuLabel,
  useDropdownMenuClose,
} from "@/components/ui/dropdown-menu";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { dispatchComposerAgentMessage, queueComposerMessage } from "@/composer/actions";
import { resolveActiveSendBehavior } from "@/composer/input/state";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { useToast } from "@/contexts/toast-api-context";
import { useDirectoryDemand } from "@/hooks/use-directory-demand";
import { useAppSettings } from "@/hooks/use-settings";
import { getHostRuntimeStore, useHostRuntimeSnapshot } from "@/runtime/host-runtime";
import { selectAgentTurnPresentation, useSessionStore, type Agent } from "@/stores/session-store";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { listingText, reviewArtifact } from "./listing";
import { pluginErrorText } from "./error-text";

const ReviewIcon = withUnistyles(ShieldQuestion);
const icon = <ReviewIcon size={16} uniProps={mutedIconColorMapping} />;

export function PluginReviewMenu({
  serverId,
  listing,
  disabled,
}: {
  serverId: string;
  listing: PluginListing;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const label = t("settings.plugins.gallery.review.action", {
    name: listingText(listing, i18n.language).name,
  });
  return (
    <DropdownMenu compactMode="sheet">
      <ToolbarButton
        kind="menu"
        label={label}
        disabled={disabled}
        testID={`plugin-review-${listing.id}`}
      >
        {icon}
      </ToolbarButton>
      <DropdownMenuContent
        side="bottom"
        align="end"
        width={320}
        maxHeight={480}
        scrollable
        sheetTitle={label}
      >
        <ReviewRequest serverId={serverId} listing={listing} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ReviewRequest({ serverId, listing }: { serverId: string; listing: PluginListing }) {
  const { t } = useTranslation();
  const artifact = reviewArtifact(listing);
  if (!artifact)
    return (
      <DropdownMenuItem disabled description={t("settings.plugins.gallery.review.missingPin")}>
        {t("settings.plugins.gallery.review.unavailable")}
      </DropdownMenuItem>
    );
  const prompt =
    t("settings.plugins.gallery.review.prompt") +
    "\n\n" +
    JSON.stringify({ id: listing.id, artifact }, null, 2);

  return <ReviewRecipients serverId={serverId} prompt={prompt} />;
}

function ReviewRecipients({ serverId, prompt }: { serverId: string; prompt: string }) {
  const { t } = useTranslation();
  const close = useDropdownMenuClose();
  const toast = useToast();
  const { settings } = useAppSettings();
  useDirectoryDemand(serverId);
  const host = useHostRuntimeSnapshot(serverId);
  const directory = useSessionStore((state) => state.sessions[serverId]?.agents);
  const agents = useMemo(
    () =>
      Array.from(directory?.values() ?? [])
        .filter((agent) => !agent.archivedAt && !agent.background)
        .sort((a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime()),
    [directory],
  );
  const sending = useRef(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    void getHostRuntimeStore().refreshDirectories(serverId);
  }, [serverId]);
  const send = useCallback(
    async (agent: Agent) => {
      if (sending.current) return;
      sending.current = true;
      setPending(agent.id);
      setError(null);
      try {
        const runtime = getHostRuntimeStore().getSnapshot(serverId);
        if (!runtime?.client || runtime.connectionStatus !== "online")
          throw new Error(t("workspace.terminal.hostDisconnected"));
        const store = useSessionStore.getState();
        const session = store.sessions[serverId];
        const turn = selectAgentTurnPresentation(session, agent.id);
        const behavior = resolveActiveSendBehavior(
          settings.sendBehavior,
          agent.pendingPermissions.length > 0,
        );
        if (turn.isActive && behavior === "queue") {
          queueComposerMessage({
            agentId: agent.id,
            text: prompt,
            attachments: [],
            queue: {
              read: (id) => session?.queuedMessages.get(id) ?? [],
              write: (updater) => store.setQueuedMessages(serverId, updater),
            },
          });
        } else {
          await dispatchComposerAgentMessage({
            client: runtime.client,
            agentId: agent.id,
            text: prompt,
            attachments: [],
            encodeImages: async () => [],
            submission: createMessageSubmissionWriter(serverId),
            activeTurnBehavior: behavior === "steer" ? "steer" : "interrupt",
            activeTurnId: turn.turnId ?? undefined,
          });
        }
        close();
        navigateToAgent({
          serverId,
          agentId: agent.id,
          workspaceId: agent.workspaceId,
          asTab: true,
        });
      } catch (cause) {
        setError(pluginErrorText(cause));
      } finally {
        sending.current = false;
        setPending(null);
      }
    },
    [close, prompt, serverId, settings.sendBehavior, t],
  );

  const copyPrompt = useCallback(async () => {
    try {
      await copyToClipboard(prompt);
      toast.show(t("common.states.copied"));
    } catch {
      toast.error(t("common.errors.unableToCopy"));
    }
  }, [prompt, t, toast]);

  return (
    <>
      <DropdownMenuLabel>{t("review.feedback.chooseAgent")}</DropdownMenuLabel>
      {error ? (
        <DropdownMenuItem disabled description={error}>
          {t("common.errors.error")}
        </DropdownMenuItem>
      ) : null}
      {host?.agentDirectoryError ? (
        <DropdownMenuItem
          onSelect={refresh}
          closeOnSelect={false}
          description={host.agentDirectoryError}
        >
          {t("common.actions.retry")}
        </DropdownMenuItem>
      ) : null}
      {agents.length === 0 && !host?.agentDirectoryError ? (
        <DropdownMenuHint>
          {host?.hasEverLoadedAgentDirectory
            ? t("settings.plugins.gallery.review.empty")
            : t("common.loading")}
        </DropdownMenuHint>
      ) : null}
      {agents.map((agent) => (
        <ReviewRecipient
          key={agent.id}
          agent={agent}
          pending={pending === agent.id}
          disabled={pending !== null || host?.connectionStatus !== "online"}
          onSend={send}
        />
      ))}
      <DropdownMenuItem disabled={pending !== null} onSelect={copyPrompt}>
        {t("settings.plugins.gallery.review.copy")}
      </DropdownMenuItem>
    </>
  );
}

function ReviewRecipient({
  agent,
  pending,
  disabled,
  onSend,
}: {
  agent: Agent;
  pending: boolean;
  disabled: boolean;
  onSend(agent: Agent): Promise<void>;
}) {
  const select = useCallback(() => void onSend(agent), [agent, onSend]);
  return (
    <DropdownMenuItem
      testID={`plugin-review-agent-${agent.id}`}
      disabled={disabled}
      status={pending ? "pending" : "idle"}
      closeOnSelect={false}
      description={agent.cwd}
      onSelect={select}
    >
      {agent.title || agent.id}
    </DropdownMenuItem>
  );
}

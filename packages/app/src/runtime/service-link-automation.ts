import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

type PendingLink = Awaited<ReturnType<DaemonClient["getPendingServiceLinks"]>>["links"][number];
type AutomationClient = Pick<DaemonClient, "getPendingServiceLinks" | "updateServiceLink">;

/** The host runtime owns scheduling; this owner serializes delivery and releases failed opens. */
export function createServiceLinkAutomation(deps: {
  client: AutomationClient;
  resolveUrl: (link: PendingLink) => string | null;
  open: (link: PendingLink, url: string) => Promise<void>;
  createToken: () => string;
  onError: (error: unknown) => void;
}) {
  let active = true;
  let running = false;
  return {
    stop() {
      active = false;
    },
    async run(): Promise<void> {
      if (!active || running) return;
      running = true;
      try {
        const pending = await deps.client.getPendingServiceLinks();
        if (pending.error) throw new Error(pending.error);
        for (const link of pending.links) {
          if (!active) break;
          const url = deps.resolveUrl(link);
          if (!url) continue;
          const claim = { workspaceId: link.workspaceId, key: link.key, token: deps.createToken() };
          const result = await deps.client.updateServiceLink({ ...claim, action: "claim" });
          if (result.error) throw new Error(result.error);
          if (!result.accepted) continue;
          try {
            if (!active) {
              await deps.client.updateServiceLink({ ...claim, action: "release" });
              break;
            }
            await deps.open(link, url);
            const completed = await deps.client.updateServiceLink({ ...claim, action: "complete" });
            if (completed.error) throw new Error(completed.error);
          } catch (error) {
            await deps.client
              .updateServiceLink({ ...claim, action: "release" })
              .catch(() => undefined);
            deps.onError(error);
          }
        }
      } catch (error) {
        deps.onError(error);
      } finally {
        running = false;
      }
    },
  };
}

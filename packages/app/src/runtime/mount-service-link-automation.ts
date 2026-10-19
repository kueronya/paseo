import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ActiveConnection } from "./host-runtime";
import { createServiceLinkAutomation } from "./service-link-automation";
import { getIsElectron } from "@/constants/platform";
import {
  resolveWorkspaceScriptLink,
  resolveWorkspaceScriptQuickLinks,
} from "@/utils/workspace-script-links";
import { useWorkspaceServiceRoutePreferencesStore } from "@/workspace-service-routes/store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { createWorkspaceBrowser, getBrowserRecord, useBrowserStore } from "@/desktop/browser/store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { openServiceUrl } from "@/utils/open-service-url";

export function mountServiceLinkAutomation(input: {
  client: DaemonClient;
  serverId: string;
  activeConnection: ActiveConnection;
}): () => void {
  // Automatic tabs belong to the desktop. Other clients leave delivery pending.
  if (!getIsElectron()) return () => {};
  const { client, serverId, activeConnection } = input;
  const automation = createServiceLinkAutomation({
    client,
    createToken: () => crypto.randomUUID(),
    onError: (error) => console.warn("Failed to open automatic service link", error),
    resolveUrl: (link) => {
      const resolved = resolveWorkspaceScriptLink({ script: link.script, activeConnection });
      const preference = useWorkspaceServiceRoutePreferencesStore.getState().byServerId[serverId];
      const target =
        resolved.targets.find((entry) => entry.kind === preference) ?? resolved.primary;
      if (!target) return null;
      return (
        resolveWorkspaceScriptQuickLinks({
          baseUrl: target.url,
          links: [{ label: link.label, path: link.path }],
        })[0]?.url ?? null
      );
    },
    open: async (link, url) => {
      const workspaceKey = buildWorkspaceTabPersistenceKey({
        serverId,
        workspaceId: link.workspaceId,
      });
      if (!workspaceKey) throw new Error("Workspace is unavailable");
      const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
      const existing =
        layout &&
        collectAllTabs(layout.root).some(
          (tab) =>
            tab.target.kind === "browser" && getBrowserRecord(tab.target.browserId)?.url === url,
        );
      if (existing) return;
      await openServiceUrl(url, {
        openInApp: (initialUrl) => {
          const { browserId } = createWorkspaceBrowser({ initialUrl });
          useWorkspaceLayoutStore.getState().openTab({
            workspaceKey,
            target: { kind: "browser", browserId },
            intent: "background",
          });
        },
      });
    },
  });
  const run = () => {
    // COMPAT(workspaceServiceAutomation): added in v0.12.0, remove gate after 2027-04-20 once daemon floor >= v0.12.0.
    if (!client.getLastServerInfoMessage()?.features?.workspaceServiceAutomation) return;
    if (!useBrowserStore.persist.hasHydrated() || !useWorkspaceLayoutStore.persist.hasHydrated())
      return;
    void automation.run();
  };
  const unsubscribe = client.subscribeConnectionStatus(run);
  // Also covers readiness changes and a desktop connecting after the trigger fired.
  const timer = setInterval(run, 5_000);
  run();
  return () => {
    clearInterval(timer);
    unsubscribe();
    automation.stop();
  };
}

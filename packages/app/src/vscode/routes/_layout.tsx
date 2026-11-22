import { Slot } from "expo-router";
import { AppRoot } from "@/app/_layout";
import { MobilePanelsProvider } from "@/mobile-panels/provider";
import { HorizontalScrollProvider } from "@/contexts/horizontal-scroll-context";
import { CommandCenterProvider } from "@/command-center/provider";
import { FloatingPanelPortalHost } from "@/components/ui/floating-panel-portal";
import { AddProjectFlowHost } from "@/components/add-project-flow-host";
import { ProviderSettingsHost } from "@/components/provider-settings-host";
import { WorkspaceSetupDialog } from "@/components/workspace-setup-dialog";
import { HostChooserModal } from "@/hosts/host-chooser";

export default function EmbeddedLayout() {
  return (
    <AppRoot>
      <MobilePanelsProvider>
        <HorizontalScrollProvider>
          <CommandCenterProvider>
            <Slot />
            <FloatingPanelPortalHost />
            <AddProjectFlowHost />
            <ProviderSettingsHost />
            <WorkspaceSetupDialog />
            <HostChooserModal />
          </CommandCenterProvider>
        </HorizontalScrollProvider>
      </MobilePanelsProvider>
    </AppRoot>
  );
}

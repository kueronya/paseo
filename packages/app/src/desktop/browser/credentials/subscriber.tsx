import { useEffect } from "react";
import { getIsElectron } from "@/constants/platform";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { readBrowserCredentialRendererEvent, useBrowserCredentialPromptStore } from "./model";

export function BrowserCredentialPromptSubscriber() {
  useEffect(() => {
    if (!getIsElectron()) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenToDesktopEvent("browser-credentials", (payload) => {
      const event = readBrowserCredentialRendererEvent(payload);
      if (disposed || !event) {
        return;
      }
      const store = useBrowserCredentialPromptStore.getState();
      if (event.type === "clear") {
        store.clear(event.browserId, event.promptId);
      } else {
        store.show(event);
      }
    }).then((dispose) => {
      if (disposed) {
        dispose();
      } else {
        unlisten = dispose;
      }
      return undefined;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return null;
}

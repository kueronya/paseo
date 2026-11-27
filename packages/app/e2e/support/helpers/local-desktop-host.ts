import type { Page } from "@playwright/test";
import type { DesktopOpenerBridge } from "../../../src/desktop/host";

interface WindowsFileOpener {
  runExtensions: readonly string[];
  runExecutable: NonNullable<DesktopOpenerBridge["runExecutable"]>;
}

// Poses as the desktop app running the e2e daemon as its own managed daemon, so
// `useIsLocalDaemon` reports the host as this machine. `directory` is where the
// desktop bridge claims dropped files live on disk.
export async function installLocalDesktopHost(
  page: Page,
  directory: string,
  windowsOpener?: WindowsFileOpener,
): Promise<void> {
  const serverId = process.env.E2E_SERVER_ID;
  if (!serverId) {
    throw new Error("E2E_SERVER_ID is not set");
  }
  if (windowsOpener)
    await page.exposeFunction("paseoE2eRunExecutable", windowsOpener.runExecutable);
  await page.addInitScript(
    (localHost: { serverId: string; directory: string; runExtensions?: readonly string[] }) => {
      const desktopWindow = window as typeof window & {
        paseoDesktop: unknown;
        paseoE2eRunExecutable: WindowsFileOpener["runExecutable"];
      };
      const { runExtensions } = localHost;
      desktopWindow.paseoDesktop = {
        platform: runExtensions ? "win32" : "linux",
        opener: runExtensions && {
          runExtensions,
          runExecutable: (input: Parameters<WindowsFileOpener["runExecutable"]>[0]) =>
            desktopWindow.paseoE2eRunExecutable(input),
        },
        invoke: async (command: string) => {
          if (command === "desktop_daemon_status") {
            return {
              serverId: localHost.serverId,
              status: "running",
              listen: null,
              hostname: null,
              pid: null,
              home: "",
              version: null,
              desktopManaged: true,
              error: null,
            };
          }
          return null;
        },
        getPendingOpenProject: async () => null,
        events: { on: async () => () => undefined },
        webUtils: { getPathForFile: (file: File) => `${localHost.directory}/${file.name}` },
      };
    },
    { serverId, directory, runExtensions: windowsOpener?.runExtensions },
  );
}

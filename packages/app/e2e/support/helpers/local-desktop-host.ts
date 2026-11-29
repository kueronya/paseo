import type { Page } from "@playwright/test";
import type { DesktopEditorBridge, DesktopOpenerBridge } from "../../../src/desktop/host";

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
  options: { fileManager?: string | null } | WindowsFileOpener = {},
): Promise<void> {
  const serverId = process.env.E2E_SERVER_ID;
  if (!serverId) {
    throw new Error("E2E_SERVER_ID is not set");
  }
  const windowsOpener = "runExecutable" in options ? options : undefined;
  if (windowsOpener)
    await page.exposeFunction("paseoE2eRunExecutable", windowsOpener.runExecutable);
  await page.addInitScript(
    (localHost: {
      serverId: string;
      directory: string;
      fileManager: string | null;
      runExtensions?: readonly string[];
    }) => {
      const desktopWindow = window as typeof window & {
        paseoDesktop: unknown;
        paseoE2eRunExecutable: WindowsFileOpener["runExecutable"];
      };
      const { runExtensions } = localHost;
      const { fileManager } = localHost;
      const editor: DesktopEditorBridge | undefined = fileManager
        ? {
            listTargets: async () => [
              {
                id: "file-manager",
                label: fileManager,
                kind: "file-manager",
                icon: { kind: "symbol", name: "folder" },
              },
            ],
            openTarget: async () => undefined,
            openDefaultApp: async () => undefined,
          }
        : undefined;
      desktopWindow.paseoDesktop = {
        platform: runExtensions ? "win32" : "linux",
        editor,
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
    {
      serverId,
      directory,
      runExtensions: windowsOpener?.runExtensions,
      fileManager: "fileManager" in options ? (options.fileManager ?? null) : null,
    },
  );
}

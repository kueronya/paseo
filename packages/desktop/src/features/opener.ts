import { realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, sep } from "node:path";
import { z } from "zod";

interface ExternalUrlOwner {
  open(url: string): Promise<void>;
}

const EXTERNAL_PROTOCOLS = new Set(["http:", "https:"]);

const asExternalUrl = (input: unknown): URL | undefined => {
  if (typeof input !== "string" || !URL.canParse(input)) return undefined;
  const candidate = new URL(input);
  return EXTERNAL_PROTOCOLS.has(candidate.protocol) ? candidate : undefined;
};

export function createExternalUrlOpener(owner: ExternalUrlOwner) {
  return async (candidate: unknown): Promise<void> => {
    const url = asExternalUrl(candidate);
    if (url === undefined) {
      throw new Error("Only HTTP(S) URLs can open externally.");
    }
    return owner.open(url.href);
  };
}

const WindowsExecutableInput = z.object({
  workspacePath: z.string().min(1),
  filePath: z.string().min(1),
});
const WINDOWS_RUN_EXTENSIONS = new Set([".exe", ".bat", ".cmd"]);
const INVALID_WINDOWS_RUN_PATH = "Choose an .exe, .bat, or .cmd file in the local workspace.";

interface WindowsExecutableOwner {
  platform: NodeJS.Platform;
  open(filePath: string): Promise<string>;
}

export function createWindowsExecutableOpener(owner: WindowsExecutableOwner) {
  return async (input: unknown, confirm: (filePath: string) => Promise<boolean>): Promise<void> => {
    if (owner.platform !== "win32") {
      throw new Error("Running this file requires Paseo Desktop on Windows.");
    }
    const { workspacePath, filePath } = WindowsExecutableInput.parse(input);
    if (
      !isAbsolute(workspacePath) ||
      !isAbsolute(filePath) ||
      !WINDOWS_RUN_EXTENSIONS.has(extname(filePath).toLowerCase())
    ) {
      throw new Error(INVALID_WINDOWS_RUN_PATH);
    }
    const [workspace, executable] = await Promise.all([
      realpath(workspacePath),
      realpath(filePath),
    ]);
    const relativePath = relative(workspace, executable);
    if (
      !relativePath ||
      relativePath === ".." ||
      relativePath.startsWith(`..${sep}`) ||
      isAbsolute(relativePath) ||
      !WINDOWS_RUN_EXTENSIONS.has(extname(executable).toLowerCase()) ||
      !(await stat(executable)).isFile()
    ) {
      throw new Error(INVALID_WINDOWS_RUN_PATH);
    }
    if (!(await confirm(executable))) return;
    const error = await owner.open(executable);
    if (error) throw new Error(error);
  };
}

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
const WINDOWS_RUN_EXTENSIONS = [
  ".exe",
  ".bat",
  ".cmd",
  ".msi",
  ".msp",
  ".msix",
  ".msixbundle",
  ".appx",
  ".appxbundle",
];
const WINDOWS_SCRIPT_HOST_EXTENSIONS = new Set([".js", ".jse", ".vbs", ".vbe", ".wsf", ".wsh"]);
const INVALID_WINDOWS_RUN_PATH = "Choose a supported file in the local workspace.";

export function getWindowsRunExtensions(pathExt: string | undefined): string[] {
  // PATHEXT covers commands. Windows opens installer packages through their shell associations.
  // Script Host extensions can open source files in a different runtime than their project uses.
  const configured = (pathExt ?? "")
    .split(";")
    .map((extension) => extension.trim().toLowerCase())
    .filter(
      (extension) =>
        /^\.[a-z0-9][a-z0-9_-]*$/.test(extension) && !WINDOWS_SCRIPT_HOST_EXTENSIONS.has(extension),
    );
  return [...new Set([...WINDOWS_RUN_EXTENSIONS, ...configured])];
}

interface WindowsExecutableOwner {
  platform: NodeJS.Platform;
  extensions: readonly string[];
  open(filePath: string): Promise<string>;
}

export function createWindowsExecutableOpener(owner: WindowsExecutableOwner) {
  const extensions = new Set(owner.extensions);
  const pending = new Set<string>();
  return async (input: unknown, confirm: (filePath: string) => Promise<boolean>): Promise<void> => {
    if (owner.platform !== "win32") {
      throw new Error("Running this file requires Paseo Desktop on Windows.");
    }
    const { workspacePath, filePath } = WindowsExecutableInput.parse(input);
    if (
      !isAbsolute(workspacePath) ||
      !isAbsolute(filePath) ||
      !extensions.has(extname(filePath).toLowerCase())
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
      !extensions.has(extname(executable).toLowerCase()) ||
      !(await stat(executable)).isFile()
    ) {
      throw new Error(INVALID_WINDOWS_RUN_PATH);
    }
    if (pending.has(executable)) return;
    pending.add(executable);
    try {
      if (!(await confirm(executable))) return;
      const error = await owner.open(executable);
      if (error) throw new Error(error);
    } finally {
      pending.delete(executable);
    }
  };
}

import type { ChildProcess, SpawnOptions } from "node:child_process";
import { spawn as nodeSpawn } from "node:child_process";
import { access, readFile, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path, { posix, win32 } from "node:path";
import { stripAppImageRuntimeEnv } from "@getpaseo/server/process";
import { app, shell } from "electron";

import type {
  EditorTargetDirectoryEntry,
  EditorTargetIcon,
  EditorTargetRuntime,
} from "./target.js";

interface SpawnedProcess {
  once(event: "error", handler: (error: Error) => void): SpawnedProcess;
  once(event: "spawn", handler: () => void): SpawnedProcess;
  unref(): void;
}

export interface RecordedEditorLaunch {
  command: string;
  args: string[];
  options: SpawnOptions;
}

export interface EditorTargetRuntimeOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  pathExists?: (path: string) => Promise<boolean>;
  readDirectory?: (path: string) => Promise<EditorTargetDirectoryEntry[]>;
  spawn?: (command: string, args: string[], options: SpawnOptions) => SpawnedProcess;
  openPath?: (path: string) => Promise<string>;
  revealPath?: (path: string) => void;
  loadIcon?: (fileName: string) => Promise<EditorTargetIcon>;
  homeDirectory?: string;
}

const RUNTIME_CONTROL_ENV_KEYS = [
  "PASEO_NODE_ENV",
  "PASEO_DESKTOP_MANAGED",
  "PASEO_SUPERVISED",
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_NO_ATTACH_CONSOLE",
] as const;

const MAX_CONCURRENT_FILE_OPERATIONS = 8;

function createFileOperationQueue() {
  let active = 0;
  const waiting: Array<() => void> = [];

  return async function run<T>(operation: () => Promise<T>): Promise<T> {
    await new Promise<void>((resolve) => {
      function acquire() {
        active += 1;
        resolve();
      }
      if (active < MAX_CONCURRENT_FILE_OPERATIONS) acquire();
      else waiting.push(acquire);
    });
    try {
      return await operation();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    // Node's existsSync also stats successful Windows probes: access alone accepts
    // dangling symlinks/junctions, which must not become installed editors or open targets.
    if (process.platform === "win32") await stat(targetPath);
    return true;
  } catch {
    // Match existsSync: inaccessible paths are unavailable editor candidates.
    return false;
  }
}

async function firstExistingPath(
  candidates: readonly string[],
  exists: (targetPath: string) => Promise<boolean>,
): Promise<string | null> {
  // Later PATH entries can be disconnected shares. Probing them speculatively
  // would delay a valid local editor and occupy the shared filesystem queue.
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  return null;
}

function createExternalProcessEnv(
  baseEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv {
  const env = { ...baseEnv };
  for (const key of RUNTIME_CONTROL_ENV_KEYS) {
    delete env[key];
  }
  stripAppImageRuntimeEnv(env, { platform });
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) {
      delete env[key];
    }
  }
  return env;
}

function isAbsolutePath(value: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" ? win32.isAbsolute(value) : posix.isAbsolute(value);
}

function expandHomePath(value: string, homeDirectory: string): string {
  if (value === "~") return homeDirectory;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(homeDirectory, value.slice(2));
  }
  return value;
}

async function resolveExecutable(
  commands: readonly string[],
  input: {
    env: NodeJS.ProcessEnv;
    pathExists: (path: string) => Promise<boolean>;
    platform: NodeJS.Platform;
  },
): Promise<string | null> {
  for (const command of commands) {
    if (isAbsolutePath(command, input.platform) && (await input.pathExists(command))) {
      return command;
    }
    const candidates: string[] = [];

    const pathValue = input.env.PATH ?? input.env.Path ?? input.env.path ?? "";
    const pathDelimiter = input.platform === "win32" ? ";" : ":";
    for (const directory of pathValue.split(pathDelimiter)) {
      if (!directory) continue;
      const candidate = `${directory}/${command}`;
      if (input.platform !== "win32") {
        candidates.push(candidate);
        continue;
      }

      const hasExtension = Boolean(win32.extname(command));
      const extensions = hasExtension ? [""] : [".exe", ".cmd", ".bat", ".com", ""];
      for (const extension of extensions) {
        const windowsCandidate = `${candidate}${extension}`;
        candidates.push(windowsCandidate);
      }
    }
    const executable = await firstExistingPath(candidates, input.pathExists);
    if (executable) return executable;
  }
  return null;
}

function isWindowsCommandScript(executable: string, platform: NodeJS.Platform): boolean {
  if (platform !== "win32") return false;
  const extension = win32.extname(executable).toLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

function escapeWindowsCmdValue(value: string): string {
  const isQuoted = value.startsWith('"') && value.endsWith('"');
  const unquoted = isQuoted ? value.slice(1, -1) : value;
  if (!isQuoted && !/[\s"&|^<>()!]/u.test(unquoted)) return unquoted;

  const quoted = unquoted
    .replace(/(\\*)"/g, (_match, slashes: string) => `${slashes}${slashes}\\"`)
    .replace(/\\+$/u, (slashes) => `${slashes}${slashes}`);
  return `"${quoted}"`;
}

async function readDirectory(targetPath: string): Promise<EditorTargetDirectoryEntry[]> {
  const entries = await readdir(targetPath, { withFileTypes: true });
  return entries.map((entry) => {
    if (entry.isFile()) return { name: entry.name, kind: "file" };
    if (entry.isDirectory()) return { name: entry.name, kind: "directory" };
    return { name: entry.name, kind: "other" };
  });
}

function spawnProcess(command: string, args: string[], options: SpawnOptions): SpawnedProcess {
  return nodeSpawn(command, args, options) as ChildProcess as SpawnedProcess;
}

function iconPath(fileName: string): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "editor-target-icons", fileName);
  }
  return path.resolve(__dirname, "../../../assets/editor-targets", fileName);
}

async function loadBundledIcon(fileName: string): Promise<EditorTargetIcon> {
  const bytes = await readFile(iconPath(fileName));
  return { kind: "image", dataUrl: `data:image/png;base64,${bytes.toString("base64")}` };
}

export function createEditorTargetRuntime(
  options: EditorTargetRuntimeOptions = {},
): EditorTargetRuntime {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const runFileOperation = createFileOperationQueue();
  const probePath = options.pathExists ?? pathExists;
  const pathAvailable = (targetPath: string) => runFileOperation(() => probePath(targetPath));
  const listDirectory = options.readDirectory ?? readDirectory;
  const spawn = options.spawn ?? spawnProcess;
  const openPath = options.openPath ?? ((targetPath) => shell.openPath(targetPath));
  const revealPath = options.revealPath ?? ((targetPath) => shell.showItemInFolder(targetPath));
  const loadIcon = options.loadIcon ?? loadBundledIcon;
  const homeDirectory = options.homeDirectory ?? os.homedir();
  const icons = new Map<string, Promise<EditorTargetIcon>>();

  async function resolveMacApplicationBundle(applicationName: string): Promise<string | null> {
    if (platform !== "darwin") return null;
    return firstExistingPath(
      [
        `/Applications/${applicationName}.app`,
        `${homeDirectory}/Applications/${applicationName}.app`,
        `/System/Applications/${applicationName}.app`,
      ],
      pathAvailable,
    );
  }

  return {
    platform,
    env,
    pathExists: pathAvailable,
    isAbsolutePath: (targetPath) => isAbsolutePath(targetPath, platform),
    listDirectory: (targetPath) => runFileOperation(() => listDirectory(targetPath)),
    expandHomePath: (targetPath) => expandHomePath(targetPath, homeDirectory),
    resolveCommand: (commands) =>
      resolveExecutable(commands, { env, pathExists: pathAvailable, platform }),
    async spawnDetached({ command, args }) {
      const commandScript = isWindowsCommandScript(command, platform);
      const launchCommand = commandScript ? escapeWindowsCmdValue(command) : command;
      const launchArgs = commandScript ? args.map(escapeWindowsCmdValue) : [...args];
      await new Promise<void>((resolve, reject) => {
        let child: SpawnedProcess;
        try {
          child = spawn(launchCommand, launchArgs, {
            detached: true,
            env: createExternalProcessEnv(env, platform),
            shell: commandScript,
            stdio: "ignore",
          });
        } catch (error) {
          reject(error);
          return;
        }
        child.once("error", reject);
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      });
    },
    async openPath(targetPath) {
      const errorMessage = await openPath(targetPath);
      if (errorMessage) throw new Error(errorMessage);
    },
    revealPath,
    loadIcon(fileName) {
      const existing = icons.get(fileName);
      if (existing) return existing;
      // Bundled icons never change during a packaged app session. Retry failed reads.
      const icon = runFileOperation(() => loadIcon(fileName)).catch((error: unknown) => {
        icons.delete(fileName);
        throw error;
      });
      icons.set(fileName, icon);
      return icon;
    },
    async hasMacApplication(applicationName) {
      return (await resolveMacApplicationBundle(applicationName)) !== null;
    },
    getMacApplicationBundle: resolveMacApplicationBundle,
    async openMacApplication({ applicationName, applicationPath, paths }) {
      await this.spawnDetached({
        command: "/usr/bin/open",
        args: ["-a", applicationPath ?? applicationName, ...paths],
      });
    },
  };
}

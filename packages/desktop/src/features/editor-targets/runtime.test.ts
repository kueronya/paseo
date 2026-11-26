import type { SpawnOptions } from "node:child_process";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { createEditorTargetRuntime } from "./runtime.js";

interface SpawnRecord {
  command: string;
  args: string[];
  options: SpawnOptions;
  unrefed: boolean;
}

interface PendingFileProbes {
  paths: string[];
  completions: Array<(exists: boolean) => void>;
  probe(path: string): Promise<boolean>;
  release(exists: boolean): void;
}

function createPendingFileProbes(): PendingFileProbes {
  const paths: string[] = [];
  const completions: Array<(exists: boolean) => void> = [];
  let releasedValue: boolean | undefined;
  return {
    paths,
    completions,
    probe(targetPath) {
      paths.push(targetPath);
      if (releasedValue !== undefined) return Promise.resolve(releasedValue);
      return new Promise((resolve) => completions.push(resolve));
    },
    release(exists) {
      releasedValue = exists;
      for (const complete of completions.splice(0)) complete(exists);
    },
  };
}

function finishEventLoopTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("editor target runtime", () => {
  it.skipIf(process.platform !== "win32")(
    "rejects a dangling Windows junction as an existing target",
    async () => {
      const directory = await mkdtemp(path.join(os.tmpdir(), "paseo-editor-junction-"));
      const junction = path.join(directory, "missing-editor");
      try {
        await symlink(path.join(directory, "missing-target"), junction, "junction");
        const runtime = createEditorTargetRuntime();
        expect(await runtime.pathExists(junction)).toBe(false);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("resolves command aliases and safely launches Windows command scripts", async () => {
    const records: SpawnRecord[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "win32",
      env: {
        PATH: "C:/Program Files/Editors & Tools/bin",
        ELECTRON_RUN_AS_NODE: "1",
      },
      pathExists: async (targetPath) =>
        targetPath === "C:/Program Files/Editors & Tools/bin/code.cmd",
      spawn: (command, args, options) => {
        const record = { command, args, options, unrefed: false };
        records.push(record);
        const child = {
          once(event: "error" | "spawn", handler: (error?: Error) => void) {
            if (event === "spawn") queueMicrotask(() => handler());
            return child;
          },
          unref() {
            record.unrefed = true;
          },
        };
        return child;
      },
    });

    const command = await runtime.resolveCommand(["missing", "code"]);
    if (!command) throw new Error("Expected the editor command to resolve");
    await runtime.spawnDetached({
      command,
      args: ["C:/repo & workspace", "C:/repo/src/file & calculator.ts"],
    });

    expect(records).toEqual([
      {
        command: '"C:/Program Files/Editors & Tools/bin/code.cmd"',
        args: ['"C:/repo & workspace"', '"C:/repo/src/file & calculator.ts"'],
        options: {
          detached: true,
          env: { PATH: "C:/Program Files/Editors & Tools/bin" },
          shell: true,
          stdio: "ignore",
        },
        unrefed: true,
      },
    ]);
  });

  it("launches an explicitly selected macOS application bundle", async () => {
    const records: SpawnRecord[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "darwin",
      env: {},
      homeDirectory: "/Users/me",
      // A version manager leaves Xcode.app as a symlink beside the real
      // bundles, so `open -a Xcode` finds no uniquely named application.
      pathExists: async (targetPath) => targetPath === "/Applications/Xcode.app",
      spawn: (command, args, options) => {
        const record = { command, args, options, unrefed: false };
        records.push(record);
        const child = {
          once(event: "error" | "spawn", handler: (error?: Error) => void) {
            if (event === "spawn") queueMicrotask(() => handler());
            return child;
          },
          unref() {
            record.unrefed = true;
          },
        };
        return child;
      },
    });

    expect(await runtime.hasMacApplication("Xcode")).toBe(true);
    const applicationPath = await runtime.getMacApplicationBundle("Xcode");
    if (!applicationPath) throw new Error("Expected Xcode to resolve");
    await runtime.openMacApplication({
      applicationName: "Xcode",
      applicationPath,
      paths: ["/repo/App.xcworkspace"],
    });

    expect(records.map((record) => ({ command: record.command, args: record.args }))).toEqual([
      {
        command: "/usr/bin/open",
        args: ["-a", "/Applications/Xcode.app", "/repo/App.xcworkspace"],
      },
    ]);
  });

  it("uses LaunchServices application-name resolution by default", async () => {
    const records: SpawnRecord[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "darwin",
      env: {},
      pathExists: async (targetPath) => targetPath === "/Applications/Cursor.app",
      spawn: (command, args, options) => {
        const record = { command, args, options, unrefed: false };
        records.push(record);
        const child = {
          once(event: "error" | "spawn", handler: (error?: Error) => void) {
            if (event === "spawn") queueMicrotask(() => handler());
            return child;
          },
          unref() {
            record.unrefed = true;
          },
        };
        return child;
      },
    });

    await runtime.openMacApplication({ applicationName: "Cursor", paths: ["/repo"] });

    expect(records[0]?.args).toEqual(["-a", "Cursor", "/repo"]);
  });

  it("surfaces directory read errors", async () => {
    const readError = new Error("Permission denied");
    const runtime = createEditorTargetRuntime({
      platform: "darwin",
      env: {},
      readDirectory: async () => {
        throw readError;
      },
    });

    await expect(runtime.listDirectory("/repo")).rejects.toBe(readError);
  });

  it("preserves Windows alias, PATH directory and extension priority on the filesystem", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "paseo-editors-"));
    const first = path.join(directory, "first");
    const second = path.join(directory, "second");
    try {
      await Promise.all([mkdir(first), mkdir(second)]);
      await Promise.all([
        writeFile(path.join(first, "code.cmd"), ""),
        writeFile(path.join(first, "code.bat"), ""),
        writeFile(path.join(second, "code.exe"), ""),
        writeFile(path.join(second, "cursor.exe"), ""),
      ]);
      const runtime = createEditorTargetRuntime({
        platform: "win32",
        env: { Path: `${first};${second}` },
      });

      expect(await runtime.resolveCommand(["code", "cursor"])).toBe(`${first}/code.cmd`);
      expect(await runtime.resolveCommand(["cursor", "code"])).toBe(`${second}/cursor.exe`);
      expect(await runtime.resolveCommand(["code.bat"])).toBe(`${first}/code.bat`);
      await writeFile(path.join(first, "code.exe"), "");
      expect(await runtime.resolveCommand(["code"])).toBe(`${first}/code.exe`);
      await rm(path.join(first, "code.exe"));
      await rm(path.join(first, "code.cmd"));
      expect(await runtime.resolveCommand(["code"])).toBe(`${first}/code.bat`);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns the first installed editor without admitting later network PATH probes", async () => {
    const network = createPendingFileProbes();
    const probes: string[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "win32",
      env: { PATH: "C:/local;//offline/share" },
      pathExists: (targetPath) => {
        probes.push(targetPath);
        if (targetPath.startsWith("//offline/share")) return network.probe(targetPath);
        return Promise.resolve(targetPath === "C:/local/code.cmd");
      },
    });
    let result: string | null | undefined;
    const command = runtime.resolveCommand(["code"]).then((value) => {
      result = value;
      return value;
    });
    try {
      await finishEventLoopTurn();
      expect(result).toBe("C:/local/code.cmd");
      expect(probes).toEqual(["C:/local/code.exe", "C:/local/code.cmd"]);
      expect(network.paths).toEqual([]);
    } finally {
      network.release(false);
      await command;
    }
  });

  it("keeps the shared queue available after concurrent early editor matches", async () => {
    const network = createPendingFileProbes();
    const runtime = createEditorTargetRuntime({
      platform: "win32",
      env: { PATH: "C:/local;//offline/share" },
      pathExists: (targetPath) => {
        if (targetPath.startsWith("//offline/share")) return network.probe(targetPath);
        return Promise.resolve(targetPath === "C:/local/code.exe" || targetPath === "C:/workspace");
      },
    });
    const commands = Promise.all(Array.from({ length: 4 }, () => runtime.resolveCommand(["code"])));
    await finishEventLoopTurn();
    let workspaceAvailable: boolean | undefined;
    const workspace = runtime.pathExists("C:/workspace").then((exists) => {
      workspaceAvailable = exists;
      return exists;
    });
    try {
      await finishEventLoopTurn();
      expect(workspaceAvailable).toBe(true);
      expect(network.paths).toEqual([]);
      expect(await commands).toEqual(Array.from({ length: 4 }, () => "C:/local/code.exe"));
    } finally {
      network.release(false);
      await Promise.all([commands, workspace]);
    }
  });

  it("returns a system application without probing a lower-priority network home", async () => {
    const network = createPendingFileProbes();
    const probes: string[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "darwin",
      env: {},
      homeDirectory: "//offline/home",
      pathExists: (targetPath) => {
        probes.push(targetPath);
        if (targetPath.startsWith("//offline/home")) return network.probe(targetPath);
        return Promise.resolve(targetPath === "/Applications/Xcode.app");
      },
    });
    let result: string | null | undefined;
    const bundle = runtime.getMacApplicationBundle("Xcode").then((value) => {
      result = value;
      return value;
    });
    try {
      await finishEventLoopTurn();
      expect(result).toBe("/Applications/Xcode.app");
      expect(probes).toEqual(["/Applications/Xcode.app"]);
      expect(network.paths).toEqual([]);
    } finally {
      network.release(false);
      await bundle;
    }
  });

  it("bounds independent filesystem operations and admits queued requests after release", async () => {
    const pending = createPendingFileProbes();
    const runtime = createEditorTargetRuntime({ pathExists: pending.probe });
    const paths = Array.from({ length: 12 }, (_, index) => `C:/file-${index}`);
    const operations = paths.map(runtime.pathExists);
    try {
      await finishEventLoopTurn();
      expect(pending.paths).toEqual(paths.slice(0, 8));
      for (const complete of pending.completions.splice(0)) complete(true);
      await finishEventLoopTurn();
      expect(pending.paths).toEqual(paths);
      for (const complete of pending.completions.splice(0)) complete(false);
      expect(await Promise.all(operations)).toEqual(paths.map((_, index) => index < 8));
    } finally {
      pending.release(false);
      await Promise.all(operations);
    }
  });

  it("resolves an explicit installed executable without scanning PATH", async () => {
    const probes: string[] = [];
    const runtime = createEditorTargetRuntime({
      platform: "win32",
      env: { PATH: "C:/first;C:/second" },
      pathExists: async (targetPath) => {
        probes.push(targetPath);
        return targetPath === "C:/Editors/code.cmd";
      },
    });
    expect(await runtime.resolveCommand(["C:/Editors/code.cmd", "code"])).toBe(
      "C:/Editors/code.cmd",
    );
    expect(probes).toEqual(["C:/Editors/code.cmd"]);
  });

  it("shares immutable icon loads and retries a failed read", async () => {
    let reads = 0;
    const readError = new Error("Icon temporarily unavailable");
    const runtime = createEditorTargetRuntime({
      loadIcon: async () => {
        reads += 1;
        if (reads === 1) throw readError;
        return { kind: "image", dataUrl: "data:image/png;base64,icon" };
      },
    });
    await expect(runtime.loadIcon("code.png")).rejects.toBe(readError);
    const icons = await Promise.all([runtime.loadIcon("code.png"), runtime.loadIcon("code.png")]);
    expect(icons).toEqual([
      { kind: "image", dataUrl: "data:image/png;base64,icon" },
      { kind: "image", dataUrl: "data:image/png;base64,icon" },
    ]);
    await runtime.loadIcon("code.png");
    expect(reads).toBe(2);
  });

  it("strips AppImage runtime variables from detached Linux editor launches", async () => {
    const records: SpawnRecord[] = [];
    const appDir = "/tmp/.mount_Paseo-editor";
    const callerEnv: NodeJS.ProcessEnv = {
      APPIMAGE: "/home/user/app/Paseo-x86_64.AppImage",
      APPDIR: appDir,
      ARGV0: "/home/user/app/Paseo-x86_64.AppImage",
      OWD: "/home/user",
      APPIMAGE_LIBRARY_PATH: `${appDir}/usr/lib`,
      PATH: `${appDir}:${appDir}/usr/sbin:/usr/local/bin:/usr/bin`,
      LD_LIBRARY_PATH: `${appDir}/usr/lib:/opt/lib`,
      XDG_DATA_DIRS: `${appDir}/usr/share:/usr/share`,
      GSETTINGS_SCHEMA_DIR: `${appDir}/usr/share/glib-2.0/schemas`,
      HOME: "/home/user",
    };
    const runtime = createEditorTargetRuntime({
      platform: "linux",
      env: callerEnv,
      pathExists: (targetPath) => targetPath === "/usr/local/bin/code",
      spawn: (command, args, options) => {
        const record = { command, args, options, unrefed: false };
        records.push(record);
        const child = {
          once(event: "error" | "spawn", handler: (error?: Error) => void) {
            if (event === "spawn") queueMicrotask(() => handler());
            return child;
          },
          unref() {
            record.unrefed = true;
          },
        };
        return child;
      },
    });

    await runtime.spawnDetached({
      command: "/usr/local/bin/code",
      args: ["/repo"],
    });

    const childEnv = records[0]?.options.env ?? {};
    expect("APPIMAGE" in childEnv).toBe(false);
    expect("APPDIR" in childEnv).toBe(false);
    expect("ARGV0" in childEnv).toBe(false);
    expect("OWD" in childEnv).toBe(false);
    expect("APPIMAGE_LIBRARY_PATH" in childEnv).toBe(false);
    expect(childEnv.PATH).toBe("/usr/local/bin:/usr/bin");
    expect(childEnv.LD_LIBRARY_PATH).toBe("/opt/lib");
    expect(childEnv.XDG_DATA_DIRS).toBe("/usr/share");
    expect("GSETTINGS_SCHEMA_DIR" in childEnv).toBe(false);
    expect(childEnv.HOME).toBe("/home/user");
    expect(callerEnv.APPIMAGE).toBe("/home/user/app/Paseo-x86_64.AppImage");
  });
});

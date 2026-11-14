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

  it("bounds concurrent filesystem probes without selecting the first one to finish", async () => {
    const pending: Array<() => void> = [];
    let active = 0;
    let peak = 0;
    const runtime = createEditorTargetRuntime({
      platform: "win32",
      env: { PATH: "C:/first;C:/second;C:/third" },
      pathExists: (targetPath) =>
        new Promise((resolve) => {
          active += 1;
          peak = Math.max(peak, active);
          pending.push(() => {
            active -= 1;
            resolve(targetPath === "C:/first/code.cmd" || targetPath === "C:/second/code.exe");
          });
        }),
    });
    const command = runtime.resolveCommand(["code"]);
    await Promise.resolve();
    expect(pending).toHaveLength(8);
    for (const finish of pending.toReversed()) finish();
    expect(await command).toBe("C:/first/code.cmd");
    expect(peak).toBe(8);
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
});

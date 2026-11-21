import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { createExternalUrlOpener, createWindowsExecutableOpener } from "./opener";

describe("desktop opener", () => {
  it("passes a canonical web URL to its external owner", async () => {
    const opened: string[] = [];
    const open = createExternalUrlOpener({
      open: async (url) => {
        opened.push(url);
      },
    });

    await open("https://example.com/docs#install");

    expect(opened).toEqual(["https://example.com/docs#install"]);
  });

  it("does not hand non-web or relative URLs to the external owner", async () => {
    const opened: string[] = [];
    const open = createExternalUrlOpener({
      open: async (url) => {
        opened.push(url);
      },
    });

    for (const input of [
      "file:///private/data",
      "javascript:alert(1)",
      "paseo://settings",
      "/docs",
      null,
    ]) {
      await expect(open(input)).rejects.toThrow("Only HTTP(S) URLs can open externally.");
    }

    expect(opened).toEqual([]);
  });
});

async function createExecutableFixture() {
  const root = await mkdtemp(join(tmpdir(), "paseo-executable-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const workspacePath = join(root, "workspace");
  await mkdir(workspacePath);
  const filePath = join(workspacePath, "Orbital Salvage.EXE");
  await writeFile(filePath, "");
  return { root, workspacePath, filePath };
}

describe("Windows executable opener", () => {
  it("hands the confirmed executable path to the system", async () => {
    const fixture = await createExecutableFixture();
    const open = vi.fn(async () => "");
    const run = createWindowsExecutableOpener({ platform: "win32", open });
    const executable = await realpath(fixture.filePath);

    await run(fixture, async (path) => {
      expect(path).toBe(executable);
      expect(open).not.toHaveBeenCalled();
      return true;
    });

    expect(open).toHaveBeenCalledExactlyOnceWith(executable);
  });

  it("leaves the executable unopened when canceled and surfaces a Windows launch error", async () => {
    const fixture = await createExecutableFixture();
    const open = vi.fn(async () => "Access denied.");
    const run = createWindowsExecutableOpener({ platform: "win32", open });

    await run(fixture, async () => false);
    expect(open).not.toHaveBeenCalled();
    await expect(run(fixture, async () => true)).rejects.toThrow("Access denied.");
  });

  it("rejects invalid and out-of-workspace paths before asking to run them", async () => {
    const { root, workspacePath, filePath } = await createExecutableFixture();
    const outside = join(root, "other");
    await mkdir(outside);
    const outsideExe = join(outside, "outside.exe");
    await writeFile(outsideExe, "");
    const linkedDirectory = join(workspacePath, "linked");
    await symlink(outside, linkedDirectory, "junction");
    const exeDirectory = join(workspacePath, "build.exe");
    await mkdir(exeDirectory);
    const open = vi.fn(async () => "");
    const confirm = vi.fn(async () => true);
    const run = createWindowsExecutableOpener({ platform: "win32", open });
    for (const candidate of [
      "relative.exe",
      filePath.replace(/\.EXE$/, ".cmd"),
      exeDirectory,
      outsideExe,
      join(linkedDirectory, "outside.exe"),
    ]) {
      await expect(run({ workspacePath, filePath: candidate }, confirm)).rejects.toThrow(
        "Choose a Windows executable in the local workspace.",
      );
    }
    const runOnLinux = createWindowsExecutableOpener({ platform: "linux", open });
    await expect(runOnLinux({ workspacePath, filePath }, confirm)).rejects.toThrow(
      "requires Paseo Desktop on Windows",
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});

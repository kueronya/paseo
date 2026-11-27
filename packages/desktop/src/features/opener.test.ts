import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  createExternalUrlOpener,
  createWindowsExecutableOpener,
  getWindowsRunExtensions,
} from "./opener";

const extensions = getWindowsRunExtensions(undefined);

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

async function createExecutableFixture(fileName = "Orbital Salvage.EXE") {
  const root = await mkdtemp(join(tmpdir(), "paseo-executable-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const workspacePath = join(root, "workspace");
  await mkdir(workspacePath);
  const filePath = join(workspacePath, fileName);
  await writeFile(filePath, "");
  return { root, workspacePath, filePath };
}

describe("Windows executable opener", () => {
  it.each([
    "Orbital Salvage.EXE",
    "Launch build.BAT",
    "Launch build.cmd",
    "Build installer.MSI",
    "Build installer.msixbundle",
  ])("hands the confirmed %s path to the system", async (fileName) => {
    const fixture = await createExecutableFixture(fileName);
    const open = vi.fn(async () => "");
    const run = createWindowsExecutableOpener({ platform: "win32", extensions, open });
    const executable = await realpath(fixture.filePath);

    await run(fixture, async (path) => {
      expect(path).toBe(executable);
      expect(open).not.toHaveBeenCalled();
      return true;
    });

    expect(open).toHaveBeenCalledExactlyOnceWith(executable);
  });

  it("uses the command extensions configured in Windows", async () => {
    const fixture = await createExecutableFixture("Launch build.Custom");
    const open = vi.fn(async () => "");
    const configured = getWindowsRunExtensions(
      " .CUSTOM ;.EXE; .custom; invalid; .bad/path; .JS; .JSE; .VBS; .VBE; .WSF; .WSH; .COM",
    );
    expect(configured).toEqual([...extensions, ".custom", ".com"]);
    const run = createWindowsExecutableOpener({ platform: "win32", extensions: configured, open });

    await run(fixture, async () => true);

    expect(open).toHaveBeenCalledExactlyOnceWith(await realpath(fixture.filePath));
  });

  it("leaves the executable unopened when canceled and surfaces a Windows launch error", async () => {
    const fixture = await createExecutableFixture();
    const open = vi.fn(async () => "Access denied.");
    const run = createWindowsExecutableOpener({ platform: "win32", extensions, open });

    await run(fixture, async () => false);
    expect(open).not.toHaveBeenCalled();
    await expect(run(fixture, async () => true)).rejects.toThrow("Access denied.");
  });

  it("asks once when multiple surfaces request the same file during confirmation", async () => {
    const fixture = await createExecutableFixture();
    const open = vi.fn(async () => "");
    const run = createWindowsExecutableOpener({ platform: "win32", extensions, open });
    const decision = Promise.withResolvers<boolean>();
    const confirm = vi.fn(() => decision.promise);
    const firstRun = run(fixture, confirm);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));

    const duplicateConfirm = vi.fn(async () => false);
    await run(fixture, duplicateConfirm);
    decision.resolve(true);
    await firstRun;

    expect(duplicateConfirm).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledExactlyOnceWith(await realpath(fixture.filePath));
  });

  it("rejects invalid and out-of-workspace paths before asking to run them", async () => {
    const { root, workspacePath, filePath } = await createExecutableFixture();
    const outside = join(root, "other");
    await mkdir(outside);
    const outsideScript = join(outside, "outside.cmd");
    await writeFile(outsideScript, "");
    const linkedDirectory = join(workspacePath, "linked");
    await symlink(outside, linkedDirectory, "junction");
    const scriptDirectory = join(workspacePath, "build.bat");
    await mkdir(scriptDirectory);
    const open = vi.fn(async () => "");
    const confirm = vi.fn(async () => true);
    const run = createWindowsExecutableOpener({ platform: "win32", extensions, open });
    for (const candidate of [
      "relative.exe",
      filePath.replace(/\.EXE$/, ".ps1"),
      scriptDirectory,
      outsideScript,
      join(linkedDirectory, "outside.cmd"),
    ]) {
      await expect(run({ workspacePath, filePath: candidate }, confirm)).rejects.toThrow(
        "Choose a supported file in the local workspace.",
      );
    }
    const runOnLinux = createWindowsExecutableOpener({ platform: "linux", extensions, open });
    await expect(runOnLinux({ workspacePath, filePath }, confirm)).rejects.toThrow(
      "requires Paseo Desktop on Windows",
    );
    expect(confirm).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });
});

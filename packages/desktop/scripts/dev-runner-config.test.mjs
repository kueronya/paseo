import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import {
  createElectronSpawnOptions,
  createMetroSpawnOptions,
  registerDevRunnerShutdownSignals,
  resolveChildKillTarget,
} from "./dev-runner-config.mjs";

describe("desktop dev process ownership", () => {
  test("makes the signal-handling runner the workspace terminal process", () => {
    const paseoConfig = JSON.parse(
      readFileSync(new URL("../../../paseo.json", import.meta.url), "utf8"),
    );
    const devScript = readFileSync(new URL("./dev.sh", import.meta.url), "utf8");

    expect(paseoConfig.scripts.desktop.command).toContain("exec ./packages/desktop/scripts/dev.sh");
    expect(devScript).toContain('npm --prefix "$DESKTOP_DIR" run build:main');
    expect(devScript).toContain('exec node "$SCRIPT_DIR/dev-runner.mjs"');
  });

  test("keeps Electron visible and in the runner process group", () => {
    const options = createElectronSpawnOptions({
      env: { PATH: "/usr/bin" },
      colorEnv: { FORCE_COLOR: "1" },
      expoDevUrl: "http://localhost:8082",
    });

    expect(options).toMatchObject({
      detached: false,
      windowsHide: false,
      env: {
        PATH: "/usr/bin",
        FORCE_COLOR: "1",
        EXPO_DEV_URL: "http://localhost:8082",
      },
    });
  });

  test("keeps Windows Metro helpers hidden without a detached console", () => {
    expect(createMetroSpawnOptions("win32")).toEqual({ windowsHide: true, detached: false });
  });

  test("retains a process group for stopping Metro helpers on POSIX", () => {
    expect(createMetroSpawnOptions("linux")).toEqual({ windowsHide: true, detached: true });
    expect(createMetroSpawnOptions("darwin")).toEqual({ windowsHide: true, detached: true });
  });

  test("targets the whole process group for detached child trees", () => {
    expect(resolveChildKillTarget(42, true)).toBe(-42);
    expect(resolveChildKillTarget(42, false)).toBe(42);
  });

  test("stops children when the owning terminal hangs up", () => {
    const listeners = new Map();
    const receivedSignals = [];

    registerDevRunnerShutdownSignals({
      signalSource: {
        on(signal, listener) {
          listeners.set(signal, listener);
        },
      },
      stop(signal) {
        receivedSignals.push(signal);
      },
    });

    expect(Array.from(listeners.keys())).toEqual(["SIGHUP", "SIGINT", "SIGTERM"]);
    listeners.get("SIGHUP")();
    expect(receivedSignals).toEqual(["SIGTERM"]);
  });
});

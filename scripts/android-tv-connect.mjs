import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createConnection, isIP } from "node:net";
import path from "node:path";
import { createPaseoClient } from "../packages/client/dist/index.js";

class AdbSetupError extends Error {}

function readPort(value, label) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AdbSetupError(`${label} must be a port between 1 and 65535.`);
  }
  return port;
}

function report(message) {
  process.stdout.write(`${message}\n`);
}

function reportError(error) {
  process.stderr.write(`${error.message}\n`);
}

function inspectAdbServer(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let response = "";
    socket.setEncoding("ascii");
    socket.setTimeout(2500);
    socket.once("connect", () => socket.write("000chost:version"));
    socket.once("error", (error) => {
      if (error.code === "ECONNREFUSED") resolve(null);
      else reject(error);
    });
    socket.once("timeout", () => {
      socket.destroy();
      reject(
        new AdbSetupError(
          `Cannot inspect the existing ADB server on port ${port}. Choose another PASEO_ADB_SERVER_PORT.`,
        ),
      );
    });
    socket.on("data", (chunk) => {
      response += chunk;
      if (response.length < 8) return;
      const size = Number.parseInt(response.slice(4, 8), 16);
      if (response.slice(0, 4) !== "OKAY" || !Number.isInteger(size)) {
        socket.destroy();
        reject(
          new AdbSetupError(
            `Port ${port} does not answer the ADB version query. Choose another PASEO_ADB_SERVER_PORT.`,
          ),
        );
        return;
      }
      if (response.length < 8 + size) return;
      socket.destroy();
      resolve(Number.parseInt(response.slice(8, 8 + size), 16));
    });
    socket.once("end", () => {
      if (response.length < 8)
        reject(new AdbSetupError(`The ADB server on port ${port} closed its version query.`));
    });
  });
}

function readTarget() {
  const target = process.argv[2];
  const address = /^(\d+\.\d+\.\d+\.\d+):(\d+)$/.exec(target ?? "");
  const isEmulator = /^emulator-\d+$/.test(target ?? "");
  if (process.argv.length !== 3 || (!isEmulator && (!address || isIP(address[1]) !== 4))) {
    throw new AdbSetupError("Usage: npm run tv:connect -- <Shield IPv4>:5555 | emulator-<port>");
  }
  if (address) readPort(address[2], "Shield ADB port");
  if (isEmulator) readPort(target.slice("emulator-".length), "Emulator port");
  return { target, isEmulator };
}

function readConfiguration() {
  const { target, isEmulator } = readTarget();
  const sdkRoot = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  const adbName = process.platform === "win32" ? "adb.exe" : "adb";
  const sdkAdb = sdkRoot ? path.join(sdkRoot, "platform-tools", adbName) : null;
  const adbExecutable = process.env.PASEO_ADB ?? sdkAdb;
  if (!adbExecutable || !existsSync(adbExecutable)) {
    throw new AdbSetupError(
      "Set ANDROID_HOME to the current Android SDK, or PASEO_ADB to its platform-tools ADB executable. The old C:\\Android tools are unsupported.",
    );
  }
  const serverPort = readPort(process.env.PASEO_ADB_SERVER_PORT ?? "5037", "PASEO_ADB_SERVER_PORT");
  const daemonUrl = new URL(process.env.PASEO_TV_DAEMON_URL ?? "ws://127.0.0.1:6767/ws");
  const isLocalDaemon = ["localhost", "127.0.0.1", "[::1]"].includes(daemonUrl.hostname);
  const isWebSocket = daemonUrl.protocol === "ws:" || daemonUrl.protocol === "wss:";
  if (!isLocalDaemon || !isWebSocket || daemonUrl.username || daemonUrl.password) {
    throw new AdbSetupError(
      "PASEO_TV_DAEMON_URL must be a local-PC ws:// or wss:// URL. Supply its password through PASEO_TV_DAEMON_PASSWORD.",
    );
  }
  const defaultDaemonPort = daemonUrl.protocol === "wss:" ? "443" : "80";
  const daemonPort = readPort(daemonUrl.port || defaultDaemonPort, "Daemon port");
  return { target, isEmulator, adbExecutable, serverPort, daemonUrl, daemonPort };
}

async function main() {
  const { target, isEmulator, adbExecutable, serverPort, daemonUrl, daemonPort } =
    readConfiguration();
  const adbChildren = new Set();
  let stopped = false;
  let adbProtocol = null;

  function spawnAdb(args) {
    return new Promise((resolve, reject) => {
      const child = spawn(adbExecutable, ["-P", String(serverPort), ...args], {
        shell: false,
        windowsHide: true,
        timeout: 15_000,
        env: { ...process.env, ADB_SERVER_PORT: String(serverPort) },
        stdio: ["ignore", "pipe", "pipe"],
      });
      adbChildren.add(child);
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.once("error", reject);
      child.once("close", (code, signal) => {
        adbChildren.delete(child);
        const output = `${stderr}\n${stdout}`.trim();
        if (/unauthorized|failed to authenticate/i.test(output)) {
          reject(
            new AdbSetupError(
              "Shield ADB is unauthorized. Accept this PC's debugging authorization dialog on the TV, then run tv:connect again.",
            ),
          );
        } else if (code !== 0) {
          reject(new Error(`ADB ${args.join(" ")} failed (${signal ?? code}): ${output}`));
        } else resolve(stdout.trim());
      });
    });
  }

  async function adb(args) {
    const existingProtocol = await inspectAdbServer(serverPort);
    if (existingProtocol !== null && existingProtocol !== adbProtocol) {
      throw new AdbSetupError(
        `ADB server port ${serverPort} uses protocol ${existingProtocol}; ${adbExecutable} uses ${adbProtocol}. Keep the existing server running and set PASEO_ADB_SERVER_PORT to an unused port, such as 5038.`,
      );
    }
    if (stopped) return "";
    return spawnAdb(args);
  }

  async function ensureDevice() {
    let state;
    try {
      state = await adb(["-s", target, "get-state"]);
    } catch (error) {
      if (error instanceof AdbSetupError) throw error;
      if (isEmulator) throw new AdbSetupError(`Start Android TV emulator ${target} first.`);
      await adb(["connect", target]);
      state = await adb(["-s", target, "get-state"]);
    }
    if (!stopped && state !== "device") {
      throw new Error(
        `TV device ${target} is ${state || "unavailable"}. Check the emulator or Shield connection.`,
      );
    }
  }

  const version = await spawnAdb(["version"]);
  const versionMatch = /Android Debug Bridge version 1\.0\.(\d+)/.exec(version);
  if (!versionMatch || Number(versionMatch[1]) < 41) {
    throw new AdbSetupError(
      `Unsupported ADB at ${adbExecutable}. Require Android Debug Bridge 1.0.41 or newer; do not use the ancient C:\\Android tools. Install current Android SDK Platform Tools.`,
    );
  }
  adbProtocol = Number(versionMatch[1]);
  if (!isEmulator) await adb(["connect", target]);
  await ensureDevice();
  report(`TV device ${target} connected using ${adbExecutable} (ADB server port ${serverPort}).`);

  const client = createPaseoClient({
    url: daemonUrl.href,
    password: process.env.PASEO_TV_DAEMON_PASSWORD,
    connectTimeoutMs: 10_000,
    reconnect: { enabled: true, baseDelayMs: 1000, maxDelayMs: 10_000 },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  const workspaces = new Map();
  const createdPorts = new Set();
  const reportedConflicts = new Set();
  let subscription = null;
  let scanInFlight = null;
  let reverseInFlight = null;
  let reversePending = false;
  let reverseTimer = null;
  let pollTimer = null;

  async function stop(exitCode = 0) {
    if (stopped) return;
    stopped = true;
    clearInterval(pollTimer);
    clearTimeout(reverseTimer);
    for (const child of adbChildren) child.kill();
    await Promise.race([
      client.close().catch(reportError),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
    report(
      `Stopped. Leaving ${createdPorts.size} created reverse mappings in place; no existing mappings were removed.`,
    );
    process.exit(exitCode);
  }

  function desiredPorts() {
    const ports = new Set([daemonPort]);
    for (const workspace of workspaces.values()) {
      for (const service of workspace.scripts) {
        const isRunningService = service.type === "service" && service.lifecycle === "running";
        const hasPort = Number.isInteger(service.port) && service.port > 0 && service.port <= 65535;
        if (isRunningService && hasPort) ports.add(service.port);
      }
    }
    return [...ports].sort((left, right) => left - right);
  }

  async function forwardPorts() {
    await ensureDevice();
    const listing = await adb(["-s", target, "reverse", "--list"]);
    const existing = new Map();
    for (const line of listing.split(/\r?\n/)) {
      const endpoints = line.trim().split(/\s+/).slice(-2);
      if (endpoints.length === 2) existing.set(endpoints[0], endpoints[1]);
    }
    for (const port of desiredPorts()) {
      if (stopped) return;
      const endpoint = `tcp:${port}`;
      const destination = existing.get(endpoint);
      if (destination === endpoint) continue;
      if (destination) {
        if (!reportedConflicts.has(port))
          report(
            `Keeping existing reverse ${endpoint} -> ${destination}; localhost:${port} cannot use this helper's route until that conflict is resolved.`,
          );
        reportedConflicts.add(port);
        continue;
      }
      await adb(["-s", target, "reverse", "--no-rebind", endpoint, endpoint]);
      createdPorts.add(port);
      reportedConflicts.delete(port);
      report(`TV http://localhost:${port} -> PC localhost:${port}`);
    }
  }

  function queueForwards() {
    if (stopped) return;
    reversePending = true;
    if (reverseInFlight || reverseTimer) return;
    reverseTimer = setTimeout(() => {
      reverseTimer = null;
      reversePending = false;
      reverseInFlight = forwardPorts()
        .catch((error) => {
          if (stopped) return;
          reportError(error);
          if (error instanceof AdbSetupError) void stop(1);
          else
            report(
              "ADB forwarding will retry in 10 seconds. Check the Shield's Network debugging and network connection.",
            );
        })
        .finally(() => {
          reverseInFlight = null;
          if (reversePending) queueForwards();
        });
    }, 200);
  }

  function updateSnapshot(snapshot) {
    workspaces.clear();
    for (const workspace of snapshot.entries) workspaces.set(workspace.id, workspace);
    queueForwards();
  }

  function scanWorkspaces() {
    if (scanInFlight || stopped) return;
    scanInFlight = (async () => {
      await client.connect();
      const options = { page: { limit: 200 } };
      if (!subscription) options.subscribe = {};
      let snapshot = await client.workspaces.list(options);
      updateSnapshot(snapshot);
      if (!subscription) {
        subscription = snapshot.subscription;
        subscription.subscribe({
          snapshot: updateSnapshot,
          update(message) {
            if (message.type !== "workspace_update") return;
            const update = message.payload;
            if (update.kind === "upsert") workspaces.set(update.workspace.id, update.workspace);
            else workspaces.delete(update.id);
            queueForwards();
          },
          error: reportError,
        });
      }
      while (snapshot.pageInfo.hasMore && snapshot.pageInfo.nextCursor) {
        if (stopped) return;
        snapshot = await client.workspaces.list({
          page: { limit: 200, cursor: snapshot.pageInfo.nextCursor },
        });
        for (const workspace of snapshot.entries) workspaces.set(workspace.id, workspace);
      }
      queueForwards();
    })()
      .catch((error) => {
        if (stopped) return;
        reportError(error);
        report(
          "Paseo service discovery will retry in 10 seconds. Check PASEO_TV_DAEMON_URL and PASEO_TV_DAEMON_PASSWORD; keep the daemon running.",
        );
      })
      .finally(() => {
        scanInFlight = null;
      });
  }

  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
  queueForwards();
  scanWorkspaces();
  pollTimer = setInterval(() => {
    queueForwards();
    scanWorkspaces();
  }, 10_000);
  report(
    `Watching ${daemonUrl.origin} workspace services. Keep this command running while using the TV client; Ctrl+C stops the watcher.`,
  );
}

main().catch((error) => {
  reportError(error);
  process.exitCode = 1;
});

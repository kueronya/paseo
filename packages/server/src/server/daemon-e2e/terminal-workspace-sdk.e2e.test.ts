import { resolveDaemonVersion } from "../daemon-version.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { WebSocket } from "ws";
import { createPaseoClient, type PaseoClient } from "@getpaseo/client";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";

let daemon: TestPaseoDaemon;
let client: DaemonClient;
let cwd: string;
let sdk: PaseoClient;

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "terminal-workspace-sdk-"));
  daemon = await createTestPaseoDaemon({
    serviceProxy: { publicBaseUrl: "http://127-0-0-1.sslip.io:6768" },
  });
  client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  await client.connect();
  sdk = createPaseoClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  await sdk.connect();
});

afterEach(async () => {
  await client.close();
  await sdk.close();
  await daemon.close();
  await rm(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

test("SDK and workspace handles preserve ownership and actual process directories", async () => {
  const first = await createWorkspace("main");
  const second = await createWorkspace("feature-work");
  const nested = path.join(cwd, "nested");
  await mkdir(nested);
  const a = await sdk.terminals.create({ workspaceId: first, name: "Main" });
  const b = await sdk.workspaces.ref(second).terminals.create({ name: "Feature", cwd: nested });
  const c = await sdk.terminals.create({
    workspaceId: second,
    cwd: daemon.staticDir,
    name: "Outside",
  });
  expect(a.current()).toEqual({ id: a.id, workspaceId: first, cwd, name: "Main" });
  expect(b.current()).toEqual({ id: b.id, workspaceId: second, cwd: nested, name: "Feature" });
  expect(c.current()).toEqual({
    id: c.id,
    workspaceId: second,
    cwd: daemon.staticDir,
    name: "Outside",
  });
  const result = await sdk.workspaces.ref(second).terminals.list({ requestId: "feature-list" });
  expect(result.requestId).toBe("feature-list");
  expect(result.entries).toEqual(expect.arrayContaining([b.current(), c.current()]));
  expect(result.entries).toHaveLength(2);
  expect((await sdk.terminals.list()).entries).toHaveLength(3);
  expect((await sdk.terminals.list({ cwd })).entries).toEqual([a.current(), b.current()]);
  const ref = sdk.terminals.ref(b.id);
  expect(ref.current()).toBeNull();
  expect(await ref.refresh()).toEqual(b.current());
  await ref.kill();
  expect(await ref.refresh()).toBeNull();
  expect((await sdk.terminals.list({ workspaceId: second })).entries).toEqual([c.current()]);
  expect((await sdk.terminals.list({ workspaceId: first })).entries).toEqual([a.current()]);
});

test("automatically starts configured services and delivers links after their independent conditions", async () => {
  await writeFile(
    path.join(cwd, "service.cjs"),
    "require('node:http').createServer((_req, res) => res.end('ready')).listen(Number(process.env.PASEO_PORT), '127.0.0.1');",
  );
  await writeFile(
    path.join(cwd, "paseo.json"),
    JSON.stringify({
      scripts: {
        web: {
          type: "service",
          command: "node service.cjs",
          startOn: "workspace-ready",
          links: [
            { label: "Website", path: "/", openOn: "workspace-ready" },
            { label: "Admin", path: "/admin", openOn: "first-agent-completed" },
          ],
        },
      },
    }),
  );
  const workspaceId = await createWorkspace("Automatic services");
  expect(client.getLastServerInfoMessage()?.features?.workspaceServiceAutomation).toBe(true);
  await expect
    .poll(
      async () =>
        (await client.listWorkspaceScripts(workspaceId)).scripts?.map((script) => ({
          lifecycle: script.lifecycle,
          health: script.health,
        })),
      { timeout: 20_000 },
    )
    .toEqual([{ lifecycle: "running", health: "healthy" }]);
  const pending = await client.getPendingServiceLinks();
  expect(pending.error).toBeNull();
  expect(pending.links.map((link) => link.path)).toEqual(["/"]);
  const agent = await client.createAgent({ provider: "claude", cwd, workspaceId });
  await client.sendMessage(agent.id, "Complete the initial workspace task");
  await expect
    .poll(async () => (await client.getPendingServiceLinks()).links.map((link) => link.path))
    .toEqual(["/", "/admin"]);
  const claim = { workspaceId, key: pending.links[0].key, token: "desktop-client" };
  expect(await client.updateServiceLink({ ...claim, action: "claim" })).toMatchObject({
    accepted: true,
    error: null,
  });
  expect(await client.updateServiceLink({ ...claim, action: "complete" })).toMatchObject({
    accepted: true,
    error: null,
  });
  expect((await client.getPendingServiceLinks()).links.map((link) => link.path)).toEqual([
    "/admin",
  ]);
  const running = await client.listWorkspaceScripts(workspaceId);
  const terminals = await sdk.terminals.list({ workspaceId });
  expect(terminals.entries.map((terminal) => terminal.id)).toEqual([
    running.scripts?.[0].terminalId,
  ]);
}, 30_000);

test("public service HTTP and WebSocket origins survive branch naming without restarting the process", async () => {
  execFileSync("git", ["init", "-b", "electric-jaguar"], { cwd, stdio: "pipe" });
  await writeFile(
    path.join(cwd, "origin-service.cjs"),
    `const http = require('node:http');
const { createHash } = require('node:crypto');
const startupUrl = process.env.PASEO_URL;
const server = http.createServer((_req, res) => {
  res.setHeader('x-service-process', String(process.pid));
  res.end(startupUrl);
});
server.on('upgrade', (req, socket) => {
  socket.on('error', () => socket.destroy());
  if (req.headers.origin !== startupUrl) {
    socket.end('HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n');
    return;
  }
  const accept = createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
});
server.listen(Number(process.env.PASEO_PORT), '127.0.0.1');
`,
  );
  await writeFile(
    path.join(cwd, "paseo.json"),
    JSON.stringify({
      scripts: {
        web: {
          type: "service",
          command: "node origin-service.cjs",
          startOn: "workspace-ready",
        },
      },
    }),
  );
  execFileSync("git", ["add", "."], { cwd, stdio: "pipe" });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@test.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "initial",
    ],
    { cwd, stdio: "pipe" },
  );

  const proxyTarget = await daemon.daemon.serviceProxy.startStandalone({
    listenTarget: { type: "tcp", host: "127.0.0.1", port: 0 },
  });
  if (proxyTarget.type !== "tcp") throw new Error("Service proxy did not expose a TCP listener");
  const workspaceId = await createWorkspace("Public service origin");
  const workspaces = client.observeWorkspaces();
  await workspaces.ready;
  try {
    await expect
      .poll(
        async () =>
          (await client.listWorkspaceScripts(workspaceId)).scripts?.map((script) => ({
            lifecycle: script.lifecycle,
            health: script.health,
          })),
        { timeout: 20_000 },
      )
      .toEqual([{ lifecycle: "running", health: "healthy" }]);
    const running = (await client.listWorkspaceScripts(workspaceId)).scripts?.[0];
    const publicUrl = running?.publicProxyUrl;
    if (!running || !publicUrl) throw new Error("Running service has no public URL");
    const publicAddress = new URL(publicUrl);
    expect(publicAddress.hostname.endsWith(".127-0-0-1.sslip.io")).toBe(true);
    expect(publicAddress.port).toBe("6768");
    expect(publicAddress.protocol).toBe("http:");
    const publicTarget = { publicUrl, proxyPort: proxyTarget.port };
    const initial = await requestPublicService(publicTarget);
    expect(initial).toMatchObject({ status: 200, body: publicUrl });
    expect(initial.processId).toMatch(/^\d+$/);
    await openPublicServiceWebSocket(publicTarget);
    await expect(
      openPublicServiceWebSocket({ ...publicTarget, origin: "http://untrusted.invalid" }),
    ).rejects.toThrow("403");

    expect(
      await client.renameBranch({ cwd, branch: "consolidate-game-card-avatar-menu" }),
    ).toMatchObject({
      success: true,
      currentBranch: "consolidate-game-card-avatar-menu",
      error: null,
    });
    const renamed = (await client.listWorkspaceScripts(workspaceId)).scripts?.[0];
    expect(renamed).toMatchObject({
      publicProxyUrl: publicUrl,
      proxyUrl: publicUrl,
      localProxyUrl: running.localProxyUrl,
      terminalId: running.terminalId,
      lifecycle: "running",
    });
    expect(await requestPublicService(publicTarget)).toEqual(initial);
    await openPublicServiceWebSocket(publicTarget);
  } finally {
    await workspaces.release();
  }
}, 30_000);

interface PublicServiceResponse {
  status: number;
  body: string;
  processId: string;
}

interface PublicServiceTarget {
  publicUrl: string;
  proxyPort: number;
}

interface PublicServiceWebSocketOptions extends PublicServiceTarget {
  origin?: string;
}

function requestPublicService({
  publicUrl,
  proxyPort,
}: PublicServiceTarget): Promise<PublicServiceResponse> {
  const address = new URL(publicUrl);
  return new Promise((resolve, reject) => {
    const request = http.get(
      { hostname: "127.0.0.1", port: proxyPort, path: "/", headers: { host: address.host } },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            body,
            processId: String(response.headers["x-service-process"] ?? ""),
          }),
        );
        response.on("error", reject);
      },
    );
    request.setTimeout(5_000, () => request.destroy(new Error("Public service request timed out")));
    request.on("error", reject);
  });
}

function openPublicServiceWebSocket({
  publicUrl,
  proxyPort,
  origin,
}: PublicServiceWebSocketOptions): Promise<void> {
  const address = new URL(publicUrl);
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${proxyPort}/_next/hmr`, {
      headers: { host: address.host },
      origin: origin ?? address.origin,
      handshakeTimeout: 5_000,
    });
    socket.once("open", () => {
      socket.terminate();
      resolve();
    });
    socket.once("error", reject);
  });
}

test("SDK creates a command terminal and sends literal input and key tokens", async () => {
  const workspaceId = await createWorkspace("Input");
  const terminal = await sdk.terminals.create({
    workspaceId,
    command: process.execPath,
    args: [
      "-e",
      "process.stdin.setRawMode(true); process.stdin.resume(); console.log('READY'); let hex = ''; process.stdin.on('data', data => { hex += data.toString('hex'); console.log('HEX:' + hex); });",
    ],
    size: { rows: 35, cols: 120 },
  });
  const screen = async () => (await terminal.capture({ stripAnsi: true })).lines.join("\n");
  await expect.poll(screen).toContain("READY");
  expect(terminal.write("Enter")).toBe(5);
  await expect.poll(screen).toContain("HEX:456e746572");
  expect(terminal.sendKeys(["Enter", "Tab", "Escape", "C-c"])).toBe(4);
  await expect.poll(screen).toContain("HEX:456e7465720d091b03");
  const capture = await terminal.capture({
    start: 0,
    end: 0,
    stripAnsi: true,
    requestId: "capture-first",
  });
  expect(capture).toMatchObject({ terminalId: terminal.id, requestId: "capture-first" });
  expect(capture.lines).toHaveLength(1);
  await terminal.kill();
  expect(terminal.current()).toBeNull();
  expect((await sdk.terminals.list({ workspaceId })).entries).toEqual([]);
});

test("terminal creation rejects unknown and archived owners, including explicit cwd overrides", async () => {
  const workspaceId = await createWorkspace("Archived");
  await sdk.workspaces.ref(workspaceId).archive();
  for (const id of [workspaceId, "wks_missing"]) {
    await expect(sdk.terminals.create({ workspaceId: id })).rejects.toThrow(/not active/);
    await expect(sdk.terminals.create({ workspaceId: id, cwd })).rejects.toThrow(/not active/);
    const raw = await client.createTerminal(cwd, undefined, undefined, { workspaceId: id });
    expect(raw).toMatchObject({
      terminal: null,
      error: `Workspace ${id} is not active or does not exist`,
    });
  }
  expect((await sdk.terminals.list()).entries).toEqual([]);
  expect((await client.fetchWorkspaces()).entries).toEqual([]);
});

test("plugin handlers operate terminals through their host-owned Paseo API", async () => {
  const workspaceId = await createWorkspace("Plugin workspace");
  const pluginDirectory = path.join(cwd, "plugin");
  await mkdir(pluginDirectory);
  await writeFile(
    path.join(pluginDirectory, "paseo-plugin.json"),
    JSON.stringify({
      id: "terminal-sdk",
      requirements: { paseo: `>=${resolveDaemonVersion(import.meta.url)}` },
    }),
  );
  await writeFile(
    path.join(pluginDirectory, "index.server.ts"),
    `
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const operate = defineRpc({ name: "operate", input: z.object({ workspaceId: z.string(), command: z.string() }), output: z.object({ workspaceIds: z.array(z.string()), lines: z.array(z.string()), remaining: z.number() }) });
async function waitForTerminalOutput(terminal, text) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const capture = await terminal.capture({ stripAnsi: true });
    if (capture.lines.some(line => line.includes(text))) return capture.lines;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for plugin terminal output: " + text);
}
export default function contribute(server) {
  server.handle(operate, async ({ workspaceId, command }, { paseo }) => {
    const workspace = paseo.workspaces.ref(workspaceId);
    const terminal = await workspace.terminals.create({ command, args: ["-e", "process.stdin.setRawMode(true); process.stdin.resume(); console.log('PLUGIN READY'); let hex = ''; process.stdin.on('data', data => { hex += data.toString('hex'); console.log('PLUGIN:' + hex); });"] });
    try {
      await waitForTerminalOutput(terminal, "PLUGIN READY");
      terminal.write("Enter");
      await waitForTerminalOutput(terminal, "PLUGIN:456e746572");
      terminal.sendKeys(["Enter"]);
      const lines = await waitForTerminalOutput(terminal, "PLUGIN:456e7465720d");
      const listed = await workspace.terminals.list();
      await paseo.terminals.ref(terminal.id).kill();
      return { workspaceIds: listed.entries.map(entry => entry.workspaceId), lines, remaining: (await workspace.terminals.list()).entries.length };
    } finally {
      await terminal.kill();
    }
  });
  return () => {};
}`,
  );
  await client.patchDaemonConfig({ pluginsEnabled: true });
  await client.installDirectoryPlugin(pluginDirectory);
  try {
    const result = await client.invokePluginRpc("terminal-sdk", "operate", {
      workspaceId,
      command: process.execPath,
    });
    expect(result).toMatchObject({
      workspaceIds: [workspaceId],
      remaining: 0,
      lines: expect.arrayContaining([expect.stringContaining("PLUGIN:456e7465720d")]),
    });
  } finally {
    await client.removePlugin("terminal-sdk");
  }
}, 30_000);

async function createWorkspace(title: string): Promise<string> {
  const result = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title });
  if (!result.workspace) throw new Error(result.error ?? "Workspace creation failed");
  return result.workspace.id;
}

test("listing by workspace ID keeps terminals in a shared directory separate", async () => {
  const first = await createWorkspace("main");
  const second = await createWorkspace("feature-work");
  await client.createTerminal(cwd, "main terminal", undefined, { workspaceId: first });
  const created = await client.createTerminal(cwd, "feature terminal", undefined, {
    workspaceId: second,
  });
  expect(created.error).toBeNull();

  const result = await client.listTerminals(undefined, undefined, { workspaceId: second });
  expect(result.terminals).toEqual([
    expect.objectContaining({ id: created.terminal?.id, workspaceId: second, cwd }),
  ]);
});

test("script status started and stopped by one client reaches every subscribed client", async () => {
  await writeFile(
    path.join(cwd, "paseo.json"),
    JSON.stringify({
      scripts: {
        sleeper: {
          type: "script",
          command: `node -e "require('node:fs').writeFileSync('sleeper.pid', String(process.pid)); setInterval(() => {}, 60000)"`,
        },
      },
    }),
  );
  const observer = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  const bystander = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await observer.connect();
    await bystander.connect();
    const bystanderEvents: string[] = [];
    bystander.subscribeRawMessages((message) => bystanderEvents.push(message.type));
    const opened = await client.openProject(cwd);
    expect(opened.error).toBeNull();
    const workspaceId = opened.workspace!.id;
    const actorSeen = await observeScriptLifecycles(client, "sleeper");
    const observerSeen = await observeScriptLifecycles(observer, "sleeper");

    expect((await client.startWorkspaceScript(workspaceId, "sleeper")).error).toBeNull();
    await expect.poll(() => actorSeen.at(-1)).toBe("running");
    await expect.poll(() => observerSeen.at(-1)).toBe("running");
    const pidFile = path.join(cwd, "sleeper.pid");
    await expect
      .poll(async () => Number(await readFile(pidFile, "utf8").catch(() => "0")), {
        timeout: 10_000,
      })
      .toBeGreaterThan(0);
    const pid = Number(await readFile(pidFile, "utf8"));

    expect((await client.stopWorkspaceScript(workspaceId, "sleeper")).error).toBeNull();
    await expect.poll(() => actorSeen.at(-1)).toBe("stopped");
    await expect.poll(() => observerSeen.at(-1)).toBe("stopped");
    // On Windows the PTY kill ends the shell at once and the script's own process a moment
    // later, while it still holds cwd; the stop is complete once the program has exited.
    await expect.poll(() => isFixtureProcessRunning(pid), { timeout: 15_000 }).toBe(false);
    expect(bystanderEvents).not.toContain("script_status_update");
  } finally {
    await observer.close();
    await bystander.close();
  }
}, 60_000);

async function observeScriptLifecycles(
  daemonClient: DaemonClient,
  scriptName: string,
): Promise<string[]> {
  const lifecycles: string[] = [];
  const subscription = daemonClient.observeEvents(["script_status_update"]);
  subscription.subscribe({
    snapshot: () => {},
    update: (message) => {
      if (message.type !== "script_status_update") return;
      const script = message.payload.scripts.find((entry) => entry.scriptName === scriptName);
      if (script) lifecycles.push(script.lifecycle);
    },
  });
  await subscription.ready;
  return lifecycles;
}

test.runIf(process.platform !== "win32")(
  "a missing command fails creation without leaving a terminal listed",
  async () => {
    const workspaceId = await createWorkspace("Missing command");
    await expect(
      sdk.terminals.create({
        workspaceId,
        name: "Missing command",
        command: "paseo-test-absent-terminal-command",
      }),
    ).rejects.toThrow("paseo-test-absent-terminal-command: command not found");
    expect((await sdk.terminals.list({ workspaceId })).entries).toEqual([]);
    const control = await sdk.terminals.create({
      workspaceId,
      command: process.execPath,
      args: ["-e", "process.stdin.resume()"],
    });
    expect((await sdk.terminals.list({ workspaceId })).entries.map((entry) => entry.id)).toEqual([
      control.id,
    ]);
    await control.kill();
    expect((await sdk.terminals.list({ workspaceId })).entries).toEqual([]);
  },
);

test("host-wide terminal observation tracks every workspace, metadata and release", async () => {
  const first = await createWorkspace("Observe first");
  const second = await createWorkspace("Observe second");
  expect(client.getLastServerInfoMessage()?.features?.terminalCollection).toBe(true);
  const observation = client.observeTerminals({});
  let terminals = (await observation.ready).terminals;
  const update = observation.subscribe({
    snapshot: (value) => {
      terminals = value.terminals;
    },
    update: (message) => {
      if (message.type === "terminals_changed") terminals = message.payload.terminals;
    },
  });
  try {
    expect(terminals).toEqual([]);
    const scoped = client.observeTerminals({ workspaceId: first });
    const scopedSnapshot = await scoped.ready;
    let owned = scopedSnapshot.terminals;
    const releaseScoped = scoped.subscribe({
      snapshot: (value) => {
        owned = value.terminals;
      },
      update: (message) => {
        if (message.type === "terminals_changed") owned = message.payload.terminals;
      },
    });
    // Use a controlled process: interactive shells publish their own OSC title on startup.
    const command = {
      command: process.execPath,
      args: ["-e", "console.log('READY'); process.stdin.resume()"],
    };
    const a = await sdk.terminals.create({
      workspaceId: first,
      name: "First terminal",
      ...command,
    });
    const b = await sdk.terminals.create({
      workspaceId: second,
      name: "Second terminal",
      ...command,
    });
    await expect
      .poll(async () => (await a.capture({ stripAnsi: true })).lines.join("\n"))
      .toContain("READY");
    await expect
      .poll(async () => (await b.capture({ stripAnsi: true })).lines.join("\n"))
      .toContain("READY");
    await expect.poll(() => terminals.map((item) => item.id).sort()).toEqual([a.id, b.id].sort());
    expect(terminals.every((item) => item.cwd === cwd && item.createdAt && !item.isScript)).toBe(
      true,
    );
    expect(terminals.map((item) => item.workspaceId).sort()).toEqual([first, second].sort());
    await expect.poll(() => owned.map((item) => item.id)).toEqual([a.id]);
    releaseScoped();
    await scoped.release();
    await client.renameTerminal({ terminalId: a.id, title: "Renamed terminal" });
    await expect
      .poll(() => terminals.find((item) => item.id === a.id)?.title)
      .toBe("Renamed terminal");
    await b.kill();
    await expect.poll(() => terminals.map((item) => item.id)).toEqual([a.id]);
    await a.kill();
    await expect.poll(() => terminals).toEqual([]);
  } finally {
    update();
    await observation.release();
  }
}, 60_000);

test("terminal collection reports workspace script ownership after runtime registration", async () => {
  await writeFile(
    path.join(cwd, "paseo.json"),
    JSON.stringify({
      scripts: {
        sleeper: {
          type: "script",
          command: `node -e "const fs = require('node:fs'); fs.writeFileSync('sleeper.pid', String(process.pid)); setInterval(() => { if (fs.existsSync('finish-sleeper')) process.exit(0); }, 50)"`,
        },
      },
    }),
  );
  const workspaceId = await createWorkspace("Script observation");
  const observation = client.observeTerminals({});
  let terminals = (await observation.ready).terminals;
  const release = observation.subscribe({
    snapshot: (value) => {
      terminals = value.terminals;
    },
    update: (message) => {
      if (message.type === "terminals_changed") terminals = message.payload.terminals;
    },
  });
  try {
    const started = await client.startWorkspaceScript(workspaceId, "sleeper");
    expect(started.error).toBeNull();
    const terminalId = started.terminalId;
    await expect
      .poll(
        () =>
          terminals.map((terminal) => ({
            id: terminal.id,
            workspaceId: terminal.workspaceId,
            isScript: terminal.isScript,
          })),
        { timeout: 10_000 },
      )
      .toContainEqual({ id: terminalId, workspaceId, isScript: true });
    const pidFile = path.join(cwd, "sleeper.pid");
    await expect
      .poll(async () => Number(await readFile(pidFile, "utf8")), { timeout: 10_000 })
      .toBeGreaterThan(0);
    const pid = Number(await readFile(pidFile, "utf8"));
    await writeFile(path.join(cwd, "finish-sleeper"), "done");
    await expect.poll(() => isFixtureProcessRunning(pid), { timeout: 10_000 }).toBe(false);
    // The program has exited; now close its interactive shell as well.
    await sdk.terminals.ref(terminalId).kill();
    await expect
      .poll(() => terminals.filter((terminal) => terminal.workspaceId === workspaceId))
      .toEqual([]);
  } finally {
    release();
    await observation.release();
  }
}, 60_000);

function isFixtureProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

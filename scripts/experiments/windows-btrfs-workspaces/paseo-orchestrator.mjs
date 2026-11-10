import fs from "node:fs";
import path from "node:path";
import cp from "node:child_process";
import { pathToFileURL } from "node:url";
const c = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const guest = JSON.parse(fs.readFileSync("C:\\PaseoNamespaceLab\\owner.json", "utf8"));
if (
  process.platform !== "win32" ||
  process.arch !== "x64" ||
  process.env.COMPUTERNAME !== "PASEO-SNAPLAB"
)
  throw new Error("Windows x64 namespace guest required");
if (
  guest.kind !== "paseo-windows-namespace-guest" ||
  guest.owner !== "e27b8dab-739e-436c-a5bf-577383a9ad83" ||
  guest.vmId !== "a70fed6f-8f7a-46e1-8bf9-35497570cafc" ||
  guest.hostDriversAllowed !== false ||
  guest.physicalDisksAllowed !== false ||
  guest.hostFolderSharesAllowed !== false
)
  throw new Error("Namespace guest ownership differs");
if (
  !["A", "B"].includes(c.id) ||
  c.owner !== guest.owner ||
  c.env.PASEO_HOME !== c.home ||
  c.env.PASEO_LISTEN !== c.listen ||
  c.endpoint !== `ws://${c.listen}/ws`
)
  throw new Error("Mapped daemon configuration differs");
for (const value of [c.runRoot, c.home, c.runtime, c.probe, c.output]) {
  if (!path.win32.resolve(value).toLowerCase().startsWith("c:\\paseonamespacelab\\"))
    throw new Error("Orchestrator path escaped owned guest root");
}
const own = path.join(c.runRoot, `orchestrator-${c.id}.json`);
const peer = c.id === "A" ? "B" : "A";
let daemon, probe, daemonExit, probeExit, failed;
const report = {
  schema: 1,
  id: c.id,
  owner: c.owner,
  home: c.home,
  endpoint: c.endpoint,
  canonicalRoot: c.source,
  status: "running",
};
function publish(phase, value) {
  const file = path.join(c.runRoot, `${phase}-${c.id}.json`);
  fs.writeFileSync(file + ".tmp", JSON.stringify({ owner: c.owner, id: c.id, ...value }), {
    flag: "wx",
  });
  fs.renameSync(file + ".tmp", file);
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function wait(test, label, ms) {
  const until = Date.now() + ms;
  while (!test()) {
    if (daemonExit) throw new Error("Daemon exited before " + label);
    if (fs.existsSync(path.join(c.runRoot, `failed-${peer}.json`))) throw new Error("Peer failed");
    if (Date.now() > until) throw new Error("Timeout: " + label);
    await sleep(100);
  }
}
function spawn(args, label) {
  const out = fs.openSync(path.join(c.runRoot, `${label}-${c.id}.stdout.log`), "wx"),
    err = fs.openSync(path.join(c.runRoot, `${label}-${c.id}.stderr.log`), "wx");
  try {
    return cp.spawn(process.execPath, args, {
      cwd: c.source,
      env: c.env,
      windowsHide: true,
      stdio: ["ignore", out, err],
    });
  } finally {
    fs.closeSync(out);
    fs.closeSync(err);
  }
}
async function main() {
  try {
    daemon = spawn(
      [
        "--max-old-space-size=512",
        path.join(c.runtime, "node_modules/@getpaseo/server/dist/scripts/supervisor-entrypoint.js"),
      ],
      "daemon",
    );
    daemon.on("error", (e) => {
      daemonExit = { error: e.message };
    });
    daemon.on("exit", (code, signal) => {
      daemonExit = { code, signal };
    });
    report.daemonPid = daemon.pid;
    let lock;
    await wait(
      () => {
        try {
          lock = JSON.parse(fs.readFileSync(path.join(c.home, "paseo.pid"), "utf8"));
          return (
            lock.pid === daemon.pid && lock.listen === c.listen && typeof lock.serverId === "string"
          );
        } catch {
          return false;
        }
      },
      "daemon ready",
      60000,
    );
    report.serverId = lock.serverId;
    publish("ready", { serverId: lock.serverId, pid: daemon.pid });
    await wait(
      () => fs.existsSync(path.join(c.runRoot, `ready-${peer}.json`)),
      "both daemons ready",
      60000,
    );
    probe = spawn(
      [
        "--max-old-space-size=256",
        c.probe,
        "--endpoint",
        c.endpoint,
        "--expected-id",
        c.id,
        "--root",
        c.source,
        "--runtime",
        c.runtime,
        "--output",
        c.output,
        "--owner",
        c.owner,
        "--home",
        c.home,
      ],
      "probe",
    );
    probe.on("error", (e) => {
      probeExit = { error: e.message };
    });
    probe.on("exit", (code, signal) => {
      probeExit = { code, signal };
    });
    report.probePid = probe.pid;
    await wait(() => Boolean(probeExit), "SDK and ConPTY probe", 120000);
    if (probeExit.code !== 0) throw new Error("Probe failed: " + JSON.stringify(probeExit));
    const proof = JSON.parse(fs.readFileSync(c.output, "utf8"));
    if (
      proof.status !== "passed" ||
      proof.server.serverId !== lock.serverId ||
      proof.server.pid !== daemon.pid
    )
      throw new Error("Probe daemon identity differs");
    publish("probed", {});
    await wait(
      () => fs.existsSync(path.join(c.runRoot, `probed-${peer}.json`)),
      "both SDK/terminal probes done",
      120000,
    );
    report.status = "passed";
  } catch (e) {
    failed = e;
    report.status = "failed";
    report.error = e.stack;
    publish("failed", { error: e.message });
  } finally {
    await stopDaemon();
    report.daemonExit = daemonExit ?? null;
    report.probeExit = probeExit ?? null;
    if (!daemonExit || daemonExit.code !== 0) {
      failed ??= new Error("Daemon did not stop cleanly");
      report.status = "failed";
    }
    if (failed) report.status = "failed";
    report.finishedAtUtc = new Date().toISOString();
    fs.writeFileSync(own, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    process.stdout.write(JSON.stringify(report) + "\n");
    process.exit(failed ? 1 : 0);
  }
}

async function stopDaemon() {
  if (daemon && !daemonExit) {
    let client;
    try {
      const { DaemonClient } = await import(
        pathToFileURL(path.join(c.runtime, "node_modules/@getpaseo/client/dist/daemon-client.js"))
          .href
      );
      client = new DaemonClient({
        url: c.endpoint,
        clientId: `namespace-stop-${c.id}-${c.runId}`,
        localCredential: () =>
          fs.readFileSync(path.join(c.home, "local-credential"), "utf8").trim(),
        connectTimeoutMs: 10000,
        reconnect: { enabled: false },
      });
      await client.connect();
      if (client.getLastServerInfoMessage().serverId !== report.serverId)
        throw new Error("Shutdown identity differs");
      await client.shutdownServer({ timeout: 10000 });
      report.shutdownRequested = true;
    } catch (e) {
      failed ??= e;
      report.shutdownError = e.message;
    } finally {
      if (client) await client.close();
    }
    const until = Date.now() + 20000;
    while (Date.now() < until) {
      if (daemonExit) break;
      await sleep(100);
    }
  }
}
main().catch((e) => {
  fs.writeFileSync(own, JSON.stringify({ status: "failed", error: e.stack }), { flag: "wx" });
  process.exit(1);
});

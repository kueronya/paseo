import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const OWNER_FILE = ".paseo-windows-btrfs-owner.json";
const FIXTURE_FILE = ".paseo-windows-btrfs-fixture.json";
const OWNER_KIND = "paseo-windows-btrfs-experiment-root";
const WATCH_INITIAL = "baseline\n";
const INITIAL_CWD = process.cwd();

function requireCondition(value, message) {
  if (!value) throw new Error(message);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function normalizeWindows(value) {
  let text = value;
  if (/^\\\\\?\\[A-Za-z]:\\/.test(text)) text = text.slice(4);
  else if (/^\\\\\?\\UNC\\/i.test(text)) text = `\\\\${text.slice(8)}`;
  return path.win32.normalize(text).replace(/\\+$/, "").toLowerCase();
}

function within(root, value) {
  const prefix = normalizeWindows(root);
  const candidate = normalizeWindows(value);
  return candidate === prefix || candidate.startsWith(`${prefix}\\`);
}

function parseArguments(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    requireCondition(
      ["--root", "--id", "--owner", "--output", "--barrier"].includes(name),
      `Unknown argument: ${name}`,
    );
    requireCondition(argv[index + 1] && result[name] === undefined, `Missing/duplicate ${name}`);
    result[name] = argv[index + 1];
  }
  for (const name of ["--root", "--id", "--owner", "--output"])
    requireCondition(result[name], `Missing ${name}`);
  requireCondition(
    ["A", "B"].includes(result["--id"]),
    "Probe id must be A or B; the source is never a writable probe target",
  );
  requireCondition(/^[A-Za-z0-9][A-Za-z0-9._-]{5,79}$/.test(result["--owner"]), "Unsafe owner id");
  return {
    root: result["--root"],
    id: result["--id"],
    owner: result["--owner"],
    output: result["--output"],
    barrier: result["--barrier"],
  };
}

function assertPlainDirectory(directory) {
  const stat = fs.lstatSync(directory);
  requireCondition(
    stat.isDirectory() && !stat.isSymbolicLink(),
    `Expected ordinary directory: ${directory}`,
  );
}

function assertOwnedDirectory(directory, owner) {
  assertPlainDirectory(directory);
  const marker = path.join(directory, OWNER_FILE);
  requireCondition(
    fs.existsSync(marker) && !fs.lstatSync(marker).isSymbolicLink(),
    `Missing ordinary ownership marker: ${directory}`,
  );
  const value = JSON.parse(fs.readFileSync(marker, "utf8"));
  requireCondition(
    value.schema === 1 && value.kind === OWNER_KIND && value.owner === owner,
    `Ownership differs: ${directory}`,
  );
}

function writeNewJson(file, value) {
  const descriptor = fs.openSync(file, "wx");
  try {
    fs.writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function runJson(command, args, options = {}) {
  const child = spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
    maxBuffer: 1024 * 1024,
    ...options,
  });
  requireCondition(
    !child.error && child.status === 0,
    `Native child failed: ${child.error?.message ?? child.stderr ?? child.status}`,
  );
  return { value: JSON.parse(child.stdout.trim()), exitCode: child.status, stderr: child.stderr };
}

const SAMPLE_CHILD = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const root = process.argv[1];
const req = createRequire(path.join(root, "package.json"));
const fixture = req("fixture-lib");
console.log(JSON.stringify({ platform: process.platform, pid: process.pid, cwd: process.cwd(), marker: fs.readFileSync(path.join(root, "workspace-marker.txt"), "utf8").trim(), nativeRealpath: fs.realpathSync.native(root), resolved: req.resolve("fixture-lib"), module: fixture }));
`;
const CHILD_WITH_GRANDCHILD = String.raw`
const cp = require("node:child_process");
const root = process.argv[1];
const code = process.argv[2];
const local = cp.spawnSync(process.execPath, ["--input-type=commonjs", "-e", code, root], { encoding: "utf8", windowsHide: true, timeout: 15000 });
if (local.error || local.status !== 0) throw new Error(local.error?.message || local.stderr || "grandchild failed");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const req = createRequire(path.join(root, "package.json"));
console.log(JSON.stringify({ platform: process.platform, pid: process.pid, cwd: process.cwd(), marker: fs.readFileSync(path.join(root, "workspace-marker.txt"), "utf8").trim(), nativeRealpath: fs.realpathSync.native(root), resolved: req.resolve("fixture-lib"), module: req("fixture-lib"), grandchild: JSON.parse(local.stdout.trim()) }));
`;

async function readView(root) {
  const req = createRequire(path.join(root, "package.json"));
  const fixture = req("fixture-lib");
  const reference = JSON.parse(fs.readFileSync(path.join(root, "absolute-reference.json"), "utf8"));
  const nativeRealpath = fs.realpathSync.native(root);
  let resolvedMarker;
  let resolvedMarkerError;
  try {
    resolvedMarker = fs
      .readFileSync(path.join(nativeRealpath, "workspace-marker.txt"), "utf8")
      .trim();
  } catch (error) {
    resolvedMarkerError = error instanceof Error ? error.message : String(error);
  }
  return {
    platform: process.platform,
    pid: process.pid,
    cwd: INITIAL_CWD,
    marker: fs.readFileSync(path.join(root, "workspace-marker.txt"), "utf8").trim(),
    absoluteReferenceMarker: fs.readFileSync(reference.markerPath, "utf8").trim(),
    nativeRealpath,
    promiseRealpath: await fs.promises.realpath(root),
    markerNativeRealpath: fs.realpathSync.native(path.join(root, "workspace-marker.txt")),
    resolved: req.resolve("fixture-lib"),
    module: fixture,
    resolvedMarker,
    resolvedMarkerError,
  };
}

function viewChecks(view, input) {
  return {
    windowsNative: view.platform === "win32",
    cwdCanonical: normalizeWindows(view.cwd) === normalizeWindows(input.root),
    markerLocal: view.marker === input.id,
    nativeRealpathCanonical: within(input.root, view.nativeRealpath),
    moduleResolutionCanonical: within(input.root, view.resolved),
    moduleLoadedPathCanonical: within(input.root, view.module.loadedFrom),
    moduleAbsoluteMarkerLocal: view.module.marker === input.id,
  };
}

async function watchProof(input, report) {
  const file = path.join(input.root, "watch-probe.txt");
  const fileStat = fs.lstatSync(file);
  requireCondition(
    fileStat.isFile() && !fileStat.isSymbolicLink(),
    "Watch target must be an ordinary clone file",
  );
  requireCondition(
    fs.readFileSync(file, "utf8") === WATCH_INITIAL,
    "Watch fixture has already changed",
  );
  const events = [];
  let watchError;
  const observations = {
    phase: "watch-registered",
    baselineSha256: sha256(WATCH_INITIAL),
    events: [],
  };
  report.watchObservations = observations;
  const watcher = fs.watch(file, (eventType, filename) =>
    events.push({ eventType, filename: filename?.toString() ?? null, at: Date.now() }),
  );
  watcher.on("error", (error) => {
    watchError = error.message;
  });
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function waitFor(predicate, label) {
    const until = Date.now() + 45_000;
    while (!predicate()) {
      requireCondition(!watchError, `Watcher error: ${watchError}`);
      if (input.barrier) {
        const peer = input.id === "A" ? "B" : "A";
        requireCondition(
          !fs.existsSync(path.join(input.barrier, `${peer}.failed.json`)),
          `Peer ${peer} failed`,
        );
      }
      requireCondition(Date.now() < until, `Timed out waiting for ${label}`);
      await delay(25);
    }
  }
  function publish(name, value = {}) {
    writeNewJson(path.join(input.barrier, `${name}.json`), {
      owner: input.owner,
      id: input.id,
      ...value,
    });
  }
  const seen = (name) => fs.existsSync(path.join(input.barrier, `${name}.json`));
  function append() {
    const descriptor = fs.openSync(file, "a");
    try {
      fs.writeFileSync(descriptor, `${input.id}\n`);
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
  }
  try {
    if (!input.barrier) {
      observations.phase = "own-write";
      append();
      await waitFor(() => events.length > 0, "own watch event");
      requireCondition(
        fs.readFileSync(file, "utf8") === `${WATCH_INITIAL}${input.id}\n`,
        "Own watch file differs",
      );
      return { passed: true, ownEvents: [...events], crossWorkspaceCheck: "not-requested" };
    }
    requireCondition(["A", "B"].includes(input.id), "Barrier mode requires ids A and B");
    publish(`${input.id}.ready`);
    await waitFor(() => seen("A.ready") && seen("B.ready"), "both watchers ready");
    if (input.id === "A") {
      observations.phase = "A-own-write";
      append();
      await waitFor(() => events.length > 0, "A own event");
      publish("A.changed");
      await waitFor(() => seen("B.observed-A"), "B negative observation");
      requireCondition(
        fs.readFileSync(file, "utf8") === `${WATCH_INITIAL}A\n`,
        "A file changed during A phase",
      );
      report.watchAEvents = [...events];
      await delay(750);
      events.length = 0;
      observations.phase = "A-observes-B-write";
      publish("A.ready-for-B");
      await waitFor(() => seen("B.changed"), "B write");
      await delay(750);
      requireCondition(
        events.length === 0 && fs.readFileSync(file, "utf8") === `${WATCH_INITIAL}A\n`,
        "A observed B write",
      );
      publish("A.observed-B");
      return {
        passed: true,
        ownEvents: report.watchAEvents,
        peerWriteEvents: [...events],
        crossWorkspaceCheck: "passed",
      };
    }
    observations.phase = "B-observes-A-write";
    await waitFor(() => seen("A.changed"), "A write");
    await delay(750);
    requireCondition(
      events.length === 0 && fs.readFileSync(file, "utf8") === WATCH_INITIAL,
      "B observed A write",
    );
    publish("B.observed-A");
    await waitFor(() => seen("A.ready-for-B"), "A second-phase watcher");
    observations.phase = "B-own-write";
    append();
    await waitFor(() => events.length > 0, "B own event");
    publish("B.changed");
    await waitFor(() => seen("A.observed-B"), "A negative observation");
    requireCondition(fs.readFileSync(file, "utf8") === `${WATCH_INITIAL}B\n`, "B file differs");
    return {
      passed: true,
      ownEvents: [...events],
      peerWriteEvents: [],
      crossWorkspaceCheck: "passed",
    };
  } finally {
    observations.events = [...events];
    observations.watcherError = watchError ?? null;
    try {
      const current = fs.readFileSync(file);
      observations.finalText = current.toString("utf8");
      observations.finalSha256 = sha256(current);
    } catch (error) {
      observations.finalReadError = error instanceof Error ? error.message : String(error);
    }
    watcher.close();
  }
}

function validateOutputLocation(input) {
  requireCondition(process.platform === "win32", "Run this proof only in the Windows lab guest");
  for (const value of [input.root, input.output, ...(input.barrier ? [input.barrier] : [])])
    requireCondition(path.win32.isAbsolute(value), "Absolute Windows paths are required");
  requireCondition(
    !within(input.root, input.output) && (!input.barrier || !within(input.root, input.barrier)),
    "Evidence paths must stay outside the canonical project view",
  );
  assertOwnedDirectory(path.dirname(input.output), input.owner);
  requireCondition(
    !fs.existsSync(input.output),
    "Output report already exists; no replacement trials",
  );
}

function verifyFixture(input, report) {
  assertOwnedDirectory(input.root, input.owner);
  const manifestPath = path.join(input.root, FIXTURE_FILE);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  requireCondition(
    manifest.schema === 1 &&
      manifest.kind === "paseo-windows-btrfs-namespace-fixture" &&
      manifest.owner === input.owner,
    "Fixture manifest ownership differs",
  );
  requireCondition(
    normalizeWindows(manifest.canonicalRoot) === normalizeWindows(input.root),
    "Fixture canonical path differs",
  );
  const immutable = manifest.files.filter(
    (entry) => !manifest.mutableFiles.includes(entry.relative),
  );
  for (const entry of immutable) {
    requireCondition(
      !entry.relative.includes("..") && !path.win32.isAbsolute(entry.relative),
      "Unsafe manifest file path",
    );
    requireCondition(
      sha256(fs.readFileSync(path.join(input.root, ...entry.relative.split("/")))) === entry.sha256,
      `Fixture bytes changed: ${entry.relative}`,
    );
  }
  const junction = path.join(input.root, ...manifest.junction.relative.split("/"));
  const target = fs.readlinkSync(junction);
  report.evidence.unchangedMetadata = {
    immutableFiles: immutable.length,
    fixtureManifestSha256: sha256(fs.readFileSync(manifestPath)),
    junctionTarget: target,
    junctionReadlinkTextSha256: sha256(target),
    cmdSha256: sha256(fs.readFileSync(path.join(input.root, "fixture-launcher.cmd"))),
  };
  report.checks.junctionStoredTargetUnchanged =
    target === manifest.junction.storedTarget &&
    sha256(target) === manifest.junction.readlinkTextSha256;
}

async function collectReadOnlyProof(input, report) {
  report.evidence.parent = await readView(input.root);
  Object.assign(report.checks, viewChecks(report.evidence.parent, input), {
    promiseRealpathCanonical: within(input.root, report.evidence.parent.promiseRealpath),
    markerNativeRealpathCanonical: within(input.root, report.evidence.parent.markerNativeRealpath),
    absoluteReferenceLocal: report.evidence.parent.absoluteReferenceMarker === input.id,
    resolvedPathMarkerLocal: report.evidence.parent.resolvedMarker === input.id,
  });
  const child = runJson(process.execPath, [
    "--input-type=commonjs",
    "-e",
    CHILD_WITH_GRANDCHILD,
    input.root,
    SAMPLE_CHILD,
  ]);
  report.evidence.child = child;
  report.checks.childInheritedView = Object.values(viewChecks(child.value, input)).every(Boolean);
  report.checks.grandchildInheritedView = Object.values(
    viewChecks(child.value.grandchild, input),
  ).every(Boolean);
  const cmdPath = path.join(input.root, "fixture-launcher.cmd");
  requireCondition(!/[%!^&|<>"\r\n]/.test(cmdPath), "Unsupported CMD path metacharacters");
  const cmd = runJson(
    process.env.ComSpec ||
      path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"),
    ["/d", "/s", "/c", `""${cmdPath}""`],
    { windowsVerbatimArguments: true },
  );
  report.evidence.absoluteCmd = cmd;
  report.checks.absoluteCmdUnchangedAndLocal =
    cmd.value.platform === "win32" &&
    cmd.value.marker === input.id &&
    normalizeWindows(cmd.value.cwd) === normalizeWindows(input.root) &&
    within(input.root, cmd.value.loadedFrom);
}

async function main() {
  const input = parseArguments(process.argv.slice(2));
  const report = {
    schema: 1,
    kind: "paseo-windows-btrfs-namespace-proof",
    id: input.id,
    owner: input.owner,
    root: input.root,
    initialCwd: INITIAL_CWD,
    status: "running",
    checks: {},
    evidence: {},
  };
  let outputAllowed = false;
  let barrierAllowed = false;
  try {
    validateOutputLocation(input);
    outputAllowed = true;
    if (input.barrier) {
      assertOwnedDirectory(input.barrier, input.owner);
      barrierAllowed = true;
    }
    verifyFixture(input, report);
    await collectReadOnlyProof(input, report);
    requireCondition(
      Object.values(report.checks).every(Boolean),
      `Read-only view gates failed: ${Object.entries(report.checks)
        .filter(([, value]) => !value)
        .map(([name]) => name)
        .join(", ")}`,
    );
    report.evidence.watch = await watchProof(input, report.evidence);
    report.checks.watchLocal = report.evidence.watch.passed === true;
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.error = error instanceof Error ? error.message : String(error);
    if (barrierAllowed && !fs.existsSync(path.join(input.barrier, `${input.id}.failed.json`)))
      writeNewJson(path.join(input.barrier, `${input.id}.failed.json`), {
        owner: input.owner,
        id: input.id,
        error: report.error,
      });
  } finally {
    report.finishedAt = new Date().toISOString();
    if (outputAllowed) writeNewJson(input.output, report);
    process.stdout.write(`${JSON.stringify(report)}\n`);
  }
  process.exitCode = report.status === "passed" ? 0 : 1;
}

await main().catch((error) => {
  process.stderr.write(
    `${JSON.stringify({
      status: "failed-before-report",
      error: error instanceof Error ? error.message : String(error),
      initialCwd: INITIAL_CWD,
    })}\n`,
  );
  process.exitCode = 1;
});

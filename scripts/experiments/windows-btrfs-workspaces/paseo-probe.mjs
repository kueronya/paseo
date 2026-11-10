import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const LAB_ROOT = "C:\\PaseoNamespaceLab";
const VM_ID = "a70fed6f-8f7a-46e1-8bf9-35497570cafc";
const GUEST_OWNER = "e27b8dab-739e-436c-a5bf-577383a9ad83";
const OWNER_FILE = ".paseo-windows-btrfs-owner.json";
const FIXTURE_FILE = ".paseo-windows-btrfs-fixture.json";
const exec = promisify(execFile);

function requireCondition(value, message) {
  if (!value) throw new Error(message);
}

function samePath(left, right) {
  return (
    typeof left === "string" && typeof right === "string" && normalize(left) === normalize(right)
  );
}

function normalize(value) {
  return path.win32
    .normalize(value.replace(/^\\\\\?\\/, ""))
    .replace(/\\+$/, "")
    .toLowerCase();
}

function within(root, candidate) {
  return normalize(candidate).startsWith(`${normalize(root)}\\`);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function parseArguments() {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === "--help") return null;
  const flags = [
    "--endpoint",
    "--expected-id",
    "--root",
    "--runtime",
    "--output",
    "--owner",
    "--home",
  ];
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    requireCondition(flags.includes(argv[index]), `Unknown argument: ${argv[index]}`);
    requireCondition(
      argv[index + 1] && values[argv[index]] === undefined,
      `Missing/duplicate ${argv[index]}`,
    );
    values[argv[index]] = argv[index + 1];
  }
  for (const flag of flags.filter((name) => name !== "--home"))
    requireCondition(values[flag], `Missing ${flag}`);
  const home = values["--home"] ?? process.env.PASEO_HOME;
  requireCondition(home, "Supply the owned daemon home with --home or PASEO_HOME");
  requireCondition(["A", "B"].includes(values["--expected-id"]), "Expected id must be A or B");
  requireCondition(/^[A-Za-z0-9][A-Za-z0-9._-]{5,79}$/.test(values["--owner"]), "Unsafe owner id");
  return {
    endpoint: values["--endpoint"],
    id: values["--expected-id"],
    root: values["--root"],
    runtime: values["--runtime"],
    output: values["--output"],
    owner: values["--owner"],
    home,
  };
}

async function readJson(file) {
  const stat = await fs.lstat(file);
  requireCondition(stat.isFile() && !stat.isSymbolicLink(), `Expected ordinary JSON file: ${file}`);
  return JSON.parse(await fs.readFile(file, "utf8"));
}

async function assertOwned(directory, owner) {
  const stat = await fs.lstat(directory);
  requireCondition(
    stat.isDirectory() && !stat.isSymbolicLink(),
    `Expected ordinary owned directory: ${directory}`,
  );
  const marker = await readJson(path.join(directory, OWNER_FILE));
  requireCondition(
    marker.schema === 1 &&
      marker.kind === "paseo-windows-btrfs-experiment-root" &&
      marker.owner === owner,
    `Ownership differs: ${directory}`,
  );
}

async function assertFresh(file) {
  try {
    await fs.lstat(file);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw new Error(`Evidence already exists: ${file}`);
}

function validatePaths(input) {
  requireCondition(
    process.platform === "win32" && process.arch === "x64",
    "This probe runs only in the Windows x64 lab guest",
  );
  for (const value of [input.root, input.runtime, input.output, input.home])
    requireCondition(
      path.win32.isAbsolute(value) && /^[A-Za-z]:\\/.test(value),
      "Absolute local Windows paths are required",
    );
  for (const value of [input.runtime, input.output, input.home])
    requireCondition(
      within(LAB_ROOT, value),
      "Runtime, home and evidence must stay in C:\\PaseoNamespaceLab",
    );
  requireCondition(
    !samePath(input.root, input.home) &&
      !within(input.root, input.home) &&
      !within(input.root, input.output),
    "Daemon state and evidence must be outside the mapped project",
  );
  const endpoint = new URL(input.endpoint);
  requireCondition(
    endpoint.protocol === "ws:" &&
      endpoint.hostname === "127.0.0.1" &&
      endpoint.pathname === "/ws" &&
      !endpoint.username &&
      !endpoint.password &&
      !endpoint.search &&
      !endpoint.hash,
    "Use a plain 127.0.0.1 WebSocket endpoint with /ws",
  );
  requireCondition(
    Number(endpoint.port) > 1024 && Number(endpoint.port) !== 6767,
    "A dedicated non-production daemon port is required",
  );
  return endpoint;
}

function assertGuestMarker(guest) {
  requireCondition(
    guest.vmId === VM_ID &&
      guest.schema === 1 &&
      guest.kind === "paseo-windows-namespace-guest" &&
      guest.owner === GUEST_OWNER &&
      guest.originVmId === "e40cf8df-bf6e-4175-b674-6a46e9bdc309" &&
      guest.sourceCheckpointId === "209d5023-b8af-4b05-b32f-9e7e5910a9c5" &&
      guest.computerName === "PASEO-SNAPLAB" &&
      guest.hostDriversAllowed === false &&
      guest.physicalDisksAllowed === false &&
      guest.hostFolderSharesAllowed === false,
    "Guest lab marker differs",
  );
}

async function validateGuest(input) {
  const endpoint = validatePaths(input);
  const guest = await readJson(path.join(LAB_ROOT, "owner.json"));
  assertGuestMarker(guest);
  const powershell = path.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const queried = await exec(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-CimInstance Win32_ComputerSystem | Select-Object Manufacturer,Model,Name | ConvertTo-Json -Compress",
    ],
    { windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 },
  );
  const machine = JSON.parse(queried.stdout.trim());
  requireCondition(
    machine.Manufacturer === "Microsoft Corporation" &&
      machine.Model === "Virtual Machine" &&
      machine.Name === guest.computerName,
    "Probe requires the Hyper-V lab guest",
  );
  await assertOwned(input.root, input.owner);
  await assertOwned(input.home, input.owner);
  await assertOwned(path.dirname(input.output), input.owner);
  await assertFresh(input.output);
  const fixture = await readJson(path.join(input.root, FIXTURE_FILE));
  requireCondition(
    fixture.schema === 1 &&
      fixture.kind === "paseo-windows-btrfs-namespace-fixture" &&
      fixture.owner === input.owner &&
      samePath(fixture.canonicalRoot, input.root),
    "Owned canonical fixture differs",
  );
  const git = await fs.lstat(path.join(input.root, ".git"));
  requireCondition(
    git.isDirectory() && !git.isSymbolicLink(),
    "Fixture needs private ordinary Git metadata before snapshotting",
  );
  const gitConfig = await fs.readFile(path.join(input.root, ".git", "config"), "utf8");
  requireCondition(
    !/^\s*\[\s*remote\s/m.test(gitConfig),
    "The proof fixture must have no Git remotes",
  );
  const lock = await readJson(path.join(input.home, "paseo.pid"));
  requireCondition(
    Number.isInteger(lock.pid) && lock.pid > 0 && lock.listen === `127.0.0.1:${endpoint.port}`,
    "Owned daemon pid lock does not match the selected endpoint",
  );
  const credential = (await fs.readFile(path.join(input.home, "local-credential"), "utf8")).trim();
  requireCondition(
    /^[A-Za-z0-9_-]{43}$/.test(credential),
    "Owned daemon local credential is unavailable",
  );
  return { machine, lock, credential, vmId: guest.vmId, guestOwner: guest.owner };
}

async function verifyRuntime(runtime) {
  const manifest = await readJson(path.join(runtime, "runtime-manifest.json"));
  requireCondition(
    manifest.schema === 1 &&
      manifest.kind === "paseo-windows-btrfs-current-checkout-runtime" &&
      manifest.platform === "win32" &&
      manifest.arch === "x64",
    "Use the current-checkout Windows runtime pack",
  );
  const required = [manifest.entrypoint, manifest.sdkPath, manifest.clientPath];
  const workerSuffix = "/node-pty/lib/worker/conoutSocketWorker.js";
  requireCondition(
    manifest.files.some((entry) => entry.path.endsWith(workerSuffix)),
    "Runtime is missing the Windows ConPTY output worker",
  );
  const selected = manifest.files.filter(
    (entry) =>
      required.includes(entry.path) ||
      entry.path.endsWith(workerSuffix) ||
      /\/prebuilds\/win32-x64\//i.test(entry.path),
  );
  for (const requiredPath of required)
    requireCondition(
      selected.some((entry) => entry.path === requiredPath),
      `Missing runtime manifest entry: ${requiredPath}`,
    );
  for (const entry of selected) {
    requireCondition(
      !path.win32.isAbsolute(entry.path) && !entry.path.split(/[\\/]/).includes(".."),
      "Runtime manifest path escaped runtime",
    );
    requireCondition(
      sha256(await fs.readFile(path.join(runtime, entry.path))) === entry.sha256,
      `Runtime bytes differ: ${entry.path}`,
    );
  }
  return manifest;
}

function terminalScript(input, token, proofPath, childFile) {
  const childSource = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const root = process.argv[1];
const req = createRequire(path.join(root, "package.json"));
const reference = JSON.parse(fs.readFileSync(path.join(root, "absolute-reference.json"), "utf8"));
console.log(JSON.stringify({ platform: process.platform, pid: process.pid, cwd: process.cwd(), marker: fs.readFileSync(path.join(root, "workspace-marker.txt"), "utf8").trim(), absoluteMarker: fs.readFileSync(reference.markerPath, "utf8").trim(), realpath: fs.realpathSync.native(root), resolved: req.resolve("fixture-lib"), module: req("fixture-lib") }));
`;
  return `const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");
const root = ${JSON.stringify(input.root)};
const token = ${JSON.stringify(token)};
const req = createRequire(path.join(root, "package.json"));
const reference = JSON.parse(fs.readFileSync(path.join(root, "absolute-reference.json"), "utf8"));
function run(command,args) {
  const result = cp.spawnSync(command,args,{cwd:root,encoding:"utf8",windowsHide:true,timeout:15000,maxBuffer:1048576});
  if(result.error || result.status !== 0) throw new Error(result.error?.message || result.stderr || "Child failed");
  return result.stdout.trim();
}
const proof = { token, platform:process.platform, pid:process.pid, parentPid:process.ppid, executable:process.execPath, cwd:process.cwd(), marker:fs.readFileSync(path.join(root,"workspace-marker.txt"),"utf8").trim(), absoluteMarker:fs.readFileSync(reference.markerPath,"utf8").trim(), realpath:fs.realpathSync.native(root), resolved:req.resolve("fixture-lib"), module:req("fixture-lib"), gitRoot:run("git",["-C",root,"rev-parse","--show-toplevel"]), gitDirectory:run("git",["-C",root,"rev-parse","--absolute-git-dir"]), head:run("git",["-C",root,"rev-parse","HEAD"]), child:JSON.parse(run(process.execPath,["--input-type=commonjs","-e",${JSON.stringify(childSource)},root])) };
fs.writeFileSync(path.join(root,${JSON.stringify(childFile)}),token+"\\n",{flag:"wx"});
const bytes=JSON.stringify(proof);
fs.writeFileSync(${JSON.stringify(proofPath)},bytes+"\\n",{flag:"wx"});
console.log(token+" "+crypto.createHash("sha256").update(bytes).digest("hex"));
setTimeout(()=>process.exit(0),90000);
`;
}

function verifyView(view, input) {
  requireCondition(
    view.platform === "win32" &&
      samePath(view.cwd, input.root) &&
      samePath(view.realpath, input.root),
    "Managed native Node cwd/realpath escaped the canonical path",
  );
  requireCondition(
    view.marker === input.id && view.absoluteMarker === input.id && view.module.marker === input.id,
    "Managed native Node saw another workspace marker",
  );
  requireCondition(
    within(input.root, view.resolved) && within(input.root, view.module.loadedFrom),
    "Managed module resolution escaped canonical project",
  );
  requireCondition(
    samePath(view.module.markerPath, path.join(input.root, "workspace-marker.txt")),
    "Stored absolute module reference changed",
  );
}

async function cleanupProbe(client, input, report, workspaceId, terminalId) {
  let failure;
  report.cleanup = {};
  if (terminalId) {
    try {
      const killed = await client.killTerminal(terminalId);
      requireCondition(killed.success, "Managed terminal kill failed");
      const remaining = await client.listTerminals(input.root, undefined, { workspaceId });
      requireCondition(
        !remaining.terminals.some((terminal) => terminal.id === terminalId),
        "Killed proof terminal remains listed",
      );
      report.cleanup.terminalKilled = true;
    } catch (error) {
      report.cleanup.terminalError = error.message;
      failure = error;
    }
  }
  if (workspaceId) {
    try {
      const archived = await client.archiveWorkspace(workspaceId);
      requireCondition(
        !archived.error && archived.archivedAt,
        `Workspace archive failed: ${archived.error}`,
      );
      report.cleanup.workspaceArchived = true;
      const marker = await client.readFile(input.root, "workspace-marker.txt");
      requireCondition(
        Buffer.from(marker.bytes).toString("utf8").trim() === input.id,
        "Archive removed or changed the externally managed snapshot backing",
      );
      report.cleanup.externalBackingPreserved = true;
    } catch (error) {
      report.cleanup.workspaceError = error.message;
      failure ??= error;
    }
  }
  return failure;
}

async function runProbe(input, guest, manifest, report) {
  const sdkPath = path.join(
    input.runtime,
    "node_modules",
    "@getpaseo",
    "client",
    "dist",
    "daemon-client.js",
  );
  const { DaemonClient } = await import(pathToFileURL(sdkPath).href);
  const client = new DaemonClient({
    url: input.endpoint,
    clientId: `btrfs-proof-${input.id}-${randomUUID()}`,
    clientType: "cli",
    appVersion: manifest.source.sdkVersion,
    localCredential: () => guest.credential,
    reconnect: { enabled: false },
    connectTimeoutMs: 15_000,
  });
  let workspaceId;
  let terminalId;
  let failure;
  try {
    await client.connect();
    const info = client.getLastServerInfoMessage();
    requireCondition(
      info &&
        info.version === manifest.source.serverVersion &&
        info.serverId === guest.lock.serverId,
      "Owned daemon handshake/version differs from its pid lock and packaged runtime",
    );
    report.server = {
      serverId: info.serverId,
      version: info.version,
      pid: guest.lock.pid,
      home: input.home,
      endpoint: input.endpoint,
    };
    const marker = await client.readFile(input.root, "workspace-marker.txt");
    requireCondition(
      Buffer.from(marker.bytes).toString("utf8").trim() === input.id,
      "Daemon SDK read saw another workspace",
    );
    const created = await client.createWorkspace({
      source: { kind: "directory", path: input.root },
      title: `Btrfs namespace ${input.id}`,
      idempotencyKey: `btrfs-${input.owner}-${input.id}-${report.runId}`,
    });
    requireCondition(
      !created.error && created.workspace,
      `Directory workspace failed: ${created.error}`,
    );
    workspaceId = created.workspace.id;
    report.workspace = created.workspace;
    requireCondition(
      samePath(created.workspace.workspaceDirectory, input.root) &&
        created.workspace.workspaceKind !== "worktree",
      "Paseo created a new worktree or changed the workspace path",
    );
    requireCondition(!created.setupTerminalId, "The fixture unexpectedly started a setup terminal");
    const fileName = `paseo-sdk-${input.id}-${report.runId}.txt`;
    const entry = await client.createFileEntry({
      cwd: input.root,
      parentPath: ".",
      name: fileName,
      kind: "file",
    });
    requireCondition(entry.success && !entry.error, `SDK file creation failed: ${entry.error}`);
    const empty = await client.readFile(input.root, fileName);
    const content = `SDK_${input.id}_${report.runId}\n`;
    const write = await client.writeFile({
      cwd: input.root,
      path: fileName,
      content,
      expectedModifiedAt: empty.modifiedAt,
      ...(empty.revision ? { expectedRevision: empty.revision } : {}),
    });
    requireCondition(write.status === "written", `SDK file write failed: ${JSON.stringify(write)}`);
    const readBack = await client.readFile(input.root, fileName);
    requireCondition(
      Buffer.from(readBack.bytes).toString("utf8") === content,
      "SDK write/read bytes differ",
    );
    report.files = { marker: input.id, path: fileName, sha256: sha256(readBack.bytes), write };
    const status = await client.getCheckoutStatus(input.root);
    requireCondition(
      !status.error && status.isGit && status.isDirty && samePath(status.repoRoot, input.root),
      "SDK Git status did not see the canonical private checkout and its write",
    );
    requireCondition(!status.hasRemote, "Fixture unexpectedly has a remote");
    report.git = status;

    const token = `PASEO_NAMESPACE_${input.id}_${randomUUID().replaceAll("-", "")}`;
    const scriptPath = `${input.output}.terminal.cjs`;
    const proofPath = `${input.output}.terminal-proof.json`;
    await assertFresh(proofPath);
    const childFile = `paseo-terminal-${input.id}-${report.runId}.txt`;
    await fs.writeFile(scriptPath, terminalScript(input, token, proofPath, childFile), {
      flag: "wx",
    });
    const terminal = await client.createTerminal(
      input.root,
      `Namespace proof ${input.id}`,
      undefined,
      { workspaceId, command: process.execPath, args: [scriptPath], size: { rows: 50, cols: 200 } },
    );
    requireCondition(
      !terminal.error && terminal.terminal,
      `Managed ConPTY terminal failed: ${terminal.error}`,
    );
    terminalId = terminal.terminal.id;
    report.terminal = terminal.terminal;
    const deadline = Date.now() + 30_000;
    let capture;
    while (Date.now() < deadline) {
      capture = await client.captureTerminal(terminalId, { stripAnsi: true });
      if (capture.lines.some((line) => line.includes(token))) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    report.capture = capture;
    requireCondition(
      capture.lines.some((line) => line.includes(token)),
      "Managed terminal did not print its native proof before timeout",
    );
    const proof = await readJson(proofPath);
    requireCondition(
      proof.token === token && capture.lines.join("\n").includes(sha256(JSON.stringify(proof))),
      "Managed terminal capture does not authenticate its proof file",
    );
    verifyView(proof, input);
    verifyView(proof.child, input);
    requireCondition(
      proof.pid !== proof.child.pid &&
        samePath(proof.executable, process.execPath) &&
        samePath(proof.gitRoot, input.root) &&
        samePath(proof.gitDirectory, path.join(input.root, ".git")),
      "Managed terminal child/Git paths differ",
    );
    requireCondition(/^[a-f0-9]{40,64}$/.test(proof.head), "Managed terminal Git HEAD unavailable");
    const childWrite = await client.readFile(input.root, childFile);
    requireCondition(
      Buffer.from(childWrite.bytes).toString("utf8") === `${token}\n`,
      "Paseo SDK did not see the managed native terminal write",
    );
    report.terminalProof = proof;
    report.terminalWrite = { path: childFile, sha256: sha256(childWrite.bytes) };
    report.checks = {
      sdkReadWrite: true,
      sdkGit: true,
      managedConptyNode: true,
      descendantNamespace: true,
      unchangedCanonicalPaths: true,
    };
  } catch (error) {
    failure = error;
  } finally {
    const cleanupFailure = await cleanupProbe(client, input, report, workspaceId, terminalId);
    failure ??= cleanupFailure;
    await client.close();
  }
  if (failure) throw failure;
}

async function main() {
  const input = parseArguments();
  if (!input) {
    process.stdout.write(
      "Usage: node paseo-probe.mjs --endpoint ws://127.0.0.1:<port>/ws --expected-id A|B --root P:\\project --runtime C:\\PaseoNamespaceLab\\... --output C:\\PaseoNamespaceLab\\...\\fresh.json --owner <id> --home C:\\PaseoNamespaceLab\\...\nRun once per independently launched mapped daemon. No agent provider is started.\n",
    );
    return;
  }
  const guest = await validateGuest(input);
  const manifest = await verifyRuntime(input.runtime);
  const report = {
    schema: 1,
    kind: "paseo-windows-btrfs-mapped-daemon-proof",
    owner: input.owner,
    id: input.id,
    canonicalRoot: input.root,
    runId: randomUUID(),
    machine: guest.machine,
    vmId: guest.vmId,
    guestOwner: guest.guestOwner,
    runtime: {
      source: manifest.source,
      manifestSha256: sha256(await fs.readFile(path.join(input.runtime, "runtime-manifest.json"))),
    },
    startedAtUtc: new Date().toISOString(),
    status: "running",
  };
  const descriptor = await fs.open(input.output, "wx");
  try {
    await runProbe(input, guest, manifest, report);
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.error = error.stack ?? String(error);
    process.exitCode = 1;
  } finally {
    report.finishedAtUtc = new Date().toISOString();
    await descriptor.writeFile(`${JSON.stringify(report, null, 2)}\n`);
    await descriptor.sync();
    await descriptor.close();
  }
  process.stdout.write(
    `${JSON.stringify({ output: input.output, status: report.status, id: input.id, server: report.server, error: report.error })}\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});

import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ARTIFACTS = path.join(REPO, "artifacts", "windows-btrfs-workspaces");
const MAX_BYTES = 3 * 1024 ** 3;
const MAX_FILES = 100_000;
const exec = promisify(execFile);

function requireCondition(value, message) {
  if (!value) throw new Error(message);
}

function normalize(value) {
  return value.replaceAll("\\", "/");
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function assertRuntimePath(relative) {
  const personalNames = new Set([
    ".paseo",
    ".ssh",
    ".aws",
    ".azure",
    ".npmrc",
    ".netrc",
    ".gitconfig",
    "local-credential",
    "paseo.pid",
  ]);
  for (const segment of relative.toLowerCase().split("/")) {
    requireCondition(
      !personalNames.has(segment),
      `Personal state is not a runtime input: ${relative}`,
    );
    requireCondition(
      !segment.startsWith(".env") || segment === ".env.example",
      `Environment state is not a runtime input: ${relative}`,
    );
  }
}

function replaceOnce(source, before, after) {
  requireCondition(source.split(before).length === 2, `Trace template changed: ${before}`);
  return source.replace(before, after);
}

async function gitRevision() {
  const dotgit = path.join(REPO, ".git");
  const metadata = await fs.stat(dotgit);
  let directory = dotgit;
  if (metadata.isFile()) {
    const link = (await fs.readFile(dotgit, "utf8")).trim();
    requireCondition(link.startsWith("gitdir: "), "Invalid worktree Git metadata");
    directory = path.resolve(REPO, link.slice(8));
  }
  const head = (await fs.readFile(path.join(directory, "HEAD"), "utf8")).trim();
  if (/^[a-f0-9]{40,64}$/.test(head)) return { commit: head, ref: null };
  requireCondition(/^ref: refs\/[A-Za-z0-9/._-]+$/.test(head), "Invalid Git HEAD");
  const ref = head.slice(5);
  let common = directory;
  try {
    common = path.resolve(
      directory,
      (await fs.readFile(path.join(directory, "commondir"), "utf8")).trim(),
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let commit;
  try {
    commit = (await fs.readFile(path.join(common, ref), "utf8")).trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const packed = await fs.readFile(path.join(common, "packed-refs"), "utf8");
    commit = packed
      .split(/\r?\n/)
      .find((line) => line.endsWith(` ${ref}`))
      ?.split(" ")[0];
  }
  requireCondition(
    typeof commit === "string" && /^[a-f0-9]{40,64}$/.test(commit),
    "Git commit unavailable",
  );
  return { commit, ref };
}

async function collectNative(directory, files) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await collectNative(file, files);
    else {
      requireCondition(entry.isFile(), `Unexpected native resource link: ${file}`);
      if (!file.endsWith(".pdb")) files.add(normalize(path.relative(REPO, file)));
    }
  }
}

function parseOutput() {
  const argv = process.argv.slice(2);
  if (argv.length === 1 && argv[0] === "--help") {
    process.stdout.write(
      "Usage: node pack-runtime.mjs [--output <fresh directory under artifacts/windows-btrfs-workspaces>]\nUses existing built files. Runs only a bounded Node trace; no builds, downloads, or daemon launch.\n",
    );
    return null;
  }
  requireCondition(
    argv.length === 0 || (argv.length === 2 && argv[0] === "--output"),
    "Use --help for arguments",
  );
  requireCondition(
    process.platform === "win32" && process.arch === "x64",
    "Package on Windows x64 for the Windows x64 guest",
  );
  const output = path.resolve(argv[1] ?? path.join(ARTIFACTS, "runtime"));
  const relativeOutput = path.relative(ARTIFACTS, output);
  requireCondition(
    relativeOutput && !relativeOutput.startsWith("..") && !path.isAbsolute(relativeOutput),
    "Output must be a fresh descendant of the experiment artifact directory",
  );
  return output;
}

async function main() {
  const output = parseOutput();
  if (!output) return;
  await fs.mkdir(path.dirname(output), { recursive: true });
  requireCondition(
    (await fs.realpath(path.dirname(output))) === path.dirname(output),
    "Artifact parent cannot traverse a junction or symbolic link",
  );
  await fs.mkdir(output);
  await fs.writeFile(
    path.join(output, ".paseo-runtime-package.json"),
    `${JSON.stringify({ schema: 1, kind: "paseo-windows-btrfs-runtime-package", source: REPO })}\n`,
    { flag: "wx" },
  );

  const resolve = createRequire(path.join(REPO, "package.json"));
  const nftEntry = resolve.resolve("@vercel/nft");
  const { nodeFileTrace } = await import(pathToFileURL(nftEntry).href);
  const originalTrace = await fs.readFile(path.join(REPO, "scripts", "trace-daemon.mjs"), "utf8");
  let trace = replaceOnce(
    originalTrace,
    'from "@vercel/nft"',
    `from ${JSON.stringify(pathToFileURL(nftEntry).href)}`,
  );
  trace = replaceOnce(trace, 'path.resolve(import.meta.dirname, "..")', JSON.stringify(REPO));
  trace = replaceOnce(trace, 'loadNativeModule("pty")', 'loadNativeModule("conpty")');
  trace = replaceOnce(
    trace,
    "runtimeDependencies.get(path.relative(REPO_ROOT, file))",
    'runtimeDependencies.get(path.relative(REPO_ROOT, file).replaceAll("\\\\", "/"))',
  );
  trace = replaceOnce(
    trace,
    "const entries = [",
    'const entries = [\n  path.join(path.dirname(ptyLoader), "worker/conoutSocketWorker.js"),\n  "packages/client/dist/index.js",\n  "packages/client/dist/daemon-client.js",\n  "packages/client/dist/node/index.js",',
  );
  const traceCopy = path.join(output, "trace-daemon-windows.generated.mjs");
  await fs.writeFile(traceCopy, trace, { flag: "wx" });
  const traced = await exec(process.execPath, ["--max-old-space-size=1024", traceCopy], {
    cwd: REPO,
    env: { ...process.env, PASEO_TRACE_DESKTOP: "0", NODE_OPTIONS: "" },
    windowsHide: true,
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const inputFiles = new Set(traced.stdout.split(/\r?\n/).filter(Boolean).map(normalize));
  const sdkTrace = await nodeFileTrace(
    [
      "packages/client/dist/index.js",
      "packages/client/dist/daemon-client.js",
      "packages/client/dist/node/index.js",
    ],
    { base: REPO },
  );
  for (const file of sdkTrace.fileList) inputFiles.add(normalize(file));

  const terminalRequire = createRequire(
    path.join(REPO, "packages/server/dist/server/terminal/terminal.js"),
  );
  const nativeRoot = path.join(
    path.dirname(terminalRequire.resolve("node-pty/package.json")),
    "prebuilds",
    "win32-x64",
  );
  await collectNative(nativeRoot, inputFiles);
  const packages = [];
  for (const entry of await fs.readdir(path.join(REPO, "packages"), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const prefix = `packages/${entry.name}`;
    const manifest = JSON.parse(await fs.readFile(path.join(REPO, prefix, "package.json"), "utf8"));
    packages.push({
      prefix,
      target: `node_modules/${manifest.name}`,
      name: manifest.name,
      version: manifest.version,
    });
  }
  for (const pkg of packages) {
    if ([...inputFiles].some((file) => file.startsWith(`${pkg.prefix}/`)))
      inputFiles.add(`${pkg.prefix}/package.json`);
  }
  const files = [];
  const targets = new Set();
  let bytes = 0;
  for (const relative of [...inputFiles].sort()) {
    requireCondition(
      !relative.split("/").includes("..") && !path.isAbsolute(relative),
      `Trace escaped checkout: ${relative}`,
    );
    requireCondition(
      relative === "package.json" ||
        relative.startsWith("node_modules/") ||
        relative.startsWith("packages/"),
      `Unexpected runtime input: ${relative}`,
    );
    const from = path.join(REPO, relative);
    const stat = await fs.lstat(from);
    if (stat.isDirectory()) continue;
    if (stat.isSymbolicLink()) {
      const real = normalize(path.relative(REPO, await fs.realpath(from)));
      requireCondition(
        packages.some((pkg) => real === pkg.prefix && relative === pkg.target),
        `Unsupported runtime link: ${relative}`,
      );
      continue;
    }
    requireCondition(stat.isFile(), `Unexpected traced non-file: ${relative}`);
    assertRuntimePath(relative);
    const pkg = packages.find((candidate) => relative.startsWith(`${candidate.prefix}/`));
    const target = pkg ? `${pkg.target}${relative.slice(pkg.prefix.length)}` : relative;
    requireCondition(!target.startsWith("packages/"), `Unmapped runtime file: ${relative}`);
    requireCondition(
      !targets.has(target.toLowerCase()),
      `Duplicate runtime destination: ${target}`,
    );
    targets.add(target.toLowerCase());
    bytes += stat.size;
    requireCondition(
      bytes <= MAX_BYTES && files.length < MAX_FILES,
      "Runtime exceeded the 3 GiB / 100,000 file packaging bound",
    );
    files.push({ from: relative, path: target, bytes: stat.size });
  }

  const entrypoint = "node_modules/@getpaseo/server/dist/scripts/supervisor-entrypoint.js";
  const sdkPath = "node_modules/@getpaseo/client/dist/index.js";
  const clientPath = "node_modules/@getpaseo/client/dist/daemon-client.js";
  for (const required of [entrypoint, sdkPath, clientPath])
    requireCondition(targets.has(required.toLowerCase()), `Missing runtime entry: ${required}`);
  for (const suffix of [
    "/conpty.node",
    "/conpty_console_list.node",
    "/conpty/ConPTY.dll",
    "/conpty/OpenConsole.exe",
    "/node-pty/lib/worker/conoutSocketWorker.js",
  ]) {
    requireCondition(
      files.some((file) => file.path.toLowerCase().endsWith(suffix.toLowerCase())),
      `Missing Windows x64 terminal resource: ${suffix}`,
    );
  }
  for (const file of files) {
    const target = path.join(output, file.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(path.join(REPO, file.from), target, constants.COPYFILE_EXCL);
    file.sha256 = sha256(await fs.readFile(target));
  }
  const serverPackage = packages.find((pkg) => pkg.name === "@getpaseo/server");
  const clientPackage = packages.find((pkg) => pkg.name === "@getpaseo/client");
  const manifest = {
    schema: 1,
    kind: "paseo-windows-btrfs-current-checkout-runtime",
    createdAtUtc: new Date().toISOString(),
    source: {
      repo: REPO,
      ...(await gitRevision()),
      serverVersion: serverPackage.version,
      sdkVersion: clientPackage.version,
      qualification:
        "Existing dist output; source commit is provenance, file hashes identify the exact tested build including uncommitted changes.",
    },
    platform: "win32",
    arch: "x64",
    nodeVersion: process.version,
    entrypoint,
    sdkPath,
    clientPath,
    count: files.length,
    bytes,
    trace: {
      sourceSha256: sha256(originalTrace),
      generatedSha256: sha256(trace),
      warnings: traced.stderr.split(/\r?\n/).filter(Boolean),
      sdkWarnings: [...sdkTrace.warnings].map((warning) => warning.message ?? String(warning)),
    },
    packages: packages.filter((pkg) =>
      files.some((file) => file.from.startsWith(`${pkg.prefix}/`)),
    ),
    files,
  };
  await fs.writeFile(
    path.join(output, "runtime-manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    { flag: "wx" },
  );
  process.stdout.write(
    `${JSON.stringify({ output, commit: manifest.source.commit, version: serverPackage.version, files: files.length, bytes, warnings: manifest.trace.warnings, sdkWarnings: manifest.trace.sdkWarnings })}\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});

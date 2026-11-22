import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const OWNER_FILE = ".paseo-windows-btrfs-owner.json";
const FIXTURE_FILE = ".paseo-windows-btrfs-fixture.json";
const OWNER_KIND = "paseo-windows-btrfs-experiment-root";

function requireCondition(value, message) {
  if (!value) throw new Error(message);
}

function parseArguments(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    requireCondition(["--root", "--owner"].includes(name), `Unknown argument: ${name}`);
    requireCondition(argv[index + 1] && result[name] === undefined, `Missing/duplicate ${name}`);
    result[name] = argv[index + 1];
  }
  requireCondition(
    result["--root"] && result["--owner"],
    "Use --root <owned empty directory> --owner <id>",
  );
  return { root: result["--root"], owner: result["--owner"] };
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function writeNew(file, value) {
  const descriptor = fs.openSync(file, "wx");
  try {
    fs.writeFileSync(descriptor, value);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function assertPlainDirectory(directory) {
  const stat = fs.lstatSync(directory);
  requireCondition(
    stat.isDirectory() && !stat.isSymbolicLink(),
    `Expected ordinary directory: ${directory}`,
  );
}

function createFixture(input) {
  requireCondition(process.platform === "win32", "This fixture runs only in the Windows lab guest");
  requireCondition(path.win32.isAbsolute(input.root), "An absolute Windows root is required");
  requireCondition(/^[A-Za-z0-9][A-Za-z0-9._-]{5,79}$/.test(input.owner), "Invalid owner id");
  const root = path.win32.normalize(input.root).replace(/\\+$/, "");
  requireCondition(
    root.length > path.win32.parse(root).root.length,
    "A drive root cannot be the fixture root",
  );
  requireCondition(
    !/[%!^&|<>"\r\n]/.test(root + process.execPath),
    "Fixture paths contain unsupported CMD metacharacters",
  );
  assertPlainDirectory(root);
  const ownerPath = path.join(root, OWNER_FILE);
  requireCondition(!fs.lstatSync(ownerPath).isSymbolicLink(), "Ownership marker cannot be a link");
  const marker = JSON.parse(fs.readFileSync(ownerPath, "utf8"));
  requireCondition(
    marker.schema === 1 && marker.kind === OWNER_KIND && marker.owner === input.owner,
    "The external controller must create the matching ownership marker first",
  );
  requireCondition(
    fs.readdirSync(root).every((name) => name === OWNER_FILE),
    "Fixture root must contain only its ownership marker; partial fixtures are never replaced",
  );

  const nodeExe = process.execPath;
  const canonicalMarkerPath = path.join(root, "workspace-marker.txt");
  const store = path.join(root, "package-store", "fixture-lib");
  fs.mkdirSync(path.join(root, "package-store"));
  fs.mkdirSync(store);
  fs.mkdirSync(path.join(root, "node_modules"));

  const files = new Map([
    [
      "package.json",
      `${JSON.stringify({ name: "paseo-windows-namespace-fixture", private: true, type: "commonjs" }, null, 2)}\n`,
    ],
    ["workspace-marker.txt", "source\n"],
    ["watch-probe.txt", "baseline\n"],
    [
      "absolute-reference.json",
      `${JSON.stringify({ markerPath: canonicalMarkerPath }, null, 2)}\n`,
    ],
    [
      "package-store/fixture-lib/package.json",
      `${JSON.stringify({ name: "fixture-lib", version: "1.0.0", main: "index.cjs" }, null, 2)}\n`,
    ],
    [
      "package-store/fixture-lib/index.cjs",
      [
        'const fs = require("node:fs");',
        `const markerPath = ${JSON.stringify(canonicalMarkerPath)};`,
        'module.exports = { marker: fs.readFileSync(markerPath, "utf8").trim(), markerPath, loadedFrom: __filename };',
        "",
      ].join("\n"),
    ],
    [
      "launcher-target.cjs",
      [
        'const fs = require("node:fs");',
        `const markerPath = ${JSON.stringify(canonicalMarkerPath)};`,
        'console.log(JSON.stringify({ kind: "absolute-cmd-launcher", platform: process.platform, cwd: process.cwd(), marker: fs.readFileSync(markerPath, "utf8").trim(), markerPath, loadedFrom: __filename, executable: process.execPath }));',
        "",
      ].join("\n"),
    ],
    [
      "fixture-launcher.cmd",
      `@echo off\r\n"${nodeExe}" "${path.join(root, "launcher-target.cjs")}"\r\n`,
    ],
  ]);
  for (const [relative, content] of files) {
    writeNew(path.join(root, ...relative.split("/")), content);
  }

  const junction = path.join(root, "node_modules", "fixture-lib");
  fs.symlinkSync(store, junction, "junction");
  const storedTarget = fs.readlinkSync(junction);
  const manifest = {
    schema: 1,
    kind: "paseo-windows-btrfs-namespace-fixture",
    owner: input.owner,
    canonicalRoot: root,
    nodeExe,
    canonicalMarkerPath,
    mutableFiles: ["workspace-marker.txt", "watch-probe.txt"],
    files: [...files].map(([relative]) => ({
      relative,
      sha256: sha256(fs.readFileSync(path.join(root, ...relative.split("/")))),
    })),
    junction: {
      relative: "node_modules/fixture-lib",
      storedTarget,
      readlinkTextSha256: sha256(storedTarget),
    },
    qualification:
      "Synthetic Windows-only fixture. The controller snapshots it and changes only workspace-marker.txt to A or B. No package manager is run.",
  };
  writeNew(path.join(root, FIXTURE_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return {
    status: "created",
    root,
    owner: input.owner,
    manifestPath: path.join(root, FIXTURE_FILE),
    manifestSha256: sha256(fs.readFileSync(path.join(root, FIXTURE_FILE))),
    ...manifest,
  };
}

try {
  process.stdout.write(`${JSON.stringify(createFixture(parseArguments(process.argv.slice(2))))}\n`);
} catch (error) {
  process.stderr.write(
    `${JSON.stringify({
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    })}\n`,
  );
  process.exitCode = 1;
}

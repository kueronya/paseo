# Windows snapshot workspace experiment

The feature branch keeps the Windows namespace prototype under
`scripts/experiments/windows-btrfs-workspaces`. Workspace creation in the app still
uses the existing backend. Run this experiment in a disposable Hyper-V guest with
WinBtrfs already installed and an owned test volume.

The native namespace proof passes on NTFS. The combined WinBtrfs backend is blocked:
Bind Filter refuses a mapping when either endpoint is on WinBtrfs. Snapshot creation
itself succeeds. Keep this behind the experiment entry points.

## Observed support

The 2026-11-10 guest runs Windows build 26200, Bind Filter API 10.0.26100.3194,
WinBtrfs 1.10 and native Windows Node 24.22.2. The test account is elevated;
standard-user operation has not been established.

The [evidence manifest](qa-evidence/windows-snapshot-workspaces-2026-11-10/manifest.json)
indexes unmodified guest reports and output with SHA-256 hashes. Raw files use a
`.raw.txt` extension to preserve their bytes through repository formatting.

| Canonical path filesystem | Backing filesystem | Result                                                         |
| ------------------------- | ------------------ | -------------------------------------------------------------- |
| NTFS                      | NTFS               | Full concurrent A/B namespace and native compiler proof passed |
| NTFS                      | WinBtrfs           | Setup refused with `0x801F000F`                                |
| WinBtrfs                  | NTFS               | Setup refused with `0x801F000F`                                |
| WinBtrfs                  | WinBtrfs           | Distinct snapshots created; setup refused with `0x801F000F`    |

The NTFS proof preserves the original junction target and command-shim hashes,
resolves modules and realpaths at the canonical path, and keeps watcher events and
compiler outputs private. Outside processes continue to read the original source.
The rejected Btrfs mappings launch no child; their native reports verify empty jobs
and successful process cleanup. This is a compatibility result for the tested
driver/build combination, not a claim about every Windows filesystem.

The real Payload application has not been tested through a Btrfs namespace mapping:
setup fails before application launch. These proofs provide no combined-backend
startup, cleanup or storage benchmark.

The current-checkout Paseo 0.15.4 daemon and SDK pass the NTFS integration proof.
Two independent daemon homes and ports use the same canonical project path. File
and Git operations, managed ConPTY Node processes and their descendants all see
their own clone. Terminal writes stay in the matching backing directory. Terminal
cleanup, workspace archive, daemon shutdown and empty-job verification succeed;
the original source remains unchanged.

## Why paths need isolation

A filesystem snapshot shares unchanged data, but a new directory changes the
project's absolute path. Windows package installations can contain absolute
junction targets and command shims. Copying those unchanged can send a clone back
to the original project. The experiment tests whether native Windows tools can
use the original path while their process tree sees a different backing snapshot.

The launcher follows Microsoft's application-silo job and Bind Filter approach
in [hcsshim](https://github.com/microsoft/hcsshim/blob/main/internal/jobobject/jobobject.go).
Its mapping belongs to a nonzero job handle. There is no system-wide binding.
The snapshot provides storage isolation; the process-scoped mapping preserves the
project path. This is not a security sandbox.

## Run the proof

Build the user-mode helper on Windows x64:

```powershell
& ./scripts/experiments/windows-btrfs-workspaces/build.ps1
```

The controller requires the disposable lab's ownership marker and rejects host
execution. It retains fixtures and reports for inspection. Use a fresh run id and
artifact directory for every attempt. Test the NTFS copy control before testing
Btrfs snapshots; this distinguishes namespace failures from snapshot failures.

Stage the helper, `BtrfsNative.cs`, `BuildProbe.cs`, `fixture.mjs`, `probe.mjs` and
the controllers in an owned guest artifact directory. Inside that guest, run:

```powershell
pwsh -NoProfile -File ./run-proof.ps1 -Mode NtfsCopy -RunId ntfs-01 -ArtifactDir C:\PaseoNamespaceLab\artifacts\proof-01
pwsh -NoProfile -File ./run-proof.ps1 -Mode BtrfsSnapshot -RunId btrfs-01 -ArtifactDir C:\PaseoNamespaceLab\artifacts\proof-01
pwsh -NoProfile -File ./run-volume-matrix.ps1 -RunId matrix-01 -ArtifactDir C:\PaseoNamespaceLab\artifacts\proof-01
```

These controllers are pinned to this disposable VM. The volume matrix reports
`unsupported` and exits nonzero when a filesystem combination is rejected. A failed
capability check and verified process cleanup are recorded independently.

The paired proof checks two simultaneous process trees at the same canonical
project path. It covers relative and absolute reads, native Node realpath,
absolute junction targets, command shims, descendants, watcher isolation and a
native C# compiler invocation. Immutable fixture hashes must stay unchanged. It
does not run a package manager or rewrite dependency metadata.

The optional current-checkout runtime pack and SDK probe exercise daemon file and
Git operations plus a managed ConPTY terminal. They use separate temporary daemon
homes and loopback ports. This first experiment uses one daemon per mapped process
tree; a single normal daemon serving several mapped workspaces needs a separate
worker boundary. In particular, file access, Git, watchers, scripts, provider
processes and the detached terminal worker must all use the correct workspace view.

Build the server stack before packaging its existing output:

```powershell
npm run build:server
node ./scripts/experiments/windows-btrfs-workspaces/pack-runtime.mjs --output ./artifacts/windows-btrfs-workspaces/runtime-test
```

After transferring and verifying that runtime in the guest, stage
`paseo-orchestrator.mjs` and `paseo-probe.mjs`. Invoke `run-paseo-proof.ps1` with a
passed core run id, a fresh run id, the owned artifact directory, runtime root and
its archive/manifest hashes. Use fresh core clones for each attempt: this stage
creates private Git metadata and test files in the retained clones.

## Lifetime and limits

The launcher enters the application silo before resolving the project working
directory. Children inherit the job. It waits for its command, stops any remaining
owned descendants, verifies that the job is empty, and only then removes the
mapping. Keep backing snapshots until this cleanup has succeeded. Retained external
reports record the native failure phase, HRESULT and cleanup outcome.

Already-running build brokers and tools launched outside the process tree need
separate validation. A filesystem snapshot also needs application coordination for
open SQLite databases and other mutable state. Successful path isolation alone
does not prove database consistency or production readiness.

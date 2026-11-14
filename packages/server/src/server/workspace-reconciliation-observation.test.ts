import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProjectCheckoutLitePayload } from "@getpaseo/protocol/messages";
import { afterEach, describe, expect, test } from "vitest";

import { createTestLogger } from "../test-utils/test-logger.js";
import { areEquivalentPaths } from "../utils/path.js";
import { deriveProjectKey } from "./project-key.js";
import {
  WorkspaceGitServiceImpl,
  type WorkspaceGitCheckoutIdentity,
} from "./workspace-git-service.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
  type PersistedWorkspaceRecord,
} from "./workspace-registry.js";
import {
  type ProjectRootWatch,
  type ProjectUpdate,
  type ReconciliationClock,
  type ReconciliationTimer,
  WorkspaceReconciliationService,
} from "./workspace-reconciliation-service.js";

const TIMESTAMP = "2026-07-15T00:00:00.000Z";
const DEBOUNCE_MS = 10;
const RESCAN_INTERVAL_MS = 50;
const cleanupPaths: string[] = [];

afterEach(() => {
  for (const target of cleanupPaths.splice(0)) rmSync(target, { recursive: true, force: true });
});

interface ProjectSpec {
  id: string;
  root: string;
  workspaces?: Array<{ id: string; cwd: string }>;
  archived?: boolean;
}

interface Gate {
  started: Promise<void>;
  release(): void;
}

function createGate(): Gate & { arrive(): Promise<void> } {
  let markStarted!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  return { started, release, arrive: async () => (markStarted(), released) };
}

class ObservedProjectRegistry extends FileBackedProjectRegistry {
  private nextRead: ReturnType<typeof createGate> | null = null;

  holdNextRead(): Gate {
    return (this.nextRead = createGate());
  }

  override async list() {
    if (this.nextRead) {
      const pending = this.nextRead;
      this.nextRead = null;
      await pending.arrive();
    }
    return super.list();
  }
}

class ObservedWorkspaceRegistry extends FileBackedWorkspaceRegistry {
  private nextRead: ReturnType<typeof createGate> | null = null;
  private nextError: Error | null = null;

  holdNextRead(): Gate {
    return (this.nextRead = createGate());
  }

  failNextRead(error: Error): void {
    this.nextError = error;
  }

  override async listActive() {
    if (this.nextRead) {
      const pending = this.nextRead;
      this.nextRead = null;
      await pending.arrive();
    }
    if (this.nextError) {
      const error = this.nextError;
      this.nextError = null;
      throw error;
    }
    return super.listActive();
  }
}

interface TestTimer extends ReconciliationTimer {
  callback: () => void | Promise<void>;
  dueAt: number;
  intervalMs: number | null;
}

class TestClock implements ReconciliationClock {
  private now = 0;
  private readonly timers = new Set<TestTimer>();

  get pendingCount(): number {
    return this.timers.size;
  }

  setTimeout(callback: () => void | Promise<void>, delayMs: number): TestTimer {
    return this.add(callback, delayMs, null);
  }

  clearTimeout(timer: TestTimer): void {
    this.timers.delete(timer);
  }

  setInterval(callback: () => void | Promise<void>, delayMs: number): TestTimer {
    return this.add(callback, delayMs, delayMs);
  }

  clearInterval(timer: TestTimer): void {
    this.timers.delete(timer);
  }

  async advanceBy(elapsedMs: number): Promise<void> {
    const target = this.now + elapsedMs;
    for (;;) {
      const next = [...this.timers]
        .filter((timer) => timer.dueAt <= target)
        .sort((left, right) => left.dueAt - right.dueAt)[0];
      if (!next) break;
      this.now = next.dueAt;
      if (next.intervalMs === null) this.timers.delete(next);
      else next.dueAt += next.intervalMs;
      await next.callback();
    }
    this.now = target;
  }

  private add(
    callback: () => void | Promise<void>,
    delayMs: number,
    intervalMs: number | null,
  ): TestTimer {
    const timer = { callback, dueAt: this.now + delayMs, intervalMs, unref: () => undefined };
    this.timers.add(timer);
    return timer;
  }
}

interface RootWatch {
  rootPath: string;
  onChange: (event: string, filename: string | Buffer | null) => void;
  onError: (error: Error) => void;
  closed: boolean;
}

/** One public behavioral seam for the complete observed-placement lifecycle. */
class ObservedPlacements {
  private readonly home = mkdtempSync(path.join(tmpdir(), "observed-placement-"));
  private readonly projects: ObservedProjectRegistry;
  private readonly workspaces: ObservedWorkspaceRegistry;
  private readonly clock = new TestClock();
  private readonly watches: RootWatch[] = [];
  private readonly checkoutByCwd = new Map<string, ProjectCheckoutLitePayload>();
  private readonly rootByProjectId = new Map<string, string>();
  private readonly failedWatchRoots = new Set<string>();
  private readonly projectEvents: ProjectUpdate[] = [];
  private readonly workspaceEvents: string[][] = [];
  private readonly workspaceEventWaiters: Array<() => void> = [];
  private readonly lifecycleEvents: string[] = [];
  private readonly service: WorkspaceReconciliationService;
  private started = false;
  private checkoutReadCount = 0;
  private readonly checkoutReadPaths: string[] = [];

  constructor(
    private readonly specs: ProjectSpec[],
    private readonly identityReader?: (cwd: string) => Promise<WorkspaceGitCheckoutIdentity>,
  ) {
    cleanupPaths.push(this.home);
    const logger = createTestLogger();
    this.projects = new ObservedProjectRegistry(path.join(this.home, "projects.json"), logger);
    this.workspaces = new ObservedWorkspaceRegistry(
      path.join(this.home, "workspaces.json"),
      logger,
    );
    const watchProjectRoot: ProjectRootWatch = (rootPath, _options, onChange, onError) => {
      if (this.failedWatchRoots.delete(rootPath)) throw new Error("root unavailable");
      const watch = { rootPath, onChange, onError, closed: false };
      this.watches.push(watch);
      this.lifecycleEvents.push(`watch installed:${path.relative(this.home, rootPath)}`);
      return { close: () => (watch.closed = true) };
    };
    this.service = new WorkspaceReconciliationService({
      projectRegistry: this.projects,
      workspaceRegistry: this.workspaces,
      workspaceGitService: { getCheckoutIdentity: async (cwd) => this.readCheckout(cwd) },
      logger,
      watchProjectRoot,
      clock: this.clock,
      debounceMs: DEBOUNCE_MS,
      rescanIntervalMs: RESCAN_INTERVAL_MS,
      onProjectUpdate: (update) => {
        this.projectEvents.push(update);
        this.lifecycleEvents.push(
          update.kind === "upsert"
            ? `project published:upsert:${update.project.projectId}`
            : `project published:remove:${update.projectId}`,
        );
      },
      onWorkspacesChanged: async (workspaceIds) => {
        this.workspaceEvents.push(workspaceIds);
        this.workspaceEventWaiters.shift()?.();
      },
    });
  }

  async start(): Promise<void> {
    if (!this.started) {
      for (const spec of this.specs) await this.seed(spec);
      this.started = true;
    }
    await this.service.start();
  }

  async add(spec: ProjectSpec): Promise<void> {
    await this.seed(spec);
    this.lifecycleEvents.push(`registry mutation resolved:${spec.id}`);
  }

  async archive(projectId: string): Promise<void> {
    await this.projects.archive(projectId, TIMESTAMP);
  }

  async remove(projectId: string): Promise<void> {
    await this.projects.remove(projectId);
  }

  failNextWatch(root: string): void {
    this.failedWatchRoots.add(this.absolute(root));
  }

  watcherFailed(root: string): void {
    this.activeWatch(root)?.onError(new Error("watch failed"));
  }

  change(root: string, filename: string | null): void {
    this.activeWatch(root)?.onChange("rename", filename);
  }

  makeProjectGit(projectId: string, branch = "main", mainProjectId?: string): void {
    const rootPath = this.rootByProjectId.get(projectId);
    if (!rootPath) throw new Error(`Unknown project: ${projectId}`);
    const mainRepoRoot = mainProjectId ? this.rootByProjectId.get(mainProjectId) : null;
    if (mainProjectId && !mainRepoRoot) throw new Error(`Unknown project: ${mainProjectId}`);
    this.checkoutByCwd.set(rootPath, {
      cwd: rootPath,
      isGit: true,
      currentBranch: branch,
      remoteUrl: null,
      worktreeRoot: rootPath,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: mainRepoRoot ?? null,
    });
  }

  failNextReconciliation(error: Error): void {
    this.workspaces.failNextRead(error);
  }

  holdNextRegistryRead(): Gate {
    return this.projects.holdNextRead();
  }

  holdNextReconciliation(): Gate {
    return this.workspaces.holdNextRead();
  }

  async advanceBy(elapsedMs: number): Promise<void> {
    await this.clock.advanceBy(elapsedMs);
  }

  dispose(): void {
    this.service.dispose();
  }

  watchedRoots(): string[] {
    return this.watches
      .filter((watch) => !watch.closed)
      .map((watch) => path.relative(this.home, watch.rootPath));
  }

  closedRoots(): string[] {
    return this.watches
      .filter((watch) => watch.closed)
      .map((watch) => path.relative(this.home, watch.rootPath));
  }

  async placement(workspaceId: string): Promise<PersistedWorkspaceRecord | null> {
    return this.workspaces.get(workspaceId);
  }

  async deleteWorkspaceDirectory(workspaceId: string): Promise<void> {
    const workspace = await this.workspaces.get(workspaceId);
    if (!workspace) throw new Error(`Unknown workspace: ${workspaceId}`);
    rmSync(workspace.cwd, { recursive: true, force: true });
  }

  get projectUpdates(): ProjectUpdate[] {
    return [...this.projectEvents];
  }

  get workspaceBatches(): string[][] {
    return this.workspaceEvents.map((batch) => [...batch]);
  }

  waitForWorkspaceBatch(): Promise<void> {
    return new Promise((resolve) => this.workspaceEventWaiters.push(resolve));
  }

  get lifecycle(): string[] {
    return [...this.lifecycleEvents];
  }

  get gitReads(): number {
    return this.checkoutReadCount;
  }

  get gitReadPaths(): string[] {
    return this.checkoutReadPaths.map((cwd) => path.relative(this.home, cwd));
  }

  get pendingTimers(): number {
    return this.clock.pendingCount;
  }

  private async seed(spec: ProjectSpec): Promise<void> {
    const rootPath = this.absolute(spec.root);
    mkdirSync(rootPath, { recursive: true });
    this.rootByProjectId.set(spec.id, rootPath);
    await this.projects.upsert(
      createPersistedProjectRecord({
        projectId: spec.id,
        rootPath,
        kind: "non_git",
        // Seeded records already carry the key reconciliation derives, so a fixture's
        // first pass reports only what its test is about.
        projectKey: deriveProjectKey({
          rootPath,
          remoteUrl: null,
          worktreeRoot: null,
          mainRepoRoot: null,
        }),
        displayName: spec.id,
        createdAt: TIMESTAMP,
        updatedAt: TIMESTAMP,
        archivedAt: spec.archived ? TIMESTAMP : null,
      }),
    );
    for (const workspace of spec.workspaces ?? []) {
      const cwd = this.absolute(workspace.cwd);
      mkdirSync(cwd, { recursive: true });
      await this.workspaces.upsert(
        createPersistedWorkspaceRecord({
          workspaceId: workspace.id,
          projectId: spec.id,
          cwd,
          kind: "directory",
          displayName: `Durable ${workspace.id}`,
          createdAt: TIMESTAMP,
          updatedAt: TIMESTAMP,
        }),
      );
    }
  }

  private async readCheckout(cwd: string): Promise<WorkspaceGitCheckoutIdentity> {
    this.checkoutReadCount += 1;
    this.checkoutReadPaths.push(cwd);
    if (this.identityReader) return this.identityReader(cwd);
    const configured = [...this.checkoutByCwd.entries()].find(([root]) =>
      areEquivalentPaths(root, cwd),
    )?.[1];
    const checkout: ProjectCheckoutLitePayload = configured ?? {
      cwd,
      isGit: false,
      currentBranch: null,
      remoteUrl: null,
      worktreeRoot: null,
      isPaseoOwnedWorktree: false,
      mainRepoRoot: null,
    };
    return {
      checkout,
      gitCommonDir: checkout.isGit
        ? path.join(checkout.mainRepoRoot ?? checkout.worktreeRoot ?? cwd, ".git")
        : null,
    };
  }

  private activeWatch(root: string): RootWatch | undefined {
    const target = this.absolute(root);
    return this.watches.find(
      (watch) => !watch.closed && areEquivalentPaths(watch.rootPath, target),
    );
  }

  absolute(relative: string): string {
    return path.join(this.home, relative);
  }
}

function runGit(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
}

function initializeGitRepository(cwd: string): void {
  runGit(cwd, "init", "-b", "main");
  runGit(cwd, "config", "user.name", "Test");
  runGit(cwd, "config", "user.email", "test@example.invalid");
  writeFileSync(path.join(cwd, "initial.txt"), "base\n");
  runGit(cwd, "add", ".");
  runGit(cwd, "commit", "-m", "base");
}

describe("observed workspace placement", () => {
  test("a newly attached preferred main checkout refreshes warmed bare-repository peers", async () => {
    const gitService = new WorkspaceGitServiceImpl({ logger: createTestLogger() });
    const observed = new ObservedPlacements(
      [
        { id: "dev", root: "bare/dev", workspaces: [{ id: "dev-workspace", cwd: "bare/dev" }] },
        { id: "main", root: "bare/main" },
        { id: "unrelated", root: "unrelated" },
      ],
      (cwd) => gitService.getCheckoutIdentity(cwd),
    );
    const seed = observed.absolute("seed");
    const bare = observed.absolute("bare");
    const main = observed.absolute("bare/main");
    const dev = observed.absolute("bare/dev");
    mkdirSync(seed);
    initializeGitRepository(seed);
    runGit(observed.absolute(""), "clone", "--bare", seed, bare);
    runGit(observed.absolute(""), "--git-dir", bare, "worktree", "add", "-b", "dev", dev, "main");
    try {
      await observed.start();
      await observed.advanceBy(RESCAN_INTERVAL_MS);
      expect(await observed.placement("dev-workspace")).toMatchObject({
        kind: "local_checkout",
        mainRepoRoot: null,
      });

      runGit(
        observed.absolute(""),
        "--git-dir",
        bare,
        "worktree",
        "add",
        "-b",
        "preferred",
        main,
        "main",
      );
      const readsBefore = observed.gitReads;
      observed.change("bare/main", ".git");
      await observed.advanceBy(DEBOUNCE_MS);

      expect(observed.gitReadPaths.slice(readsBefore)).toEqual([
        path.join("bare", "main"),
        path.join("bare", "dev"),
      ]);
      const placement = await observed.placement("dev-workspace");
      expect(placement?.kind).toBe("worktree");
      expect(areEquivalentPaths(placement?.mainRepoRoot ?? "", main)).toBe(true);
      expect(observed.workspaceBatches.at(-1)).toEqual(["dev-workspace"]);
    } finally {
      observed.dispose();
      await gitService.dispose();
    }
  });

  test("a Git-to-Git retarget refreshes both previous and current repository peers only", async () => {
    const gitService = new WorkspaceGitServiceImpl({ logger: createTestLogger() });
    const observed = new ObservedPlacements(
      [
        { id: "one", root: "one" },
        { id: "two", root: "two" },
        { id: "retarget", root: "retarget" },
        { id: "unrelated", root: "unrelated" },
      ],
      (cwd) => gitService.getCheckoutIdentity(cwd),
    );
    const one = observed.absolute("one");
    const two = observed.absolute("two");
    const retarget = observed.absolute("retarget");
    mkdirSync(one);
    mkdirSync(two);
    mkdirSync(retarget);
    initializeGitRepository(one);
    initializeGitRepository(two);
    writeFileSync(
      path.join(retarget, ".git"),
      `gitdir: ${path.join(one, ".git").replaceAll("\\", "/")}\n`,
    );
    try {
      await observed.start();
      await observed.advanceBy(RESCAN_INTERVAL_MS);
      const previous = await gitService.getCheckoutIdentity(retarget);
      writeFileSync(
        path.join(retarget, ".git"),
        `gitdir: ${path.join(two, ".git").replaceAll("\\", "/")}\n`,
      );
      const current = await gitService.getCheckoutIdentity(retarget);
      expect(current.checkout.isGit).toBe(true);
      expect(current.gitCommonDir).not.toBe(previous.gitCommonDir);
      const readsBefore = observed.gitReads;

      observed.change("retarget", ".git");
      await observed.advanceBy(DEBOUNCE_MS);

      expect(observed.gitReadPaths.slice(readsBefore)).toEqual(["retarget", "one", "two"]);
    } finally {
      observed.dispose();
      await gitService.dispose();
    }
  });

  test("installs and publishes a new project before add resolves without Git feedback", async () => {
    const observed = new ObservedPlacements([]);
    await observed.start();

    await observed.add({ id: "project-new", root: "new" });
    await observed.advanceBy(DEBOUNCE_MS);

    expect(observed.watchedRoots()).toEqual(["new"]);
    expect(observed.projectUpdates).toEqual([
      { kind: "upsert", project: expect.objectContaining({ projectId: "project-new" }) },
    ]);
    expect(observed.lifecycle).toEqual([
      "watch installed:new",
      "project published:upsert:project-new",
      "registry mutation resolved:project-new",
    ]);
    expect(observed.gitReads).toBe(0);
    observed.dispose();
  });

  test("deduplicates active root watches and tears them down on archive and remove", async () => {
    const observed = new ObservedPlacements([
      { id: "project-one", root: "repo" },
      { id: "project-duplicate", root: "repo" },
      { id: "project-remove", root: "other" },
      { id: "project-archived", root: "archived", archived: true },
    ]);

    await observed.start();
    await observed.start();
    expect(observed.watchedRoots()).toEqual(["repo", "other"]);

    await observed.archive("project-one");
    expect(observed.watchedRoots()).toEqual(["repo", "other"]);
    await observed.remove("project-duplicate");
    await observed.remove("project-remove");

    expect(observed.watchedRoots()).toEqual([]);
    expect(observed.closedRoots()).toEqual(["repo", "other"]);
    expect(observed.projectUpdates).toEqual([
      { kind: "remove", projectId: "project-one" },
      { kind: "remove", projectId: "project-duplicate" },
      { kind: "remove", projectId: "project-remove" },
    ]);
    observed.dispose();
  });

  test("filters unrelated files and coalesces Git change bursts", async () => {
    const observed = new ObservedPlacements([{ id: "project-one", root: "repo" }]);
    await observed.start();

    observed.change("repo", "README.md");
    await observed.advanceBy(DEBOUNCE_MS);
    expect(observed.gitReads).toBe(0);

    observed.change("repo", ".git");
    observed.change("repo", ".git");
    observed.change("repo", null);
    await observed.advanceBy(DEBOUNCE_MS);
    expect(observed.gitReads).toBe(1);
    observed.dispose();
  });

  test("a Git change reads its project and siblings without inspecting unrelated checkouts", async () => {
    const observed = new ObservedPlacements([
      {
        id: "project-one",
        root: "repo",
        workspaces: [
          { id: "workspace-one", cwd: "repo" },
          { id: "workspace-feature", cwd: "feature" },
        ],
      },
      { id: "project-duplicate", root: "repo" },
      {
        id: "project-other",
        root: "other",
        workspaces: [{ id: "workspace-other", cwd: "other" }],
      },
    ]);
    await observed.start();
    await observed.advanceBy(RESCAN_INTERVAL_MS);
    const readsBefore = observed.gitReads;
    observed.makeProjectGit("project-one");
    observed.makeProjectGit("project-other");

    observed.change("repo", ".git");
    await observed.advanceBy(DEBOUNCE_MS);

    expect(observed.gitReadPaths.slice(readsBefore)).toEqual(["repo", "feature"]);
    expect((await observed.placement("workspace-one"))?.branch).toBe("main");
    expect((await observed.placement("workspace-other"))?.kind).toBe("directory");
    await observed.advanceBy(RESCAN_INTERVAL_MS - DEBOUNCE_MS);
    expect((await observed.placement("workspace-other"))?.branch).toBe("main");
    observed.dispose();
  });

  test("a coalesced burst retains every changed root", async () => {
    const observed = new ObservedPlacements([
      { id: "project-one", root: "one" },
      { id: "project-two", root: "two" },
      { id: "project-other", root: "other" },
    ]);
    await observed.start();
    await observed.advanceBy(RESCAN_INTERVAL_MS);
    const readsBefore = observed.gitReads;

    observed.change("one", ".git");
    observed.change("two", null);
    observed.change("one", ".git");
    await observed.advanceBy(DEBOUNCE_MS);

    expect(observed.gitReadPaths.slice(readsBefore).sort()).toEqual(["one", "two"]);
    observed.dispose();
  });

  test("related linked checkouts and nested projects retain observed updates", async () => {
    const observed = new ObservedPlacements([
      { id: "project-main", root: "repo" },
      { id: "project-linked", root: "linked" },
      { id: "project-nested", root: "repo/nested" },
      { id: "project-other", root: "other" },
    ]);
    await observed.start();
    observed.makeProjectGit("project-main");
    observed.makeProjectGit("project-linked", "feature", "project-main");
    await observed.advanceBy(RESCAN_INTERVAL_MS);
    const readsBefore = observed.gitReads;

    observed.change("linked", ".git");
    await observed.advanceBy(DEBOUNCE_MS);

    expect(observed.gitReadPaths.slice(readsBefore)).toEqual([
      "linked",
      "repo",
      path.join("repo", "nested"),
    ]);
    observed.dispose();
  });

  test("new roots establish their checkout relationship on the next observed pass", async () => {
    const observed = new ObservedPlacements([
      { id: "project-one", root: "repo" },
      { id: "project-other", root: "other" },
    ]);
    await observed.start();
    await observed.advanceBy(RESCAN_INTERVAL_MS);
    await observed.add({ id: "project-new", root: "new" });
    const readsBefore = observed.gitReads;

    observed.change("repo", ".git");
    await observed.advanceBy(DEBOUNCE_MS);
    observed.change("repo", ".git");
    await observed.advanceBy(DEBOUNCE_MS);

    expect(observed.gitReadPaths.slice(readsBefore)).toEqual(["repo", "new", "repo"]);
    observed.dispose();
  });

  test("a change to another root during reconciliation survives in the queued pass", async () => {
    const observed = new ObservedPlacements([
      {
        id: "project-one",
        root: "one",
        workspaces: [{ id: "workspace-one", cwd: "one" }],
      },
      {
        id: "project-two",
        root: "two",
        workspaces: [{ id: "workspace-two", cwd: "two" }],
      },
      { id: "project-other", root: "other" },
    ]);
    await observed.start();
    await observed.advanceBy(RESCAN_INTERVAL_MS);
    const readsBefore = observed.gitReads;
    observed.makeProjectGit("project-one");
    observed.makeProjectGit("project-two");
    const held = observed.holdNextReconciliation();
    observed.change("one", ".git");
    const firstPass = observed.advanceBy(DEBOUNCE_MS);
    await held.started;

    observed.change("two", ".git");
    await observed.advanceBy(DEBOUNCE_MS);
    held.release();
    await firstPass;

    await expect.poll(() => observed.workspaceBatches.length).toBe(2);
    expect(observed.gitReadPaths.slice(readsBefore)).toEqual(["one", "two"]);
    expect(observed.workspaceBatches).toEqual([["workspace-one"], ["workspace-two"]]);
    expect((await observed.placement("workspace-two"))?.branch).toBe("main");
    observed.dispose();
  });

  test("recovers errored and temporarily unavailable watchers on the periodic pass", async () => {
    const observed = new ObservedPlacements([
      { id: "project-errored", root: "errored" },
      { id: "project-unavailable", root: "unavailable" },
    ]);
    observed.failNextWatch("unavailable");
    await observed.start();
    expect(observed.watchedRoots()).toEqual(["errored"]);

    observed.watcherFailed("errored");
    expect(observed.watchedRoots()).toEqual([]);
    await observed.advanceBy(RESCAN_INTERVAL_MS);

    expect(observed.watchedRoots()).toEqual(["errored", "unavailable"]);
    expect(observed.closedRoots()).toEqual(["errored"]);
    observed.dispose();
  });

  test("archives missing workspace directories on the periodic pass", async () => {
    const observed = new ObservedPlacements([
      {
        id: "project-one",
        root: "repo",
        workspaces: [{ id: "workspace-one", cwd: "repo/worktree-one" }],
      },
    ]);
    await observed.start();
    await observed.deleteWorkspaceDirectory("workspace-one");

    await observed.advanceBy(RESCAN_INTERVAL_MS);

    expect((await observed.placement("workspace-one"))?.archivedAt).toEqual(expect.any(String));
    expect(observed.workspaceBatches).toEqual([["workspace-one"]]);
    const archived = await observed.placement("workspace-one");
    await observed.advanceBy(RESCAN_INTERVAL_MS);
    expect(await observed.placement("workspace-one")).toEqual(archived);
    expect(observed.workspaceBatches).toEqual([["workspace-one"]]);
    observed.dispose();
  });

  test("preserves a periodic full pass queued behind metadata reconciliation", async () => {
    const observed = new ObservedPlacements([
      {
        id: "project-one",
        root: "repo",
        workspaces: [{ id: "workspace-one", cwd: "repo/worktree-one" }],
      },
    ]);
    await observed.start();
    const metadataRead = observed.holdNextReconciliation();
    observed.change("repo", ".git");
    const metadataPass = observed.advanceBy(DEBOUNCE_MS);
    await metadataRead.started;
    await observed.deleteWorkspaceDirectory("workspace-one");
    const workspaceBatch = observed.waitForWorkspaceBatch();

    await observed.advanceBy(RESCAN_INTERVAL_MS);
    metadataRead.release();
    await metadataPass;
    await workspaceBatch;

    expect((await observed.placement("workspace-one"))?.archivedAt).toEqual(expect.any(String));
    expect(observed.workspaceBatches).toEqual([["workspace-one"]]);
    observed.dispose();
  });

  test("contains a failed reconciliation and converges on the next change", async () => {
    const observed = new ObservedPlacements([
      { id: "project-one", root: "repo", workspaces: [{ id: "workspace-one", cwd: "repo" }] },
    ]);
    await observed.start();
    observed.makeProjectGit("project-one", "main");
    observed.failNextReconciliation(new Error("registry unavailable"));

    observed.change("repo", ".git");
    await observed.advanceBy(DEBOUNCE_MS);
    expect((await observed.placement("workspace-one"))?.kind).toBe("directory");

    observed.change("repo", ".git");
    await observed.advanceBy(DEBOUNCE_MS);
    expect(await observed.placement("workspace-one")).toMatchObject({
      kind: "local_checkout",
      branch: "main",
      displayName: "Durable workspace-one",
    });
    observed.dispose();
  });

  test("deduplicates direct placement and project-derived workspace fanout", async () => {
    const observed = new ObservedPlacements([
      {
        id: "project-one",
        root: "repo",
        workspaces: [
          { id: "workspace-one", cwd: "repo" },
          { id: "workspace-two", cwd: "repo/feature" },
        ],
      },
    ]);
    await observed.start();
    observed.makeProjectGit("project-one", "main");

    observed.change("repo", ".git");
    await observed.advanceBy(DEBOUNCE_MS);

    expect(observed.projectUpdates).toHaveLength(1);
    expect(observed.workspaceBatches).toEqual([["workspace-one", "workspace-two"]]);
    expect(new Set(observed.workspaceBatches[0]).size).toBe(2);
    observed.dispose();
  });

  test("disposal suppresses in-flight mutations and reconciliation fanout", async () => {
    const mutation = new ObservedPlacements([{ id: "project-one", root: "repo" }]);
    await mutation.start();
    const registryRead = mutation.holdNextRegistryRead();
    const adding = mutation.add({ id: "project-late", root: "late" });
    await registryRead.started;
    mutation.dispose();
    registryRead.release();
    await adding;
    expect(mutation.projectUpdates).toEqual([]);
    expect(mutation.watchedRoots()).toEqual([]);

    const reconciliation = new ObservedPlacements([
      { id: "project-one", root: "repo", workspaces: [{ id: "workspace-one", cwd: "repo" }] },
    ]);
    await reconciliation.start();
    reconciliation.makeProjectGit("project-one");
    const workspaceRead = reconciliation.holdNextReconciliation();
    reconciliation.change("repo", ".git");
    const advancing = reconciliation.advanceBy(DEBOUNCE_MS);
    await workspaceRead.started;
    reconciliation.dispose();
    workspaceRead.release();
    await advancing;

    expect(reconciliation.workspaceBatches).toEqual([]);
    expect(reconciliation.watchedRoots()).toEqual([]);
    expect(reconciliation.pendingTimers).toBe(0);
  });
});

import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserCredentialVault, type BrowserCredentialCipher } from "./vault.js";

const temporaryDirectories: string[] = [];
const scope = {
  project: { serverId: "host-1", projectId: "project-1" },
  kind: "origin" as const,
  key: "https://example.com",
  label: "example.com",
  path: "/admin",
};

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "paseo-browser-credentials-"));
  temporaryDirectories.push(directory);
  return directory;
}

function testCipher(available = true): BrowserCredentialCipher {
  return {
    async availability() {
      return available
        ? { available: true, reason: null }
        : { available: false, reason: "encryption-unavailable" };
    },
    async encrypt(value) {
      return Buffer.from(value, "utf8").toString("base64");
    },
    async decrypt(value) {
      return Buffer.from(value, "base64").toString("utf8");
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

afterEach(async () => {
  const { rm } = await import("node:fs/promises");
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

describe("browser credential vault", () => {
  it("keeps old credentials unassigned until a single project claims them", async () => {
    const userDataPath = await temporaryDirectory();
    const original = createBrowserCredentialVault({ userDataPath, cipher: testCipher() });
    const saved = await original.save({ scope, username: "legacy", password: "secret" });
    const file = path.join(userDataPath, "browser-credentials.json");
    const persisted = await readFile(file, "utf8");
    const legacy = persisted.replace(/"project"\s*:\s*\{[^}]+\},\s*/, "");
    expect(legacy).not.toBe(persisted);
    await writeFile(file, legacy);
    const vault = createBrowserCredentialVault({ userDataPath, cipher: testCipher() });
    expect((await vault.list())[0]?.scope.project).toBeNull();
    expect(await vault.find(scope)).toEqual([]);
    expect(await vault.read(saved.id, scope)).toBeNull();
    expect(await vault.assignProject(saved.id, scope.project)).toBe(true);
    const otherProject = { serverId: "host-1", projectId: "project-2" };
    expect(await vault.assignProject(saved.id, otherProject)).toBe(false);
    expect(await vault.remove(saved.id, otherProject)).toBe(false);
    const reopened = createBrowserCredentialVault({ userDataPath, cipher: testCipher() });
    expect((await reopened.read(saved.id, scope))?.password).toBe("secret");
    expect(await reopened.find({ ...scope, project: otherProject })).toEqual([]);
  });

  it("isolates the same account and path between projects and hosts", async () => {
    const vault = createBrowserCredentialVault({
      userDataPath: await temporaryDirectory(),
      cipher: testCipher(),
    });
    const otherProject = { ...scope, project: { ...scope.project, projectId: "project-2" } };
    const otherHost = { ...scope, project: { ...scope.project, serverId: "host-2" } };
    const saved = await vault.save({ scope, username: "admin", password: "first" });
    expect(await vault.find(otherProject)).toEqual([]);
    expect(await vault.find(otherHost)).toEqual([]);
    expect(await vault.read(saved.id, otherProject)).toBeNull();
    const other = await vault.save({ scope: otherProject, username: "admin", password: "second" });
    expect(other.id).not.toBe(saved.id);
    expect((await vault.read(saved.id, scope))?.password).toBe("first");
    expect((await vault.read(other.id, otherProject))?.password).toBe("second");
  });

  it("coalesces concurrent initial document reads", async () => {
    const releaseRead = deferred<void>();
    let readCalls = 0;
    const vault = createBrowserCredentialVault({
      userDataPath: await temporaryDirectory(),
      cipher: testCipher(),
      async readTextFile() {
        readCalls += 1;
        await releaseRead.promise;
        return '{"version":1,"entries":[]}';
      },
    });

    const firstList = vault.list();
    const secondList = vault.list();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(readCalls).toBe(1);
    releaseRead.resolve();
    await expect(Promise.all([firstList, secondList])).resolves.toEqual([[], []]);
  });

  it("stores secrets only inside the cipher payload", async () => {
    const userDataPath = await temporaryDirectory();
    const vault = createBrowserCredentialVault({
      userDataPath,
      cipher: testCipher(),
      createId: () => "credential-1",
      now: () => new Date("2026-08-30T10:00:00.000Z"),
    });

    await vault.save({ scope, username: "admin@example.com", password: "super-secret" });

    const persisted = await readFile(path.join(userDataPath, "browser-credentials.json"), "utf8");
    expect(persisted).not.toContain("admin@example.com");
    expect(persisted).not.toContain("super-secret");
    expect(await vault.find(scope)).toEqual([
      expect.objectContaining({ id: "credential-1", username: "admin@example.com", scope }),
    ]);
    expect(await vault.read("credential-1", scope)).toEqual(
      expect.objectContaining({ username: "admin@example.com", password: "super-secret" }),
    );
  });

  it("updates one account without crossing into another path", async () => {
    const vault = createBrowserCredentialVault({
      userDataPath: await temporaryDirectory(),
      cipher: testCipher(),
      createId: () => "credential-1",
      now: () => new Date("2026-08-30T10:00:00.000Z"),
    });
    const clientScope = { ...scope, path: "/client/login" };

    await vault.save({ scope, username: "admin", password: "first" });
    await vault.save({ scope, username: "admin", password: "updated" });

    expect((await vault.read("credential-1", scope))?.password).toBe("updated");
    expect(await vault.find(clientScope)).toEqual([]);
    expect(await vault.read("credential-1", clientScope)).toBeNull();
    expect(await vault.remove("credential-1", scope.project)).toBe(true);
    expect(await vault.remove("credential-1", scope.project)).toBe(false);
  });

  it("offers persisted credentials on the same relative path across workspace hostnames", async () => {
    const userDataPath = await temporaryDirectory();
    const sourceScope = {
      ...scope,
      key: "http://payload--add-responsive-inline-lexical-stepper-block--11e19676.100-112-133-32.sslip.io:6768",
      label: "payload workspace A",
    };
    const targetScope = {
      ...scope,
      key: "http://payload--streamline-treatment-hero-image-publishing--d83db68a.100-112-133-32.sslip.io:6768",
      label: "payload workspace B",
    };
    const vault = createBrowserCredentialVault({ userDataPath, cipher: testCipher() });
    const saved = await vault.save({ scope: sourceScope, username: "admin", password: "secret" });
    const reopened = createBrowserCredentialVault({ userDataPath, cipher: testCipher() });

    await expect(reopened.find(targetScope)).resolves.toEqual([saved]);
    await expect(reopened.read(saved.id, targetScope)).resolves.toEqual({
      ...saved,
      password: "secret",
    });
    await expect(reopened.find({ ...targetScope, path: "/admin/login" })).resolves.toEqual([]);
    await expect(
      reopened.read(saved.id, { ...targetScope, path: "/admin/login" }),
    ).resolves.toBeNull();
  });

  it("updates the shared account across origins without duplicating it or changing another path", async () => {
    const vault = createBrowserCredentialVault({
      userDataPath: await temporaryDirectory(),
      cipher: testCipher(),
    });
    const targetScope = {
      ...scope,
      key: "http://another-workspace.localhost:4200",
      label: "another workspace",
    };
    const saved = await vault.save({ scope, username: "admin", password: "first" });
    const login = await vault.save({
      scope: { ...scope, path: "/admin/login" },
      username: "admin",
      password: "separate",
    });

    const updated = await vault.save({
      scope: targetScope,
      username: "admin",
      password: "updated",
    });

    expect(updated.id).toBe(saved.id);
    expect(await vault.find(scope)).toEqual([updated]);
    expect(await vault.read(saved.id, scope)).toEqual({ ...updated, password: "updated" });
    expect(await vault.read(login.id, { ...targetScope, path: "/admin/login" })).toEqual({
      ...login,
      password: "separate",
    });
    expect(await vault.list()).toHaveLength(2);
  });

  it("fails closed when secure encryption is unavailable", async () => {
    const vault = createBrowserCredentialVault({
      userDataPath: await temporaryDirectory(),
      cipher: testCipher(false),
    });

    await expect(vault.save({ scope, username: "admin", password: "secret" })).rejects.toThrow(
      "encryption unavailable",
    );
    await expect(vault.list()).resolves.toEqual([]);
  });

  it("keeps encrypted entry metadata removable when encryption becomes unavailable", async () => {
    let available = true;
    const vault = createBrowserCredentialVault({
      userDataPath: await temporaryDirectory(),
      cipher: {
        ...testCipher(),
        async availability() {
          return available
            ? { available: true, reason: null }
            : { available: false, reason: "encryption-unavailable" };
        },
      },
      createId: () => "credential-1",
      now: () => new Date("2026-08-30T10:00:00.000Z"),
    });
    await vault.save({ scope, username: "admin@example.com", password: "secret" });

    available = false;

    await expect(vault.list()).resolves.toEqual([
      expect.objectContaining({ id: "credential-1", username: null, scope }),
    ]);
    await expect(vault.remove("credential-1", scope.project)).resolves.toBe(true);
    await expect(vault.list()).resolves.toEqual([]);
  });

  it("keeps healthy credentials usable and an unreadable entry removable", async () => {
    const unreadableUsernames = new Set<string>();
    let nextId = 0;
    const vault = createBrowserCredentialVault({
      userDataPath: await temporaryDirectory(),
      cipher: {
        ...testCipher(),
        async decrypt(value) {
          const decrypted = Buffer.from(value, "base64").toString("utf8");
          const payload = JSON.parse(decrypted) as { username?: unknown };
          if (typeof payload.username === "string" && unreadableUsernames.has(payload.username)) {
            throw new Error("credential can no longer be decrypted");
          }
          return decrypted;
        },
      },
      createId: () => `credential-${++nextId}`,
      now: () => new Date("2026-08-30T10:00:00.000Z"),
    });

    await vault.save({ scope, username: "healthy@example.com", password: "healthy-secret" });
    await vault.save({ scope, username: "broken@example.com", password: "broken-secret" });
    unreadableUsernames.add("broken@example.com");

    await expect(vault.list()).resolves.toEqual([
      expect.objectContaining({ id: "credential-1", username: "healthy@example.com" }),
      expect.objectContaining({ id: "credential-2", username: null }),
    ]);
    await expect(vault.find(scope)).resolves.toEqual([
      expect.objectContaining({ id: "credential-1", username: "healthy@example.com" }),
    ]);
    await expect(vault.read("credential-1", scope)).resolves.toEqual(
      expect.objectContaining({
        id: "credential-1",
        username: "healthy@example.com",
        password: "healthy-secret",
      }),
    );
    await expect(vault.read("credential-2", scope)).resolves.toBeNull();
    await expect(
      vault.save({ scope, username: "new@example.com", password: "new-secret" }),
    ).resolves.toEqual(
      expect.objectContaining({ id: "credential-3", username: "new@example.com" }),
    );
    await expect(vault.remove("credential-2", scope.project)).resolves.toBe(true);
    await expect(vault.list()).resolves.toEqual([
      expect.objectContaining({ id: "credential-1", username: "healthy@example.com" }),
      expect.objectContaining({ id: "credential-3", username: "new@example.com" }),
    ]);
  });
});

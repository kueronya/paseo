import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserCredentialVault, type BrowserCredentialCipher } from "./vault.js";

const temporaryDirectories: string[] = [];
const scope = {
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
    expect(await vault.remove("credential-1")).toBe(true);
    expect(await vault.remove("credential-1")).toBe(false);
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
    await expect(vault.remove("credential-1")).resolves.toBe(true);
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
    await expect(vault.remove("credential-2")).resolves.toBe(true);
    await expect(vault.list()).resolves.toEqual([
      expect.objectContaining({ id: "credential-1", username: "healthy@example.com" }),
      expect.objectContaining({ id: "credential-3", username: "new@example.com" }),
    ]);
  });
});

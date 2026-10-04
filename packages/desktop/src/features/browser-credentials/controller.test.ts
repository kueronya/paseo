import { describe, expect, it } from "vitest";
import { PaseoBrowserWebviewRegistry } from "../browser-webviews/registry.js";
import {
  BROWSER_CREDENTIAL_FILL_CHANNEL,
  BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
} from "./channels.js";
import { BrowserCredentials, type BrowserCredentialSchedule } from "./controller.js";
import type {
  BrowserCredentialSecret,
  BrowserCredentialVault,
  ReadableBrowserCredentialMetadata,
} from "./vault.js";

const scope = {
  project: { serverId: "host-1", projectId: "project-1" },
  kind: "origin" as const,
  key: "http://web--branch--project.localhost:6767",
  label: "web--branch--project.localhost:6767",
  path: "/admin",
};

const metadata: ReadableBrowserCredentialMetadata = {
  id: "credential-1",
  scope,
  username: "admin@example.com",
  createdAt: "2026-08-30T10:00:00.000Z",
  updatedAt: "2026-08-30T10:00:00.000Z",
  lastUsedAt: null,
};

const editableDiscovery = { hasPassword: true, usernameTarget: { kind: "editable" } };

interface VaultState {
  markedIds: string[];
  removals: string[];
  saves: Array<{ scope: typeof scope; username: string; password: string }>;
}

function createVault(overrides: Partial<BrowserCredentialVault> = {}): {
  state: VaultState;
  vault: BrowserCredentialVault;
} {
  const state: VaultState = { markedIds: [], removals: [], saves: [] };
  const vault: BrowserCredentialVault = {
    async availability() {
      return { available: true, reason: null };
    },
    async list() {
      return [];
    },
    async find() {
      return [];
    },
    async read() {
      return null;
    },
    async save(input) {
      state.saves.push(input);
      return { ...metadata, scope: input.scope, username: input.username };
    },
    async markUsed(id) {
      state.markedIds.push(id);
    },
    async assignProject() {
      return false;
    },
    async remove(id) {
      state.removals.push(id);
      return false;
    },
    ...overrides,
  };
  return { state, vault };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

interface ScheduledTask {
  callback: () => void;
  cancelled: boolean;
  delayMs: number;
}

function createHarness(
  vault: BrowserCredentialVault,
  options: { discoveryIntervalMs?: number; now?: () => number; createId?: () => string } = {},
) {
  const registry = new PaseoBrowserWebviewRegistry();
  registry.registerWebContents({
    project: { serverId: "host-1", projectId: "project-1" },
    webContentsId: 7,
    browserId: "browser-1",
    hostWebContentsId: 10,
  });
  const hostMessages: Array<{ channel: string; args: unknown[] }> = [];
  const guestMessages: Array<{ channel: string; args: unknown[] }> = [];
  const host = {
    id: 10,
    isDestroyed: () => false,
    send(channel: string, ...args: unknown[]) {
      hostMessages.push({ channel, args });
    },
  };
  let currentUrl = "http://web--branch--project.localhost:6767/admin";
  const guest = {
    id: 7,
    hostWebContents: host,
    mainFrame: {
      send(channel: string, ...args: unknown[]) {
        guestMessages.push({ channel, args });
      },
    },
    getURL: () => currentUrl,
    isDestroyed: () => false,
  };
  const scheduledTasks: ScheduledTask[] = [];
  const schedule: BrowserCredentialSchedule = (callback, delayMs) => {
    const task = { callback, cancelled: false, delayMs };
    scheduledTasks.push(task);
    return () => {
      task.cancelled = true;
    };
  };
  const credentials = new BrowserCredentials({
    registry,
    vault,
    findGuest: (id) => (id === guest.id ? guest : null),
    findHost: (id) => (id === host.id ? host : null),
    createId: options.createId ?? (() => "request-1"),
    now: options.now ?? (() => 1_000),
    schedule,
    discoveryIntervalMs: options.discoveryIntervalMs ?? 0,
  });
  return {
    credentials,
    guest,
    guestMessages,
    hostMessages,
    registry,
    runScheduled(delayMs: number) {
      for (const task of scheduledTasks) {
        if (!task.cancelled && task.delayMs === delayMs) {
          task.callback();
        }
      }
    },
    setCurrentUrl(url: string) {
      currentUrl = url;
    },
  };
}

async function waitForGuestMessage(
  messages: Array<{ channel: string; args: unknown[] }>,
  channel: string,
) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const message = messages.find((candidate) => candidate.channel === channel);
    if (message) {
      return message;
    }
    await Promise.resolve();
  }
  throw new Error(`Guest message ${channel} was not sent`);
}

describe("browser credential controller", () => {
  it("rejects an outstanding fill after the browser changes project", async () => {
    const { vault } = createVault({
      async find() {
        return [metadata];
      },
      async read() {
        return { ...metadata, password: "secret" };
      },
    });
    const { credentials, guest, registry, guestMessages } = createHarness(vault);
    await credentials.discover(guest, editableDiscovery);
    registry.registerWebContents({
      webContentsId: guest.id,
      browserId: "browser-1",
      hostWebContentsId: 10,
      project: { serverId: "host-1", projectId: "project-2" },
    });
    expect(await credentials.fill(10, { offerId: "request-1", credentialId: metadata.id })).toBe(
      false,
    );
    expect(guestMessages).toEqual([]);
  });

  it("offers a saved account at the focused field after moving the tab to another workspace", async () => {
    const { vault } = createVault({
      async find() {
        return [metadata];
      },
    });
    const { credentials, guest, registry, hostMessages } = createHarness(vault);
    const anchor = {
      x: 24,
      y: 80,
      width: 260,
      height: 36,
      viewportWidth: 800,
      viewportHeight: 600,
    };
    registry.registerWorkspace({ browserId: "browser-1", workspaceId: "workspace-a" });
    await credentials.discover(guest, { ...editableDiscovery, anchor });
    credentials.dismiss(10, { offerId: "request-1" });
    registry.registerWorkspace({ browserId: "browser-1", workspaceId: "workspace-b" });
    await credentials.discover(guest, { ...editableDiscovery, anchor });
    expect(hostMessages.at(-1)?.args).toEqual([
      {
        type: "offer",
        offerId: "request-1",
        browserId: "browser-1",
        scopeLabel: scope.label,
        path: scope.path,
        anchor,
        accounts: [{ credentialId: metadata.id, username: metadata.username }],
      },
    ]);
  });

  it.each([{ kind: "absent" }, { kind: "fixed", username: metadata.username }])(
    "binds $kind username offers to the page account",
    async (usernameTarget) => {
      const other = { ...metadata, id: "credential-2", username: "other@example.com" };
      const { vault } = createVault({
        async find() {
          return [metadata, other];
        },
      });
      const { credentials, guest, hostMessages, guestMessages } = createHarness(vault);
      credentials.rememberUsername(guest, { username: metadata.username });

      await credentials.discover(guest, { hasPassword: true, usernameTarget });

      expect(hostMessages.at(-1)?.args).toEqual([
        expect.objectContaining({
          accounts: [{ credentialId: metadata.id, username: metadata.username }],
        }),
      ]);
      await expect(
        credentials.fill(10, { offerId: "request-1", credentialId: other.id }),
      ).resolves.toBe(false);
      expect(guestMessages).toEqual([]);
    },
  );

  it("does not offer a password-only fill without a known account on that origin", async () => {
    const { vault } = createVault({
      async find() {
        return [metadata];
      },
    });
    const { credentials, guest, hostMessages, setCurrentUrl } = createHarness(vault);
    const discovery = { hasPassword: true, usernameTarget: { kind: "absent" } };
    await credentials.discover(guest, discovery);
    credentials.rememberUsername(guest, { username: metadata.username });
    setCurrentUrl("https://another.example/admin");
    await credentials.discover(guest, discovery);
    expect(hostMessages).toEqual([]);
  });

  it("invalidates a fill when a different account is submitted during decryption", async () => {
    const read = deferred<BrowserCredentialSecret>();
    const { vault } = createVault({
      async find() {
        return [metadata];
      },
      read() {
        return read.promise;
      },
    });
    const { credentials, guest, guestMessages } = createHarness(vault);
    credentials.rememberUsername(guest, { username: metadata.username });
    await credentials.discover(guest, { hasPassword: true, usernameTarget: { kind: "absent" } });

    const fill = credentials.fill(10, { offerId: "request-1", credentialId: metadata.id });
    credentials.rememberUsername(guest, { username: "other@example.com" });
    read.resolve({ ...metadata, password: "secret" });

    await expect(fill).resolves.toBe(false);
    expect(guestMessages).toEqual([]);
  });

  it("offers only account metadata to the renderer", async () => {
    const { vault } = createVault({
      async find() {
        return [metadata];
      },
    });
    const { credentials, guest, hostMessages } = createHarness(vault);

    await credentials.discover(guest, editableDiscovery);

    expect(hostMessages).toEqual([
      {
        channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
        args: [
          {
            type: "offer",
            offerId: "request-1",
            browserId: "browser-1",
            scopeLabel: "web--branch--project.localhost:6767",
            path: "/admin",
            accounts: [{ credentialId: "credential-1", username: "admin@example.com" }],
          },
        ],
      },
    ]);
    expect(JSON.stringify(hostMessages)).not.toContain("password");
  });

  it("clears an existing offer when rediscovery finds no matching credentials", async () => {
    let discoveryCount = 0;
    const { vault } = createVault({
      async find() {
        discoveryCount += 1;
        return discoveryCount === 1 ? [metadata] : [];
      },
    });
    const { credentials, guest, hostMessages } = createHarness(vault);

    await credentials.discover(guest, editableDiscovery);
    await credentials.discover(guest, editableDiscovery);

    expect(hostMessages).toEqual([
      {
        channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
        args: [
          {
            type: "offer",
            offerId: "request-1",
            browserId: "browser-1",
            scopeLabel: "web--branch--project.localhost:6767",
            path: "/admin",
            accounts: [{ credentialId: "credential-1", username: "admin@example.com" }],
          },
        ],
      },
      {
        channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
        args: [{ type: "clear", browserId: "browser-1", promptId: "request-1" }],
      },
    ]);
  });

  it("coalesces repeated discovery work inside the main-process rate limit", async () => {
    let discoveryCount = 0;
    const { vault } = createVault({
      async find() {
        discoveryCount += 1;
        return [];
      },
    });
    const { credentials, guest, runScheduled } = createHarness(vault, {
      discoveryIntervalMs: 250,
    });

    await credentials.discover(guest, editableDiscovery);
    const secondDiscovery = credentials.discover(guest, editableDiscovery);
    const latestDiscovery = credentials.discover(guest, editableDiscovery);

    expect(discoveryCount).toBe(1);
    runScheduled(250);
    await Promise.all([secondDiscovery, latestDiscovery]);
    expect(discoveryCount).toBe(2);
  });

  it("cancels rate-limited discovery when the password form disappears", async () => {
    let discoveryCount = 0;
    const { vault } = createVault({
      async find() {
        discoveryCount += 1;
        return [];
      },
    });
    const { credentials, guest, runScheduled } = createHarness(vault, {
      discoveryIntervalMs: 250,
    });

    await credentials.discover(guest, editableDiscovery);
    const queuedDiscovery = credentials.discover(guest, editableDiscovery);
    expect(credentials.clearFillOffers(guest)).toBe(true);
    runScheduled(250);
    await queuedDiscovery;

    expect(discoveryCount).toBe(1);
  });

  it("does not publish a discovery result after the form disappears during guest replacement", async () => {
    let finishDiscovery: (credentials: ReadableBrowserCredentialMetadata[]) => void = () =>
      undefined;
    const { vault } = createVault({
      find() {
        return new Promise((resolve) => {
          finishDiscovery = resolve;
        });
      },
    });
    const { credentials, guest, hostMessages, registry } = createHarness(vault);

    const discovery = credentials.discover(guest, editableDiscovery);
    registry.registerWebContents({
      project: { serverId: "host-1", projectId: "project-1" },
      webContentsId: 8,
      browserId: "browser-1",
      hostWebContentsId: 10,
    });
    const replacementGuest = { ...guest, id: 8 };
    expect(credentials.clearFillOffers(replacementGuest)).toBe(true);
    finishDiscovery([metadata]);
    await discovery;

    expect(hostMessages).toEqual([]);
  });

  it.each([
    "http://web--branch--project.localhost:6767/client/login",
    "http://web--other-branch--project.localhost:6767/admin",
  ])("rejects an existing fill offer after navigation to %s", async (targetUrl) => {
    const { vault } = createVault({
      async find() {
        return [metadata];
      },
      async read() {
        return { ...metadata, password: "secret" };
      },
    });
    const { credentials, guest, guestMessages, setCurrentUrl } = createHarness(vault);
    await credentials.discover(guest, editableDiscovery);
    setCurrentUrl(targetUrl);

    await expect(
      credentials.fill(10, { offerId: "request-1", credentialId: "credential-1" }),
    ).resolves.toBe(false);
    expect(guestMessages).toEqual([]);
  });

  it("does not release a password when navigation happens during vault read", async () => {
    let finishRead: (secret: BrowserCredentialSecret) => void = () => undefined;
    const { vault } = createVault({
      async find() {
        return [metadata];
      },
      read() {
        return new Promise((resolve) => {
          finishRead = resolve;
        });
      },
    });
    const { credentials, guest, guestMessages, setCurrentUrl } = createHarness(vault);
    await credentials.discover(guest, editableDiscovery);

    const fill = credentials.fill(10, {
      offerId: "request-1",
      credentialId: "credential-1",
    });
    setCurrentUrl("https://attacker.example/admin");
    finishRead({ ...metadata, password: "secret" });

    await expect(fill).resolves.toBe(false);
    expect(guestMessages).toEqual([]);
  });

  it("waits for the matching guest to confirm the fill", async () => {
    const { state, vault } = createVault({
      async find() {
        return [metadata];
      },
      async read() {
        return { ...metadata, password: "secret" };
      },
    });
    const { credentials, guest, guestMessages } = createHarness(vault);
    await credentials.discover(guest, editableDiscovery);

    const fill = credentials.fill(10, {
      offerId: "request-1",
      credentialId: "credential-1",
    });
    const message = await waitForGuestMessage(guestMessages, BROWSER_CREDENTIAL_FILL_CHANNEL);
    expect(message.args).toEqual([
      {
        offerId: "request-1",
        url: "http://web--branch--project.localhost:6767/admin",
        username: "admin@example.com",
        password: "secret",
        accountUsername: null,
      },
    ]);
    expect(state.markedIds).toEqual([]);

    expect(credentials.completeFill(guest, { offerId: "request-1", filled: true })).toBe(true);
    await expect(fill).resolves.toBe(true);
    expect(state.markedIds).toEqual(["credential-1"]);
  });

  it("reports a guest-side fill rejection and leaves the credential unused", async () => {
    const { state, vault } = createVault({
      async find() {
        return [metadata];
      },
      async read() {
        return { ...metadata, password: "secret" };
      },
    });
    const { credentials, guest, guestMessages } = createHarness(vault);
    await credentials.discover(guest, editableDiscovery);

    const fill = credentials.fill(10, {
      offerId: "request-1",
      credentialId: "credential-1",
    });
    await waitForGuestMessage(guestMessages, BROWSER_CREDENTIAL_FILL_CHANNEL);
    expect(credentials.completeFill(guest, { offerId: "request-1", filled: false })).toBe(false);

    await expect(fill).resolves.toBe(false);
    expect(state.markedIds).toEqual([]);
  });

  it("times out when the guest never acknowledges the fill", async () => {
    const { state, vault } = createVault({
      async find() {
        return [metadata];
      },
      async read() {
        return { ...metadata, password: "secret" };
      },
    });
    const { credentials, guest, guestMessages, runScheduled } = createHarness(vault);
    await credentials.discover(guest, editableDiscovery);

    const fill = credentials.fill(10, {
      offerId: "request-1",
      credentialId: "credential-1",
    });
    await waitForGuestMessage(guestMessages, BROWSER_CREDENTIAL_FILL_CHANNEL);
    runScheduled(5_000);

    await expect(fill).resolves.toBe(false);
    expect(state.markedIds).toEqual([]);
  });

  it("clears an offered prompt after it expires", async () => {
    const { vault } = createVault({
      async find() {
        return [metadata];
      },
    });
    const { credentials, guest, hostMessages, runScheduled } = createHarness(vault);
    await credentials.discover(guest, editableDiscovery);

    runScheduled(5 * 60 * 1_000);

    expect(hostMessages.at(-1)).toEqual({
      channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
      args: [{ type: "clear", browserId: "browser-1", promptId: "request-1" }],
    });
    await expect(
      credentials.fill(10, { offerId: "request-1", credentialId: "credential-1" }),
    ).resolves.toBe(false);
  });

  it("saves against the submitting frame path even if the guest redirects", async () => {
    const { state, vault } = createVault();
    const { credentials, guest, hostMessages, setCurrentUrl } = createHarness(vault);
    setCurrentUrl("http://web--branch--project.localhost:6767/dashboard");

    await credentials.submitted(
      guest,
      { username: "admin@example.com", password: "secret" },
      "http://web--branch--project.localhost:6767/admin?next=%2Fdashboard",
    );
    await credentials.respondToSave(10, { requestId: "request-1", save: true });

    expect(hostMessages).toEqual([
      {
        channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
        args: [
          {
            type: "save",
            requestId: "request-1",
            browserId: "browser-1",
            username: "admin@example.com",
            isUpdate: false,
            scopeLabel: "web--branch--project.localhost:6767",
            path: "/admin",
          },
        ],
      },
      {
        channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
        args: [{ type: "clear", browserId: "browser-1", promptId: "request-1" }],
      },
    ]);
    expect(state.saves).toEqual([{ scope, username: "admin@example.com", password: "secret" }]);
  });

  it("carries a trusted username submission into a password-only step on the same origin", async () => {
    const { state, vault } = createVault();
    const { credentials, guest, hostMessages, setCurrentUrl } = createHarness(vault);

    expect(
      credentials.rememberUsername(
        guest,
        { username: "admin@example.com" },
        "http://web--branch--project.localhost:6767/account",
      ),
    ).toBe(true);
    setCurrentUrl("http://web--branch--project.localhost:6767/password");
    await credentials.submitted(guest, { password: "secret" });
    await credentials.respondToSave(10, { requestId: "request-1", save: true });

    expect(hostMessages[0]).toEqual({
      channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
      args: [
        expect.objectContaining({
          type: "save",
          username: "admin@example.com",
          path: "/password",
        }),
      ],
    });
    expect(state.saves).toEqual([
      {
        scope: { ...scope, path: "/password" },
        username: "admin@example.com",
        password: "secret",
      },
    ]);
  });

  it("replaces the first save prompt with the latest password-only retry", async () => {
    const { state, vault } = createVault();
    let nextId = 0;
    const { credentials, guest, hostMessages, setCurrentUrl } = createHarness(vault, {
      createId: () => `request-${++nextId}`,
    });

    expect(credentials.rememberUsername(guest, { username: "admin@example.com" })).toBe(true);
    setCurrentUrl("http://web--branch--project.localhost:6767/password");
    await credentials.submitted(guest, { password: "incorrect-attempt" });
    await credentials.submitted(guest, { password: "corrected-password" });

    expect(hostMessages.at(-1)).toEqual({
      channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
      args: [
        {
          type: "save",
          requestId: "request-2",
          browserId: "browser-1",
          username: "admin@example.com",
          isUpdate: false,
          scopeLabel: scope.label,
          path: "/password",
        },
      ],
    });
    await expect(
      credentials.respondToSave(10, { requestId: "request-1", save: true }),
    ).resolves.toBe(false);
    await expect(
      credentials.respondToSave(10, { requestId: "request-2", save: true }),
    ).resolves.toBe(true);
    expect(state.saves).toEqual([
      {
        scope: { ...scope, path: "/password" },
        username: "admin@example.com",
        password: "corrected-password",
      },
    ]);
  });

  it("keeps the account for a password retry after dismissing the first save prompt", async () => {
    const { state, vault } = createVault();
    const { credentials, guest } = createHarness(vault);

    expect(credentials.rememberUsername(guest, { username: "admin@example.com" })).toBe(true);
    await credentials.submitted(guest, { password: "incorrect-attempt" });
    expect(credentials.dismiss(10, { requestId: "request-1" })).toBe(true);
    await credentials.submitted(guest, { password: "corrected-password" });
    await expect(
      credentials.respondToSave(10, { requestId: "request-1", save: true }),
    ).resolves.toBe(true);

    expect(state.saves).toEqual([
      { scope, username: "admin@example.com", password: "corrected-password" },
    ]);
  });

  it("does not carry a username submission across origins", async () => {
    const { vault } = createVault();
    const { credentials, guest, hostMessages, setCurrentUrl } = createHarness(vault);

    expect(
      credentials.rememberUsername(
        guest,
        { username: "admin@example.com" },
        "http://web--branch--project.localhost:6767/account",
      ),
    ).toBe(true);
    setCurrentUrl("https://attacker.example/password");
    await credentials.submitted(guest, { password: "secret" });

    expect(hostMessages).toEqual([]);
  });

  it("expires a remembered username before accepting a password-only step", async () => {
    let now = 1_000;
    const { vault } = createVault();
    const { credentials, guest, hostMessages } = createHarness(vault, { now: () => now });

    expect(credentials.rememberUsername(guest, { username: "admin@example.com" })).toBe(true);
    now += 5 * 60 * 1_000 + 1;
    await credentials.submitted(guest, { password: "secret" });

    expect(hostMessages).toEqual([]);
  });

  it("does not prompt when the saved password already matches", async () => {
    const { vault } = createVault({
      async find() {
        return [metadata];
      },
      async read() {
        return { ...metadata, password: "secret" };
      },
    });
    const { credentials, guest, hostMessages } = createHarness(vault);

    await credentials.submitted(guest, {
      username: "admin@example.com",
      password: "secret",
    });

    expect(hostMessages).toEqual([]);
  });

  it("does not let discovery replace a save prompt while submission checks the vault", async () => {
    const releaseAvailability = deferred<void>();
    const releaseDiscovery = deferred<ReadableBrowserCredentialMetadata[]>();
    let submissionCanFind = false;
    const { vault } = createVault({
      async availability() {
        await releaseAvailability.promise;
        return { available: true, reason: null };
      },
      find() {
        return submissionCanFind ? Promise.resolve([]) : releaseDiscovery.promise;
      },
    });
    const { credentials, guest, hostMessages } = createHarness(vault);

    const submission = credentials.submitted(guest, {
      username: "new@example.com",
      password: "new-secret",
    });
    const discovery = credentials.discover(guest, editableDiscovery);
    submissionCanFind = true;
    releaseAvailability.resolve();
    await submission;
    releaseDiscovery.resolve([metadata]);
    await discovery;

    expect(hostMessages).toEqual([
      {
        channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
        args: [
          {
            type: "save",
            requestId: "request-1",
            browserId: "browser-1",
            username: "new@example.com",
            isUpdate: false,
            scopeLabel: "web--branch--project.localhost:6767",
            path: "/admin",
          },
        ],
      },
    ]);
  });

  it("lets the latest submission supersede an older in-flight submission", async () => {
    const releaseFirstAvailability = deferred<{
      available: true;
      reason: null;
    }>();
    let availabilityCalls = 0;
    const { vault } = createVault({
      availability() {
        availabilityCalls += 1;
        return availabilityCalls === 1
          ? releaseFirstAvailability.promise
          : Promise.resolve({ available: true, reason: null });
      },
    });
    const { credentials, guest, hostMessages } = createHarness(vault);

    const firstSubmission = credentials.submitted(guest, {
      username: "first@example.com",
      password: "first-secret",
    });
    const latestSubmission = credentials.submitted(guest, {
      username: "latest@example.com",
      password: "latest-secret",
    });
    await latestSubmission;
    releaseFirstAvailability.resolve({ available: true, reason: null });
    await firstSubmission;

    expect(hostMessages).toEqual([
      {
        channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
        args: [
          expect.objectContaining({
            type: "save",
            username: "latest@example.com",
          }),
        ],
      },
    ]);
  });

  it("does not retain a submitted password after the prompt expires", async () => {
    const { state, vault } = createVault();
    const { credentials, guest, hostMessages, runScheduled } = createHarness(vault);
    await credentials.submitted(guest, {
      username: "admin@example.com",
      password: "secret",
    });

    runScheduled(5 * 60 * 1_000);

    await expect(
      credentials.respondToSave(10, { requestId: "request-1", save: true }),
    ).resolves.toBe(false);
    expect(state.saves).toEqual([]);
    expect(hostMessages.at(-1)).toEqual({
      channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
      args: [{ type: "clear", browserId: "browser-1", promptId: "request-1" }],
    });
  });

  it("keeps a save request retryable after a vault write fails", async () => {
    let saveAttempts = 0;
    const { state, vault } = createVault({
      async save(input) {
        saveAttempts += 1;
        if (saveAttempts === 1) {
          throw new Error("disk temporarily unavailable");
        }
        state.saves.push(input);
        return { ...metadata, scope: input.scope, username: input.username };
      },
    });
    const { credentials, guest, hostMessages } = createHarness(vault);
    await credentials.submitted(guest, {
      username: "admin@example.com",
      password: "secret",
    });

    await expect(
      credentials.respondToSave(10, { requestId: "request-1", save: true }),
    ).rejects.toThrow("disk temporarily unavailable");
    expect(hostMessages).toHaveLength(1);
    await expect(
      credentials.respondToSave(10, { requestId: "request-1", save: true }),
    ).resolves.toBe(true);
    expect(hostMessages.at(-1)).toEqual({
      channel: BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
      args: [{ type: "clear", browserId: "browser-1", promptId: "request-1" }],
    });
    expect(state.saves).toEqual([{ scope, username: "admin@example.com", password: "secret" }]);
  });

  it("does not offer to save when secure storage is unavailable", async () => {
    const { vault } = createVault({
      async availability() {
        return { available: false, reason: "encryption-unavailable" };
      },
    });
    const { credentials, guest, hostMessages } = createHarness(vault);

    await credentials.submitted(guest, {
      username: "admin@example.com",
      password: "secret",
    });

    expect(hostMessages).toEqual([]);
  });

  it("lists removable credential metadata when secure storage is unavailable", async () => {
    const unavailableMetadata = { ...metadata, username: null };
    const { vault } = createVault({
      async availability() {
        return { available: false, reason: "encryption-unavailable" };
      },
      async list() {
        return [unavailableMetadata];
      },
    });
    const { credentials } = createHarness(vault);

    await expect(credentials.list(scope.project)).resolves.toEqual({
      available: false,
      reason: "encryption-unavailable",
      unassigned: [],
      credentials: [unavailableMetadata],
    });
  });
});

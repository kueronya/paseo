import { randomUUID } from "node:crypto";
import {
  BrowserProjectSchema,
  browserProjectsEqual,
  type BrowserProject,
} from "../browser-project.js";
import type { PaseoBrowserWebviewRegistry } from "../browser-webviews/registry.js";
import {
  BROWSER_CREDENTIAL_DISCOVER_REQUEST_CHANNEL,
  BROWSER_CREDENTIAL_FILL_CHANNEL,
  BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL,
  BrowserCredentialDiscoverySchema,
  MAX_BROWSER_CREDENTIAL_USERNAME_LENGTH,
  type BrowserCredentialUsernameTarget,
  type BrowserCredentialAnchor,
} from "./channels.js";
import {
  browserCredentialScopesEqual,
  normalizeBrowserCredentialPage,
  resolveBrowserCredentialScope,
  type BrowserCredentialScope,
} from "./scope.js";
import type {
  BrowserCredentialMetadata,
  BrowserCredentialVault,
  ReadableBrowserCredentialMetadata,
} from "./vault.js";

const MAX_PASSWORD_LENGTH = 10_000;
const PENDING_REQUEST_TTL_MS = 5 * 60 * 1_000;
const FILL_RESULT_TIMEOUT_MS = 5_000;
const DISCOVERY_INTERVAL_MS = 250;

export interface BrowserCredentialGuest {
  readonly id: number;
  readonly hostWebContents: BrowserCredentialHost | null;
  readonly mainFrame: {
    send(channel: string, ...args: unknown[]): void;
  };
  getURL(): string;
  isDestroyed(): boolean;
}

interface BrowserCredentialHost {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

interface PendingFillOffer {
  createdAt: number;
  offerId: string;
  browserId: string;
  guestId: number;
  hostWebContentsId: number;
  scope: BrowserCredentialScope;
  credentialIds: Set<string>;
  accountUsername: string | null;
}

interface CredentialDiscoveryContext {
  browserKey: string;
  guest: BrowserCredentialGuest;
  sourceUrl: string;
  usernameTarget: BrowserCredentialUsernameTarget;
  anchor: BrowserCredentialAnchor | undefined;
}

interface PendingFillAttempt {
  expectedPage: string;
  guestId: number;
  scope: BrowserCredentialScope;
  finish(filled: boolean): void;
}

interface PendingSaveRequest {
  createdAt: number;
  requestId: string;
  browserId: string;
  hostWebContentsId: number;
  scope: BrowserCredentialScope;
  username: string;
  password: string;
}

interface SubmittedCredential {
  username: string | null;
  password: string;
}

interface PendingUsername {
  project: BrowserProject | null;
  createdAt: number;
  scopeKind: BrowserCredentialScope["kind"];
  scopeKey: string;
  username: string;
}

interface BrowserCredentialFillResult {
  offerId: string;
  filled: boolean;
}

interface ScheduledDiscovery {
  cancel(): void;
  resolve(): void;
}

export interface BrowserCredentialListResult {
  available: boolean;
  reason: "encryption-unavailable" | "insecure-linux-store" | null;
  credentials: BrowserCredentialMetadata[];
  unassigned: BrowserCredentialMetadata[];
}

export type BrowserCredentialSchedule = (callback: () => void, delayMs: number) => () => void;

function defaultSchedule(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  timer.unref?.();
  return () => clearTimeout(timer);
}

function readSubmittedCredential(input: unknown): SubmittedCredential | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  if (
    (record.username !== undefined && typeof record.username !== "string") ||
    typeof record.password !== "string"
  ) {
    return null;
  }
  const username = typeof record.username === "string" ? record.username.trim() : null;
  if (
    (username !== null && username.length > MAX_BROWSER_CREDENTIAL_USERNAME_LENGTH) ||
    record.password.length === 0 ||
    record.password.length > MAX_PASSWORD_LENGTH
  ) {
    return null;
  }
  return { username: username || null, password: record.password };
}

function readSubmittedUsername(input: unknown): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const username = (input as Record<string, unknown>).username;
  if (typeof username !== "string") {
    return null;
  }
  const normalized = username.trim();
  return normalized.length > 0 && normalized.length <= MAX_BROWSER_CREDENTIAL_USERNAME_LENGTH
    ? normalized
    : null;
}

function readRequestChoice(
  input: unknown,
  idField: "offerId" | "requestId",
): { id: string; credentialId?: string; save?: boolean } | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  const id = typeof record[idField] === "string" ? record[idField].trim() : "";
  if (!id) {
    return null;
  }
  const credentialId =
    typeof record.credentialId === "string" && record.credentialId.trim()
      ? record.credentialId.trim()
      : undefined;
  const save = typeof record.save === "boolean" ? record.save : undefined;
  return { id, ...(credentialId ? { credentialId } : {}), ...(save !== undefined ? { save } : {}) };
}

function readFillResult(input: unknown): BrowserCredentialFillResult | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  const offerId = typeof record.offerId === "string" ? record.offerId.trim() : "";
  return offerId && typeof record.filled === "boolean" ? { offerId, filled: record.filled } : null;
}

function scopePresentation(scope: BrowserCredentialScope): { scopeLabel: string; path: string } {
  return { scopeLabel: scope.label, path: scope.path };
}

function metadataAccount(entry: ReadableBrowserCredentialMetadata): {
  credentialId: string;
  username: string;
} {
  return { credentialId: entry.id, username: entry.username };
}

export class BrowserCredentials {
  private readonly discoveryTokensByBrowser = new Map<string, symbol>();
  private readonly submissionTokensByBrowser = new Map<string, symbol>();
  private readonly pendingFillOffers = new Map<string, PendingFillOffer>();
  private readonly pendingFillAttempts = new Map<string, PendingFillAttempt>();
  private readonly pendingSaveRequests = new Map<string, PendingSaveRequest>();
  private readonly fillExpirationCancellations = new Map<string, () => void>();
  private readonly saveExpirationCancellations = new Map<string, () => void>();
  private readonly pendingSaveAttempts = new Set<string>();
  private readonly discoveryStartedAtByBrowser = new Map<string, number>();
  private readonly scheduledDiscoveriesByBrowser = new Map<string, ScheduledDiscovery>();
  // Main owns the account-step value so a full-page navigation cannot erase it with the preload.
  private readonly pendingUsernamesByBrowser = new Map<string, PendingUsername>();
  private readonly usernameExpirationCancellations = new Map<string, () => void>();

  public constructor(
    private readonly input: {
      registry: PaseoBrowserWebviewRegistry;
      vault: BrowserCredentialVault;
      findGuest(id: number): BrowserCredentialGuest | null;
      findHost(id: number): BrowserCredentialHost | null;
      now?: () => number;
      createId?: () => string;
      schedule?: BrowserCredentialSchedule;
      discoveryIntervalMs?: number;
      reportError?: (message: string, error: unknown) => void;
    },
  ) {}

  public async discover(
    guest: BrowserCredentialGuest,
    rawInput: unknown,
    sourceUrl = guest.getURL(),
  ): Promise<void> {
    const parsed = BrowserCredentialDiscoverySchema.safeParse(rawInput);
    if (!parsed.success) {
      return;
    }
    if (!parsed.data.hasPassword) {
      this.clearFillOffers(guest);
      return;
    }
    const context = this.contextForGuest(guest, sourceUrl);
    if (!context) {
      return;
    }
    const browserKey = this.hostBrowserKey(context.host.id, context.browserId);
    if (
      this.submissionTokensByBrowser.has(browserKey) ||
      this.hasPendingSaveForBrowser(context.host.id, context.browserId)
    ) {
      return;
    }
    this.discoveryTokensByBrowser.delete(browserKey);
    this.removePendingForBrowser(context.host.id, context.browserId, "fill");
    const lastStartedAt = this.discoveryStartedAtByBrowser.get(browserKey);
    const intervalMs = Math.max(0, this.input.discoveryIntervalMs ?? DISCOVERY_INTERVAL_MS);
    const remainingMs =
      lastStartedAt === undefined
        ? 0
        : Math.min(intervalMs, Math.max(0, lastStartedAt + intervalMs - this.now()));
    const discovery = {
      browserKey,
      guest,
      sourceUrl,
      usernameTarget: parsed.data.usernameTarget,
      anchor: parsed.data.anchor,
    };
    if (remainingMs > 0) {
      return this.scheduleDiscovery(discovery, remainingMs);
    }
    this.cancelScheduledDiscovery(browserKey);
    return this.executeDiscovery(discovery);
  }

  private async executeDiscovery(discovery: CredentialDiscoveryContext): Promise<void> {
    const { browserKey, guest, sourceUrl, usernameTarget } = discovery;
    const context = this.contextForGuest(guest, sourceUrl);
    if (
      !context ||
      this.hostBrowserKey(context.host.id, context.browserId) !== browserKey ||
      normalizeBrowserCredentialPage(guest.getURL()) !==
        normalizeBrowserCredentialPage(sourceUrl) ||
      this.submissionTokensByBrowser.has(browserKey) ||
      this.hasPendingSaveForBrowser(context.host.id, context.browserId)
    ) {
      return;
    }
    let accountUsername: string | null = null;
    if (usernameTarget.kind === "fixed") {
      accountUsername = usernameTarget.username;
    } else if (usernameTarget.kind === "absent") {
      accountUsername = this.rememberedUsernameForScope(browserKey, context.scope);
      if (accountUsername === null) {
        return;
      }
    }
    this.discoveryStartedAtByBrowser.set(browserKey, this.now());
    const discoveryToken = Symbol("browser-credential-discovery");
    this.discoveryTokensByBrowser.set(browserKey, discoveryToken);
    try {
      const entries = await this.input.vault.find(context.scope);
      if (
        this.discoveryTokensByBrowser.get(browserKey) !== discoveryToken ||
        !browserProjectsEqual(
          this.registrationForGuest(guest)?.project ?? null,
          context.scope.project,
        )
      ) {
        return;
      }
      const credentials =
        accountUsername === null
          ? entries
          : entries.filter((entry) => entry.username === accountUsername);
      if (credentials.length === 0) {
        return;
      }
      const offerId = this.createId();
      this.pendingFillOffers.set(offerId, {
        createdAt: this.now(),
        offerId,
        browserId: context.browserId,
        guestId: guest.id,
        hostWebContentsId: context.host.id,
        scope: context.scope,
        credentialIds: new Set(credentials.map((entry) => entry.id)),
        accountUsername,
      });
      this.scheduleFillExpiration(offerId);
      context.host.send(BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL, {
        type: "offer",
        offerId,
        browserId: context.browserId,
        ...scopePresentation(context.scope),
        ...(discovery.anchor ? { anchor: discovery.anchor } : {}),
        accounts: credentials.map(metadataAccount),
      });
    } finally {
      if (this.discoveryTokensByBrowser.get(browserKey) === discoveryToken) {
        this.discoveryTokensByBrowser.delete(browserKey);
      }
    }
  }

  private scheduleDiscovery(discovery: CredentialDiscoveryContext, delayMs: number): Promise<void> {
    const { browserKey } = discovery;
    const existing = this.scheduledDiscoveriesByBrowser.get(browserKey);
    existing?.cancel();
    existing?.resolve();
    return new Promise((resolve, reject) => {
      let cancelTimer: () => void = () => undefined;
      const scheduled: ScheduledDiscovery = {
        cancel: () => cancelTimer(),
        resolve,
      };
      cancelTimer = this.schedule(() => {
        if (this.scheduledDiscoveriesByBrowser.get(browserKey) !== scheduled) {
          resolve();
          return;
        }
        this.scheduledDiscoveriesByBrowser.delete(browserKey);
        void this.executeDiscovery(discovery).then(resolve, reject);
      }, delayMs);
      this.scheduledDiscoveriesByBrowser.set(browserKey, scheduled);
    });
  }

  private cancelScheduledDiscovery(browserKey: string): void {
    const scheduled = this.scheduledDiscoveriesByBrowser.get(browserKey);
    if (!scheduled) {
      return;
    }
    this.scheduledDiscoveriesByBrowser.delete(browserKey);
    scheduled.cancel();
    scheduled.resolve();
  }

  public async submitted(
    guest: BrowserCredentialGuest,
    rawInput: unknown,
    sourceUrl = guest.getURL(),
  ): Promise<void> {
    const rawSubmitted = readSubmittedCredential(rawInput);
    if (!rawSubmitted) {
      return;
    }
    const context = this.contextForGuest(guest, sourceUrl);
    if (!context) {
      return;
    }
    const browserKey = this.hostBrowserKey(context.host.id, context.browserId);
    const username =
      rawSubmitted.username ?? this.rememberedUsernameForScope(browserKey, context.scope);
    // Keep the account step for password retries until its original expiry.
    if (rawSubmitted.username !== null || username === null) {
      this.deletePendingUsername(browserKey);
    }
    if (!username) {
      return;
    }
    const submitted = { ...rawSubmitted, username };
    this.cancelScheduledDiscovery(browserKey);
    const submissionToken = Symbol("browser-credential-submission");
    this.submissionTokensByBrowser.set(browserKey, submissionToken);
    this.discoveryTokensByBrowser.delete(browserKey);
    try {
      const availability = await this.input.vault.availability();
      if (
        this.submissionTokensByBrowser.get(browserKey) !== submissionToken ||
        !availability.available
      ) {
        return;
      }

      const entries = await this.input.vault.find(context.scope);
      if (this.submissionTokensByBrowser.get(browserKey) !== submissionToken) {
        return;
      }
      const existing = entries.find((entry) => entry.username === submitted.username) ?? null;
      if (existing) {
        const secret = await this.input.vault.read(existing.id, context.scope);
        if (this.submissionTokensByBrowser.get(browserKey) !== submissionToken) {
          return;
        }
        if (secret?.password === submitted.password) {
          this.removePendingForBrowser(context.host.id, context.browserId, "save");
          return;
        }
      }

      if (
        !browserProjectsEqual(
          this.registrationForGuest(guest)?.project ?? null,
          context.scope.project,
        )
      )
        return;
      this.removePendingForBrowser(context.host.id, context.browserId, "fill");
      this.removePendingForBrowser(context.host.id, context.browserId, "save");
      const requestId = this.createId();
      this.pendingSaveRequests.set(requestId, {
        createdAt: this.now(),
        requestId,
        browserId: context.browserId,
        hostWebContentsId: context.host.id,
        scope: context.scope,
        username: submitted.username,
        password: submitted.password,
      });
      this.scheduleSaveExpiration(requestId);
      context.host.send(BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL, {
        type: "save",
        requestId,
        browserId: context.browserId,
        username: submitted.username,
        isUpdate: existing !== null,
        ...scopePresentation(context.scope),
      });
    } finally {
      if (this.submissionTokensByBrowser.get(browserKey) === submissionToken) {
        this.submissionTokensByBrowser.delete(browserKey);
      }
    }
  }

  private rememberedUsernameForScope(
    browserKey: string,
    scope: BrowserCredentialScope,
  ): string | null {
    const remembered = this.pendingUsernamesByBrowser.get(browserKey);
    return remembered?.scopeKind === scope.kind &&
      remembered.scopeKey === scope.key &&
      browserProjectsEqual(remembered.project, scope.project)
      ? remembered.username
      : null;
  }

  public rememberUsername(
    guest: BrowserCredentialGuest,
    rawInput: unknown,
    sourceUrl = guest.getURL(),
  ): boolean {
    const username = readSubmittedUsername(rawInput);
    const context = username ? this.contextForGuest(guest, sourceUrl) : null;
    if (!username || !context) {
      return false;
    }
    this.clearFillOffers(guest);
    const browserKey = this.hostBrowserKey(context.host.id, context.browserId);
    this.deletePendingUsername(browserKey);
    const pending: PendingUsername = {
      project: context.scope.project,
      createdAt: this.now(),
      scopeKind: context.scope.kind,
      scopeKey: context.scope.key,
      username,
    };
    this.pendingUsernamesByBrowser.set(browserKey, pending);
    const cancel = this.schedule(() => {
      if (this.pendingUsernamesByBrowser.get(browserKey) === pending) {
        this.deletePendingUsername(browserKey);
      }
    }, PENDING_REQUEST_TTL_MS);
    this.usernameExpirationCancellations.set(browserKey, cancel);
    return true;
  }

  public async fill(hostWebContentsId: number, rawInput: unknown): Promise<boolean> {
    this.purgeExpiredRequests();
    const choice = readRequestChoice(rawInput, "offerId");
    if (!choice?.credentialId) {
      return false;
    }
    const offer = this.pendingFillOffers.get(choice.id);
    if (
      !offer ||
      offer.hostWebContentsId !== hostWebContentsId ||
      !offer.credentialIds.has(choice.credentialId) ||
      this.pendingFillAttempts.has(offer.offerId)
    ) {
      return false;
    }
    const target = this.resolveOfferedPage(offer);
    if (!target) {
      this.deleteFillOffer(offer.offerId);
      return false;
    }

    const credential = await this.input.vault.read(choice.credentialId, offer.scope);
    if (!credential) {
      this.deleteFillOffer(offer.offerId);
      return false;
    }

    const currentGuest = this.revalidateOfferedPage(offer, target.expectedPage);
    if (!currentGuest) {
      this.deleteFillOffer(offer.offerId);
      return false;
    }

    const fillResult = this.waitForFillResult({
      offerId: offer.offerId,
      guestId: currentGuest.id,
      expectedPage: target.expectedPage,
      scope: offer.scope,
    });
    currentGuest.mainFrame.send(BROWSER_CREDENTIAL_FILL_CHANNEL, {
      offerId: offer.offerId,
      url: target.expectedPage,
      username: credential.username,
      password: credential.password,
      accountUsername: offer.accountUsername,
    });
    if (!(await fillResult)) {
      return false;
    }

    this.deleteFillOffer(offer.offerId);
    try {
      await this.input.vault.markUsed(credential.id);
    } catch (error) {
      this.input.reportError?.("Failed to record browser credential use", error);
    }
    return true;
  }

  public completeFill(
    guest: BrowserCredentialGuest,
    rawInput: unknown,
    sourceUrl = guest.getURL(),
  ): boolean {
    const result = readFillResult(rawInput);
    const attempt = result ? this.pendingFillAttempts.get(result.offerId) : null;
    if (!result || !attempt || attempt.guestId !== guest.id) {
      return false;
    }
    const context = this.contextForGuest(guest, sourceUrl);
    const accepted =
      result.filled &&
      normalizeBrowserCredentialPage(sourceUrl) === attempt.expectedPage &&
      context !== null &&
      browserCredentialScopesEqual(context.scope, attempt.scope);
    attempt.finish(accepted);
    return accepted;
  }

  public refreshGuest(guest: BrowserCredentialGuest): boolean {
    if (!this.registrationForGuest(guest)) {
      return false;
    }
    guest.mainFrame.send(BROWSER_CREDENTIAL_DISCOVER_REQUEST_CHANNEL);
    return true;
  }

  public clearFillOffers(guest: BrowserCredentialGuest): boolean {
    const registration = this.registrationForGuest(guest);
    if (!registration || !guest.hostWebContents) {
      return false;
    }
    const browserKey = this.hostBrowserKey(guest.hostWebContents.id, registration.browserId);
    this.discoveryTokensByBrowser.delete(browserKey);
    this.cancelScheduledDiscovery(browserKey);
    this.removePendingForBrowser(guest.hostWebContents.id, registration.browserId, "fill");
    return true;
  }

  public async respondToSave(hostWebContentsId: number, rawInput: unknown): Promise<boolean> {
    this.purgeExpiredRequests();
    const choice = readRequestChoice(rawInput, "requestId");
    if (!choice || choice.save === undefined) {
      return false;
    }
    const request = this.pendingSaveRequests.get(choice.id);
    if (
      !request ||
      request.hostWebContentsId !== hostWebContentsId ||
      this.pendingSaveAttempts.has(request.requestId)
    ) {
      return false;
    }
    if (!choice.save) {
      this.deleteSaveRequest(request.requestId);
      return true;
    }

    this.pendingSaveAttempts.add(request.requestId);
    try {
      await this.input.vault.save({
        scope: request.scope,
        username: request.username,
        password: request.password,
      });
    } finally {
      this.pendingSaveAttempts.delete(request.requestId);
    }
    this.deleteSaveRequest(request.requestId);
    return true;
  }

  public dismiss(hostWebContentsId: number, rawInput: unknown): boolean {
    this.purgeExpiredRequests();
    const offerChoice = readRequestChoice(rawInput, "offerId");
    if (offerChoice) {
      const offer = this.pendingFillOffers.get(offerChoice.id);
      if (offer?.hostWebContentsId !== hostWebContentsId) {
        return false;
      }
      this.deleteFillOffer(offer.offerId);
      return true;
    }
    const saveChoice = readRequestChoice(rawInput, "requestId");
    if (!saveChoice) {
      return false;
    }
    const request = this.pendingSaveRequests.get(saveChoice.id);
    if (request?.hostWebContentsId !== hostWebContentsId) {
      return false;
    }
    this.deleteSaveRequest(request.requestId);
    return true;
  }

  public async list(rawProject: unknown): Promise<BrowserCredentialListResult> {
    const project = BrowserProjectSchema.parse(rawProject);
    const availability = await this.input.vault.availability();
    const entries = await this.input.vault.list();
    return {
      ...availability,
      credentials: entries.filter((entry) => browserProjectsEqual(entry.scope.project, project)),
      unassigned: entries.filter((entry) => entry.scope.project === null),
    };
  }

  public async remove(rawProject: unknown, id: unknown): Promise<boolean> {
    const project = BrowserProjectSchema.parse(rawProject);
    if (typeof id !== "string" || !id.trim()) return false;
    return this.input.vault.remove(id.trim(), project);
  }

  public assignProject(rawProject: unknown, id: unknown): Promise<boolean> {
    const project = BrowserProjectSchema.parse(rawProject);
    return typeof id === "string" && id.trim()
      ? this.input.vault.assignProject(id.trim(), project)
      : Promise.resolve(false);
  }

  private contextForGuest(
    guest: BrowserCredentialGuest,
    url = guest.getURL(),
  ): {
    browserId: string;
    host: BrowserCredentialHost;
    scope: BrowserCredentialScope;
  } | null {
    this.purgeExpiredRequests();
    const registration = this.registrationForGuest(guest);
    if (!registration || !guest.hostWebContents) {
      return null;
    }
    const scope = resolveBrowserCredentialScope(url, registration.project);
    return scope ? { browserId: registration.browserId, host: guest.hostWebContents, scope } : null;
  }

  private registrationForGuest(guest: BrowserCredentialGuest) {
    if (guest.isDestroyed() || !guest.hostWebContents || guest.hostWebContents.isDestroyed()) {
      return null;
    }
    const registration = this.input.registry.getRegistrationForWebContents(guest.id);
    return registration?.hostWebContentsId === guest.hostWebContents.id ? registration : null;
  }

  private resolveOfferedPage(
    offer: PendingFillOffer,
  ): { expectedPage: string; guest: BrowserCredentialGuest } | null {
    const guest = this.input.findGuest(offer.guestId);
    const context = guest ? this.contextForGuest(guest) : null;
    const expectedPage = guest ? normalizeBrowserCredentialPage(guest.getURL()) : null;
    return guest &&
      context &&
      expectedPage &&
      browserCredentialScopesEqual(context.scope, offer.scope)
      ? { expectedPage, guest }
      : null;
  }

  private revalidateOfferedPage(
    offer: PendingFillOffer,
    expectedPage: string,
  ): BrowserCredentialGuest | null {
    const guest = this.input.findGuest(offer.guestId);
    const context = guest ? this.contextForGuest(guest) : null;
    return guest &&
      context &&
      this.pendingFillOffers.get(offer.offerId) === offer &&
      normalizeBrowserCredentialPage(guest.getURL()) === expectedPage &&
      browserCredentialScopesEqual(context.scope, offer.scope)
      ? guest
      : null;
  }

  private waitForFillResult(input: {
    offerId: string;
    guestId: number;
    expectedPage: string;
    scope: BrowserCredentialScope;
  }): Promise<boolean> {
    return new Promise((resolve) => {
      let finished = false;
      let cancelTimeout: () => void = () => undefined;
      const finish = (filled: boolean) => {
        if (finished) {
          return;
        }
        finished = true;
        cancelTimeout();
        this.pendingFillAttempts.delete(input.offerId);
        resolve(filled);
      };
      cancelTimeout = this.schedule(() => finish(false), FILL_RESULT_TIMEOUT_MS);
      this.pendingFillAttempts.set(input.offerId, {
        expectedPage: input.expectedPage,
        guestId: input.guestId,
        scope: input.scope,
        finish,
      });
    });
  }

  private deleteFillOffer(offerId: string): void {
    const offer = this.pendingFillOffers.get(offerId);
    this.pendingFillOffers.delete(offerId);
    this.fillExpirationCancellations.get(offerId)?.();
    this.fillExpirationCancellations.delete(offerId);
    this.pendingFillAttempts.get(offerId)?.finish(false);
    if (offer) {
      this.notifyPromptCleared(offer.hostWebContentsId, offer.browserId, offer.offerId);
    }
  }

  private removePendingForBrowser(
    hostWebContentsId: number,
    browserId: string,
    kind: "fill" | "save",
  ): void {
    const requests = kind === "fill" ? this.pendingFillOffers : this.pendingSaveRequests;
    for (const [id, request] of requests) {
      if (request.hostWebContentsId === hostWebContentsId && request.browserId === browserId) {
        if (kind === "save") {
          this.deleteSaveRequest(id);
        } else {
          this.deleteFillOffer(id);
        }
      }
    }
  }

  private hasPendingSaveForBrowser(hostWebContentsId: number, browserId: string): boolean {
    this.purgeExpiredRequests();
    for (const request of this.pendingSaveRequests.values()) {
      if (request.hostWebContentsId === hostWebContentsId && request.browserId === browserId) {
        return true;
      }
    }
    return false;
  }

  private scheduleSaveExpiration(requestId: string): void {
    const cancel = this.schedule(() => this.deleteSaveRequest(requestId), PENDING_REQUEST_TTL_MS);
    this.saveExpirationCancellations.set(requestId, cancel);
  }

  private deletePendingUsername(browserKey: string): void {
    this.pendingUsernamesByBrowser.delete(browserKey);
    this.usernameExpirationCancellations.get(browserKey)?.();
    this.usernameExpirationCancellations.delete(browserKey);
  }

  private deleteSaveRequest(requestId: string): void {
    const request = this.pendingSaveRequests.get(requestId);
    this.pendingSaveRequests.delete(requestId);
    this.saveExpirationCancellations.get(requestId)?.();
    this.saveExpirationCancellations.delete(requestId);
    if (request) {
      this.notifyPromptCleared(request.hostWebContentsId, request.browserId, request.requestId);
    }
  }

  private scheduleFillExpiration(offerId: string): void {
    const cancel = this.schedule(() => this.deleteFillOffer(offerId), PENDING_REQUEST_TTL_MS);
    this.fillExpirationCancellations.set(offerId, cancel);
  }

  private notifyPromptCleared(
    hostWebContentsId: number,
    browserId: string,
    promptId: string,
  ): void {
    const host = this.input.findHost(hostWebContentsId);
    if (!host || host.isDestroyed()) {
      return;
    }
    host.send(BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL, {
      type: "clear",
      browserId,
      promptId,
    });
  }

  private hostBrowserKey(hostWebContentsId: number, browserId: string): string {
    return `${hostWebContentsId}:${browserId}`;
  }

  private purgeExpiredRequests(): void {
    const cutoff = this.now() - PENDING_REQUEST_TTL_MS;
    for (const [id, offer] of this.pendingFillOffers) {
      if (offer.createdAt < cutoff) {
        this.deleteFillOffer(id);
      }
    }
    for (const [id, request] of this.pendingSaveRequests) {
      if (request.createdAt < cutoff) {
        this.deleteSaveRequest(id);
      }
    }
    for (const [browserKey, pending] of this.pendingUsernamesByBrowser) {
      if (pending.createdAt < cutoff) {
        this.deletePendingUsername(browserKey);
      }
    }
  }

  private schedule(callback: () => void, delayMs: number): () => void {
    return (this.input.schedule ?? defaultSchedule)(callback, delayMs);
  }

  private now(): number {
    return this.input.now?.() ?? Date.now();
  }

  private createId(): string {
    return this.input.createId?.() ?? randomUUID();
  }
}

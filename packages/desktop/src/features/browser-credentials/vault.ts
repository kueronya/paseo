import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { BrowserCredentialScope } from "./scope.js";
import {
  BrowserProjectSchema,
  browserProjectsEqual,
  type BrowserProject,
} from "../browser-project.js";

export type BrowserCredentialAvailabilityReason = "encryption-unavailable" | "insecure-linux-store";

export interface BrowserCredentialAvailability {
  available: boolean;
  reason: BrowserCredentialAvailabilityReason | null;
}

export interface BrowserCredentialCipher {
  availability(): Promise<BrowserCredentialAvailability>;
  encrypt(value: string): Promise<string>;
  decrypt(value: string): Promise<string>;
}

export interface BrowserCredentialMetadata {
  id: string;
  scope: BrowserCredentialScope;
  username: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}

export interface ReadableBrowserCredentialMetadata extends BrowserCredentialMetadata {
  username: string;
}

export interface BrowserCredentialSecret extends ReadableBrowserCredentialMetadata {
  password: string;
}

export interface BrowserCredentialVault {
  availability(): Promise<BrowserCredentialAvailability>;
  list(): Promise<BrowserCredentialMetadata[]>;
  find(scope: BrowserCredentialScope): Promise<ReadableBrowserCredentialMetadata[]>;
  read(id: string, scope: BrowserCredentialScope): Promise<BrowserCredentialSecret | null>;
  save(input: {
    scope: BrowserCredentialScope;
    username: string;
    password: string;
  }): Promise<ReadableBrowserCredentialMetadata>;
  markUsed(id: string): Promise<void>;
  remove(id: string, project: BrowserProject): Promise<boolean>;
  assignProject(id: string, project: BrowserProject): Promise<boolean>;
}

const ScopeSchema = z.object({
  project: BrowserProjectSchema.nullable().default(null),
  kind: z.enum(["origin", "service"]),
  key: z.string().min(1),
  label: z.string().min(1),
  path: z.string().startsWith("/"),
});

const PersistedEntrySchema = z.object({
  id: z.string().min(1),
  scope: ScopeSchema,
  encrypted: z.string().min(1),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
});

const PersistedDocumentSchema = z.object({
  version: z.literal(1),
  entries: z.array(PersistedEntrySchema),
});

const SecretPayloadSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

type PersistedEntry = z.infer<typeof PersistedEntrySchema>;
type PersistedDocument = z.infer<typeof PersistedDocumentSchema>;

const BROWSER_CREDENTIALS_FILENAME = "browser-credentials.json";

function credentialPathsEqual(
  first: BrowserCredentialScope,
  second: BrowserCredentialScope,
): boolean {
  // Workspace service origins change across branches; accounts follow their project and path.
  // The controller separately binds each fill offer to the guest's full current URL.
  return browserProjectsEqual(first.project, second.project) && first.path === second.path;
}

function metadataForEntry(
  entry: PersistedEntry,
  username: string,
): ReadableBrowserCredentialMetadata;
function metadataForEntry(entry: PersistedEntry, username: null): BrowserCredentialMetadata;
function metadataForEntry(
  entry: PersistedEntry,
  username: string | null,
): BrowserCredentialMetadata {
  return {
    id: entry.id,
    scope: entry.scope,
    username,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    lastUsedAt: entry.lastUsedAt,
  };
}

function compareMetadata(
  first: Pick<BrowserCredentialMetadata, "lastUsedAt" | "updatedAt">,
  second: Pick<BrowserCredentialMetadata, "lastUsedAt" | "updatedAt">,
): number {
  const firstActivity = first.lastUsedAt ?? first.updatedAt;
  const secondActivity = second.lastUsedAt ?? second.updatedAt;
  return secondActivity.localeCompare(firstActivity);
}

function isMissingFileError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export function createBrowserCredentialVault(input: {
  userDataPath: string;
  cipher: BrowserCredentialCipher;
  now?: () => Date;
  createId?: () => string;
  readTextFile?: (filePath: string, encoding: "utf8") => Promise<string>;
}): BrowserCredentialVault {
  const filePath = path.join(input.userDataPath, BROWSER_CREDENTIALS_FILENAME);
  const now = input.now ?? (() => new Date());
  const createId = input.createId ?? randomUUID;
  const readTextFile = input.readTextFile ?? readFile;
  let cachedDocument: PersistedDocument | null = null;
  let loadingDocument: Promise<PersistedDocument> | null = null;
  let mutationQueue: Promise<void> = Promise.resolve();

  async function loadDocument(): Promise<PersistedDocument> {
    if (cachedDocument) {
      return cachedDocument;
    }
    if (!loadingDocument) {
      loadingDocument = (async () => {
        let source: string;
        try {
          source = await readTextFile(filePath, "utf8");
        } catch (error) {
          if (!isMissingFileError(error)) {
            throw error;
          }
          return { version: 1, entries: [] };
        }
        return PersistedDocumentSchema.parse(JSON.parse(source));
      })();
    }
    const pendingDocument = loadingDocument;
    try {
      const document = await pendingDocument;
      cachedDocument = document;
      return document;
    } finally {
      if (loadingDocument === pendingDocument) {
        loadingDocument = null;
      }
    }
  }

  async function persistDocument(document: PersistedDocument): Promise<void> {
    await mkdir(input.userDataPath, { recursive: true });
    const tempPath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
    await writeFile(tempPath, `${JSON.stringify(document, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(tempPath, filePath);
    cachedDocument = document;
  }

  async function mutate(
    update: (document: PersistedDocument) => Promise<PersistedDocument>,
  ): Promise<void> {
    const write = async () => {
      const current = await loadDocument();
      const next = await update(current);
      await persistDocument(next);
    };
    const queued = mutationQueue.then(write, write);
    mutationQueue = queued.catch(() => undefined);
    await queued;
  }

  async function decryptEntry(entry: PersistedEntry): Promise<BrowserCredentialSecret> {
    const payload = SecretPayloadSchema.parse(
      JSON.parse(await input.cipher.decrypt(entry.encrypted)),
    );
    return {
      ...metadataForEntry(entry, payload.username),
      password: payload.password,
    };
  }

  async function tryDecryptEntry(entry: PersistedEntry): Promise<BrowserCredentialSecret | null> {
    try {
      return await decryptEntry(entry);
    } catch {
      return null;
    }
  }

  async function encryptionIsAvailable(): Promise<boolean> {
    const availability = await input.cipher.availability();
    return availability.available;
  }

  return {
    availability: () => input.cipher.availability(),

    async list(): Promise<BrowserCredentialMetadata[]> {
      const document = await loadDocument();
      if (!(await encryptionIsAvailable())) {
        return document.entries.map((entry) => metadataForEntry(entry, null)).sort(compareMetadata);
      }
      const entries = await Promise.all(
        document.entries.map(async (entry) => {
          const secret = await tryDecryptEntry(entry);
          if (!secret) {
            return metadataForEntry(entry, null);
          }
          const { password: _password, ...metadata } = secret;
          return metadata;
        }),
      );
      return entries.sort(compareMetadata);
    },

    async find(scope: BrowserCredentialScope): Promise<ReadableBrowserCredentialMetadata[]> {
      if (!(await encryptionIsAvailable())) {
        return [];
      }
      const document = await loadDocument();
      const secrets = await Promise.all(
        document.entries
          .filter((entry) => credentialPathsEqual(entry.scope, scope))
          .map(tryDecryptEntry),
      );
      return secrets
        .filter((entry): entry is BrowserCredentialSecret => entry !== null)
        .map(({ password: _password, ...metadata }) => metadata)
        .sort(compareMetadata);
    },

    async read(id: string, scope: BrowserCredentialScope): Promise<BrowserCredentialSecret | null> {
      if (!(await encryptionIsAvailable())) {
        return null;
      }
      const document = await loadDocument();
      const entry = document.entries.find(
        (candidate) => candidate.id === id && credentialPathsEqual(candidate.scope, scope),
      );
      return entry ? tryDecryptEntry(entry) : null;
    },

    async save({ scope, username, password }): Promise<ReadableBrowserCredentialMetadata> {
      if (!scope.project) {
        throw new Error("A project is required to save browser credentials");
      }
      const availability = await input.cipher.availability();
      if (!availability.available) {
        throw new Error(`Browser credential encryption unavailable: ${availability.reason}`);
      }
      const encrypted = await input.cipher.encrypt(JSON.stringify({ username, password }));
      const timestamp = now().toISOString();
      let savedEntry: PersistedEntry | null = null;
      await mutate(async (document) => {
        const decryptedEntries = await Promise.all(
          document.entries.map(async (entry, index) =>
            credentialPathsEqual(entry.scope, scope)
              ? { index, secret: await tryDecryptEntry(entry) }
              : null,
          ),
        );
        const existingIndex =
          decryptedEntries.find((entry) => entry?.secret?.username === username)?.index ?? -1;
        if (existingIndex >= 0) {
          const current = document.entries[existingIndex];
          savedEntry = { ...current, scope, encrypted, updatedAt: timestamp };
          const entries = [...document.entries];
          entries[existingIndex] = savedEntry;
          return { ...document, entries };
        }
        savedEntry = {
          id: createId(),
          scope,
          encrypted,
          createdAt: timestamp,
          updatedAt: timestamp,
          lastUsedAt: null,
        };
        return { ...document, entries: [...document.entries, savedEntry] };
      });
      if (!savedEntry) {
        throw new Error("Browser credential save completed without an entry");
      }
      return metadataForEntry(savedEntry, username);
    },

    async assignProject(id, project): Promise<boolean> {
      let assigned = false;
      await mutate(async (document) => {
        const entry = document.entries.find((candidate) => candidate.id === id);
        if (!entry || entry.scope.project !== null) return document;
        const secret = await tryDecryptEntry(entry);
        if (!secret) return document;
        const scope = { ...entry.scope, project };
        for (const candidate of document.entries) {
          if (credentialPathsEqual(candidate.scope, scope)) {
            const existing = await tryDecryptEntry(candidate);
            if (existing?.username === secret.username) return document;
          }
        }
        assigned = true;
        return {
          ...document,
          entries: document.entries.map((candidate) =>
            candidate.id === id
              ? { ...candidate, scope, updatedAt: now().toISOString() }
              : candidate,
          ),
        };
      });
      return assigned;
    },

    async markUsed(id: string): Promise<void> {
      const timestamp = now().toISOString();
      await mutate(async (document) => ({
        ...document,
        entries: document.entries.map((entry) =>
          entry.id === id ? { ...entry, lastUsedAt: timestamp } : entry,
        ),
      }));
    },

    async remove(id: string, project: BrowserProject): Promise<boolean> {
      let removed = false;
      await mutate(async (document) => {
        const entries = document.entries.filter(
          (entry) =>
            entry.id !== id ||
            (entry.scope.project !== null && !browserProjectsEqual(entry.scope.project, project)),
        );
        removed = entries.length !== document.entries.length;
        return removed ? { ...document, entries } : document;
      });
      return removed;
    },
  };
}

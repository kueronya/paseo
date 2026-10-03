import { create } from "zustand";
import { z } from "zod";

const CredentialFieldAnchorSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().max(100_000),
  height: z.number().positive().max(100_000),
  viewportWidth: z.number().positive().max(100_000),
  viewportHeight: z.number().positive().max(100_000),
});

export type CredentialFieldAnchor = z.infer<typeof CredentialFieldAnchorSchema>;

interface BrowserCredentialPromptBase {
  browserId: string;
  scopeLabel: string;
  path: string;
}

export interface BrowserCredentialOfferPrompt extends BrowserCredentialPromptBase {
  type: "offer";
  offerId: string;
  anchor?: CredentialFieldAnchor;
  accounts: Array<{
    credentialId: string;
    username: string;
  }>;
}

export interface BrowserCredentialSavePrompt extends BrowserCredentialPromptBase {
  type: "save";
  requestId: string;
  username: string;
  isUpdate: boolean;
}

export type BrowserCredentialPrompt = BrowserCredentialOfferPrompt | BrowserCredentialSavePrompt;

export interface BrowserCredentialClearEvent {
  type: "clear";
  browserId: string;
  promptId: string;
}

export type BrowserCredentialRendererEvent = BrowserCredentialPrompt | BrowserCredentialClearEvent;

export type BrowserCredentialActionState =
  | { status: "idle" }
  | { status: "pending"; promptId: string; actionId: string }
  | { status: "error"; promptId: string; message: string };

export type BrowserCredentialAction =
  | { type: "started"; promptId: string; actionId: string }
  | { type: "finished"; promptId: string }
  | { type: "failed"; promptId: string; message: string };

export const initialBrowserCredentialActionState: BrowserCredentialActionState = {
  status: "idle",
};

export function reduceBrowserCredentialAction(
  state: BrowserCredentialActionState,
  action: BrowserCredentialAction,
): BrowserCredentialActionState {
  switch (action.type) {
    case "started":
      return {
        status: "pending",
        promptId: action.promptId,
        actionId: action.actionId,
      };
    case "finished":
      return state.status !== "idle" && state.promptId === action.promptId
        ? initialBrowserCredentialActionState
        : state;
    case "failed":
      return state.status === "pending" && state.promptId === action.promptId
        ? { status: "error", promptId: action.promptId, message: action.message }
        : state;
  }
}

interface BrowserCredentialPromptState {
  promptsByBrowserId: Record<string, BrowserCredentialPrompt | undefined>;
  show(prompt: BrowserCredentialPrompt): void;
  clear(browserId: string, promptId: string): void;
}

function readText(record: Record<string, unknown>, field: string): string | null {
  const value = record[field];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

interface BrowserCredentialPromptBaseFields {
  browserId: string;
  scopeLabel: string;
  path: string;
}

function readPromptBase(record: Record<string, unknown>): BrowserCredentialPromptBaseFields | null {
  const browserId = readText(record, "browserId");
  const scopeLabel = readText(record, "scopeLabel");
  const path = readText(record, "path");
  return browserId && scopeLabel && path?.startsWith("/") ? { browserId, scopeLabel, path } : null;
}

function readOfferAccounts(input: unknown[]): BrowserCredentialOfferPrompt["accounts"] {
  const accounts: BrowserCredentialOfferPrompt["accounts"] = [];
  for (const candidate of input) {
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
      continue;
    }
    const account = candidate as Record<string, unknown>;
    const credentialId = readText(account, "credentialId");
    const username = readText(account, "username");
    if (credentialId && username) {
      accounts.push({ credentialId, username });
    }
  }
  return accounts;
}

function readOfferPrompt(
  record: Record<string, unknown>,
  base: BrowserCredentialPromptBaseFields,
): BrowserCredentialOfferPrompt | null {
  const offerId = readText(record, "offerId");
  if (!offerId || !Array.isArray(record.accounts)) {
    return null;
  }
  const accounts = readOfferAccounts(record.accounts);
  if (accounts.length === 0) return null;
  if (record.anchor === undefined) return { type: "offer", offerId, ...base, accounts };
  const anchor = CredentialFieldAnchorSchema.safeParse(record.anchor);
  return anchor.success ? { type: "offer", offerId, ...base, accounts, anchor: anchor.data } : null;
}

function readSavePrompt(
  record: Record<string, unknown>,
  base: BrowserCredentialPromptBaseFields,
): BrowserCredentialSavePrompt | null {
  const requestId = readText(record, "requestId");
  const username = readText(record, "username");
  if (!requestId || !username || typeof record.isUpdate !== "boolean") {
    return null;
  }
  return { type: "save", requestId, ...base, username, isUpdate: record.isUpdate };
}

export function readBrowserCredentialPrompt(input: unknown): BrowserCredentialPrompt | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  const base = readPromptBase(record);
  if (!base) {
    return null;
  }
  if (record.type === "offer") {
    return readOfferPrompt(record, base);
  }
  if (record.type === "save") {
    return readSavePrompt(record, base);
  }
  return null;
}

export function readBrowserCredentialRendererEvent(
  input: unknown,
): BrowserCredentialRendererEvent | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  if (record.type !== "clear") {
    return readBrowserCredentialPrompt(record);
  }
  const browserId = readText(record, "browserId");
  const promptId = readText(record, "promptId");
  return browserId && promptId ? { type: "clear", browserId, promptId } : null;
}

export function getBrowserCredentialPromptId(prompt: BrowserCredentialPrompt): string {
  return prompt.type === "offer" ? prompt.offerId : prompt.requestId;
}

export const useBrowserCredentialPromptStore = create<BrowserCredentialPromptState>((set) => ({
  promptsByBrowserId: {},
  show: (prompt) => {
    set((state) => ({
      promptsByBrowserId: { ...state.promptsByBrowserId, [prompt.browserId]: prompt },
    }));
  },
  clear: (browserId, id) => {
    set((state) => {
      const current = state.promptsByBrowserId[browserId];
      if (!current || getBrowserCredentialPromptId(current) !== id) {
        return state;
      }
      const promptsByBrowserId = { ...state.promptsByBrowserId };
      delete promptsByBrowserId[browserId];
      return { promptsByBrowserId };
    });
  },
}));

import { app, ipcMain, safeStorage, webContents } from "electron";
import log from "electron-log/main";
import type { PaseoBrowserWebviewRegistry } from "../browser-webviews/registry.js";
import {
  BROWSER_CREDENTIAL_DISCOVER_CHANNEL,
  BROWSER_CREDENTIAL_FILL_RESULT_CHANNEL,
  BROWSER_CREDENTIAL_SUBMITTED_CHANNEL,
  BROWSER_CREDENTIAL_USERNAME_SUBMITTED_CHANNEL,
} from "./channels.js";
import { BrowserCredentials, type BrowserCredentialGuest } from "./controller.js";
import { createBrowserCredentialVault, type BrowserCredentialVault } from "./vault.js";

export { BrowserCredentials } from "./controller.js";

function createElectronCredentialVault(): BrowserCredentialVault {
  return createBrowserCredentialVault({
    userDataPath: app.getPath("userData"),
    cipher: {
      async availability() {
        if (!safeStorage.isEncryptionAvailable()) {
          return { available: false, reason: "encryption-unavailable" };
        }
        if (
          process.platform === "linux" &&
          safeStorage.getSelectedStorageBackend() === "basic_text"
        ) {
          return { available: false, reason: "insecure-linux-store" };
        }
        return { available: true, reason: null };
      },
      async encrypt(value) {
        return safeStorage.encryptString(value).toString("base64");
      },
      async decrypt(value) {
        return safeStorage.decryptString(Buffer.from(value, "base64"));
      },
    },
  });
}

export function registerBrowserCredentials(input: {
  registry: PaseoBrowserWebviewRegistry;
  vault?: BrowserCredentialVault;
}): BrowserCredentials {
  const credentials = new BrowserCredentials({
    registry: input.registry,
    vault: input.vault ?? createElectronCredentialVault(),
    findGuest: (id) => webContents.fromId(id) as BrowserCredentialGuest | null,
    findHost: (id) => webContents.fromId(id) ?? null,
    reportError: (message, error) => log.warn(`[browser-credentials] ${message}`, { error }),
  });

  ipcMain.on(BROWSER_CREDENTIAL_DISCOVER_CHANNEL, (event, rawInput: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      return;
    }
    if (
      typeof rawInput === "object" &&
      rawInput !== null &&
      !Array.isArray(rawInput) &&
      (rawInput as Record<string, unknown>).hasPassword === false
    ) {
      credentials.clearFillOffers(event.sender);
      return;
    }
    void credentials
      .discover(event.sender, event.senderFrame.url)
      .catch((error) => log.warn("[browser-credentials] discovery failed", { error }));
  });
  ipcMain.on(BROWSER_CREDENTIAL_SUBMITTED_CHANNEL, (event, rawInput: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      return;
    }
    void credentials
      .submitted(event.sender, rawInput, event.senderFrame.url)
      .catch((error) => log.warn("[browser-credentials] submission handling failed", { error }));
  });
  ipcMain.on(BROWSER_CREDENTIAL_USERNAME_SUBMITTED_CHANNEL, (event, rawInput: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      return;
    }
    credentials.rememberUsername(event.sender, rawInput, event.senderFrame.url);
  });
  ipcMain.on(BROWSER_CREDENTIAL_FILL_RESULT_CHANNEL, (event, rawInput: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      return;
    }
    credentials.completeFill(event.sender, rawInput, event.senderFrame.url);
  });
  ipcMain.handle("paseo:browser-credentials:fill-offer", (event, rawInput: unknown) =>
    credentials.fill(event.sender.id, rawInput),
  );
  ipcMain.handle("paseo:browser-credentials:respond-save", (event, rawInput: unknown) =>
    credentials.respondToSave(event.sender.id, rawInput),
  );
  ipcMain.handle("paseo:browser-credentials:dismiss", (event, rawInput: unknown) =>
    credentials.dismiss(event.sender.id, rawInput),
  );
  ipcMain.handle("paseo:browser-credentials:list", () => credentials.list());
  ipcMain.handle("paseo:browser-credentials:remove", (_event, id: unknown) =>
    credentials.remove(id),
  );
  return credentials;
}

import { ipcRenderer } from "electron";
import type { BrowserKeyboardPolicy, BrowserShortcutPrefix } from "./policy.js";
import type { BrowserCredentialUsernameTarget } from "../browser-credentials/channels.js";

const POLICY_CHANNEL = "paseo:browser-keyboard-policy";
const POLICY_REQUEST_CHANNEL = "paseo:browser-keyboard-policy-request";
const SHORTCUT_INPUT_CHANNEL = "paseo:browser-shortcut-input";
// Sandboxed Electron preloads cannot require sibling runtime modules. Keep these
// values aligned with browser-credentials/channels.ts.
const BROWSER_CREDENTIAL_DISCOVER_CHANNEL = "paseo:browser-credentials:discover";
const BROWSER_CREDENTIAL_DISCOVER_REQUEST_CHANNEL = "paseo:browser-credentials:discover-request";
const BROWSER_CREDENTIAL_SUBMITTED_CHANNEL = "paseo:browser-credentials:submitted";
const BROWSER_CREDENTIAL_USERNAME_SUBMITTED_CHANNEL =
  "paseo:browser-credentials:username-submitted";
const BROWSER_CREDENTIAL_FILL_CHANNEL = "paseo:browser-credentials:fill";
const BROWSER_CREDENTIAL_FILL_RESULT_CHANNEL = "paseo:browser-credentials:fill-result";

let browserId: string | null = null;
let policy: BrowserShortcutPrefix[] = [];

interface BrowserKeyboardPolicyPayload extends BrowserKeyboardPolicy {
  browserId: string;
}

function matchesPolicy(event: KeyboardEvent): boolean {
  const editable = isEditableTarget(event.target);
  return policy.some((prefix) => {
    if (
      prefix.alt !== event.altKey ||
      prefix.control !== event.ctrlKey ||
      prefix.meta !== event.metaKey ||
      prefix.shift !== event.shiftKey ||
      (prefix.editable === false && editable) ||
      (prefix.repeat === false && event.repeat)
    ) {
      return false;
    }
    if (prefix.key === undefined) {
      return matchesCode(prefix.code, event.code);
    }
    const eventKey = event.key.toLowerCase();
    if (eventKey === prefix.key) {
      return true;
    }
    if (prefix.shift && prefix.shiftedKey !== undefined && eventKey === prefix.shiftedKey) {
      return true;
    }
    return (prefix.alt || prefix.codeFallback === true) && matchesCode(prefix.code, event.code);
  });
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  const element = target as HTMLElement;
  if (element.isContentEditable) {
    return true;
  }
  const tag = element.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select";
}

function matchesCode(prefixCode: string, eventCode: string): boolean {
  if (prefixCode !== "Digit") {
    return prefixCode === eventCode;
  }
  return /^(?:Digit|Numpad)[1-9]$/.test(eventCode);
}

function stageShortcutForward(event: KeyboardEvent): void {
  if (!event.isTrusted || event.defaultPrevented || !browserId || !matchesPolicy(event)) {
    return;
  }

  const shortcutBrowserId = browserId;
  window.addEventListener(
    "keydown",
    (completedEvent) => {
      if (completedEvent !== event || completedEvent.defaultPrevented) {
        return;
      }
      completedEvent.preventDefault();
      ipcRenderer.send(SHORTCUT_INPUT_CHANNEL, {
        alt: completedEvent.altKey,
        browserId: shortcutBrowserId,
        code: completedEvent.code,
        control: completedEvent.ctrlKey,
        key: completedEvent.key,
        meta: completedEvent.metaKey,
        repeat: completedEvent.repeat,
        shift: completedEvent.shiftKey,
      });
    },
    { once: true },
  );
}

window.addEventListener("keydown", stageShortcutForward, { capture: true });

ipcRenderer.on(POLICY_CHANNEL, (_event, value: BrowserKeyboardPolicyPayload) => {
  if (!value || typeof value.browserId !== "string" || !Array.isArray(value.prefixes)) {
    return;
  }
  browserId = value.browserId;
  policy = value.prefixes;
});

ipcRenderer.send(POLICY_REQUEST_CHANNEL);

interface BrowserCredentialFillPayload {
  offerId: string;
  url: string;
  username: string;
  password: string;
  accountUsername: string | null;
}

function isMainFrame(): boolean {
  return window.top === window;
}

function normalizeBrowserCredentialPage(urlValue: string): string | null {
  try {
    const url = new URL(urlValue);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    const path = url.pathname === "/" ? "/" : url.pathname.replace(/\/+$/g, "") || "/";
    return `${url.origin}${path}`;
  } catch {
    return null;
  }
}

function isVisibleInput(input: HTMLInputElement): boolean {
  if (input.hidden || input.type === "hidden") {
    return false;
  }
  const style = window.getComputedStyle(input);
  const bounds = input.getBoundingClientRect();
  return (
    input.getClientRects().length > 0 &&
    bounds.width > 0 &&
    bounds.height > 0 &&
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    style.visibility !== "collapse" &&
    Number(style.opacity) !== 0
  );
}

function isUsableInput(input: HTMLInputElement): boolean {
  return !input.disabled && !input.readOnly && isVisibleInput(input);
}

// Visibility toggles change the input type without changing its credential role.
const observedPasswordInputs = new WeakSet<HTMLInputElement>();

function isPasswordInput(input: HTMLInputElement): boolean {
  if (input.type === "password") {
    observedPasswordInputs.add(input);
    return true;
  }
  return (
    input.type === "text" &&
    (observedPasswordInputs.has(input) ||
      hasAutocompleteToken(input, "current-password") ||
      hasAutocompleteToken(input, "new-password"))
  );
}

function passwordInputs(root: ParentNode): HTMLInputElement[] {
  const inputs = Array.from(root.querySelectorAll<HTMLInputElement>("input"));
  return inputs.filter(isPasswordInput).filter(isUsableInput);
}

function hasAutocompleteToken(input: HTMLInputElement, token: string): boolean {
  return input.autocomplete.toLowerCase().split(/\s+/).includes(token);
}

function credentialPasswordInput(root: ParentNode): HTMLInputElement | null {
  const candidates = passwordInputs(root).filter(
    (input) => !hasAutocompleteToken(input, "new-password"),
  );
  const currentPasswordInputs = candidates.filter((input) =>
    hasAutocompleteToken(input, "current-password"),
  );
  if (currentPasswordInputs.length === 1) {
    return currentPasswordInputs[0];
  }
  return currentPasswordInputs.length === 0 && candidates.length === 1 ? candidates[0] : null;
}

function usernameInputForPassword(passwordInput: HTMLInputElement): HTMLInputElement | null {
  const root = passwordInput.form ?? document;
  const inputs = Array.from(root.querySelectorAll<HTMLInputElement>("input")).filter(
    isVisibleInput,
  );
  const explicitUsername = inputs.find((input) =>
    input.autocomplete.toLowerCase().split(/\s+/).includes("username"),
  );
  if (explicitUsername) {
    return explicitUsername;
  }
  const passwordIndex = inputs.indexOf(passwordInput);
  const precedingInputs = passwordIndex < 0 ? inputs : inputs.slice(0, passwordIndex);
  for (let index = precedingInputs.length - 1; index >= 0; index -= 1) {
    if (precedingInputs[index].type === "email") {
      return precedingInputs[index];
    }
  }
  for (let index = precedingInputs.length - 1; index >= 0; index -= 1) {
    const candidate = precedingInputs[index];
    if (candidate.type === "text" && !isPasswordInput(candidate)) {
      return candidate;
    }
  }
  return null;
}

function usernameInputForAccountStep(form: HTMLFormElement): HTMLInputElement | null {
  const inputs = Array.from(form.querySelectorAll<HTMLInputElement>("input")).filter(isUsableInput);
  const explicitUsername = inputs.find((input) => hasAutocompleteToken(input, "username"));
  if (explicitUsername) {
    return explicitUsername;
  }
  const emailInputs = inputs.filter((input) => input.type === "email");
  if (emailInputs.length === 1) {
    return emailInputs[0];
  }
  const semanticUsernameInputs = inputs.filter(
    (input) =>
      (input.type === "text" || input.type === "") &&
      /(?:user(?:name)?|email|login|account)/i.test(`${input.name}\0${input.id}`),
  );
  return semanticUsernameInputs.length === 1 ? semanticUsernameInputs[0] : null;
}

function credentialUsernameTarget(
  passwordInput: HTMLInputElement,
): BrowserCredentialUsernameTarget {
  const usernameInput = usernameInputForPassword(passwordInput);
  if (usernameInput && isUsableInput(usernameInput)) {
    return { kind: "editable" };
  }
  const username = usernameInput?.value.trim();
  return username ? { kind: "fixed", username } : { kind: "absent" };
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

let lastCredentialDiscoveryKey: string | null = null;
let discoveryTimer: number | null = null;
let credentialInteraction: HTMLInputElement | null = null;
let fillingCredential = false;

function credentialAnchor(passwordInput: HTMLInputElement) {
  const input = credentialInteraction;
  const matchesLogin = input === passwordInput || input === usernameInputForPassword(passwordInput);
  if (!input || !matchesLogin || !isUsableInput(input)) {
    return null;
  }
  const { x, y, width, height } = input.getBoundingClientRect();
  if (x + width <= 0 || y + height <= 0 || x >= window.innerWidth || y >= window.innerHeight) {
    return null;
  }
  return {
    x,
    y,
    width,
    height,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  };
}

function discoverCredentials(): void {
  discoveryTimer = null;
  if (!isMainFrame()) {
    return;
  }
  const page = normalizeBrowserCredentialPage(window.location.href);
  if (!page) {
    return;
  }
  const passwordInput = credentialPasswordInput(document);
  const anchor = passwordInput ? credentialAnchor(passwordInput) : null;
  const discovery = passwordInput
    ? {
        hasPassword: true,
        usernameTarget: credentialUsernameTarget(passwordInput),
        ...(anchor ? { anchor } : {}),
      }
    : { hasPassword: false };
  const discoveryKey = `${page}\0${JSON.stringify(discovery)}`;
  if (discoveryKey === lastCredentialDiscoveryKey) {
    return;
  }
  lastCredentialDiscoveryKey = discoveryKey;
  ipcRenderer.send(BROWSER_CREDENTIAL_DISCOVER_CHANNEL, discovery);
}

function scheduleCredentialDiscovery(): void {
  if (discoveryTimer !== null) {
    return;
  }
  // Keep a bounded delay even when unrelated page mutations never stop.
  discoveryTimer = window.setTimeout(discoverCredentials, 75);
}

function handleCredentialInteraction(event: Event): void {
  if (!event.isTrusted || fillingCredential) {
    return;
  }
  const passwordInput = credentialPasswordInput(document);
  const target = event.target;
  const matchesLogin =
    passwordInput &&
    (target === passwordInput || target === usernameInputForPassword(passwordInput));
  credentialInteraction = matchesLogin && target instanceof HTMLInputElement ? target : null;
  // A click on an already focused field must reopen a dismissed offer.
  lastCredentialDiscoveryKey = null;
  scheduleCredentialDiscovery();
}

function observeCredentialForms(): void {
  if (!isMainFrame()) {
    return;
  }
  scheduleCredentialDiscovery();
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (
        mutation.attributeName === "type" &&
        mutation.oldValue?.toLowerCase() === "password" &&
        mutation.target instanceof HTMLInputElement
      ) {
        observedPasswordInputs.add(mutation.target);
      }
    }
    scheduleCredentialDiscovery();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [
      "autocomplete",
      "class",
      "disabled",
      "hidden",
      "readonly",
      "style",
      "type",
      "value",
    ],
  });
  document.addEventListener("focusin", handleCredentialInteraction, { capture: true });
  document.addEventListener("click", handleCredentialInteraction, { capture: true });
  document.addEventListener("scroll", scheduleCredentialDiscovery, {
    capture: true,
    passive: true,
  });
  window.addEventListener("resize", scheduleCredentialDiscovery);
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.isTrusted && event.key === "Escape" && credentialInteraction) {
        credentialInteraction = null;
        lastCredentialDiscoveryKey = null;
        scheduleCredentialDiscovery();
      }
    },
    { capture: true },
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", observeCredentialForms, { once: true });
} else {
  observeCredentialForms();
}

document.addEventListener(
  "submit",
  (event) => {
    if (!isMainFrame() || !event.isTrusted || !(event.target instanceof HTMLFormElement)) {
      return;
    }
    const passwordInput = credentialPasswordInput(event.target);
    if (!passwordInput) {
      if (passwordInputs(event.target).length > 0) {
        return;
      }
      const username = usernameInputForAccountStep(event.target)?.value.trim() ?? "";
      if (username) {
        ipcRenderer.send(BROWSER_CREDENTIAL_USERNAME_SUBMITTED_CHANNEL, { username });
      }
      return;
    }
    if (passwordInput.value.length === 0) {
      return;
    }
    const usernameInput = usernameInputForPassword(passwordInput);
    const username = usernameInput?.value.trim() ?? "";
    ipcRenderer.send(BROWSER_CREDENTIAL_SUBMITTED_CHANNEL, {
      ...(username ? { username } : {}),
      password: passwordInput.value,
    });
  },
  { capture: true },
);

function fillCredentialInputs(payload: BrowserCredentialFillPayload): boolean {
  const passwordInput = credentialPasswordInput(document);
  if (!passwordInput) {
    return false;
  }
  const usernameInput = usernameInputForPassword(passwordInput);
  if (!usernameInput && payload.accountUsername !== payload.username) {
    return false;
  }
  if (
    usernameInput &&
    !isUsableInput(usernameInput) &&
    usernameInput.value.trim() !== payload.username
  ) {
    return false;
  }
  if (usernameInput && isUsableInput(usernameInput)) {
    setInputValue(usernameInput, payload.username);
  }

  const targetIsCurrent = (): boolean => {
    const samePage =
      normalizeBrowserCredentialPage(window.location.href) ===
      normalizeBrowserCredentialPage(payload.url);
    const samePasswordInput = credentialPasswordInput(document) === passwordInput;
    const sameUsernameInput = usernameInputForPassword(passwordInput) === usernameInput;
    const sameAccount = !usernameInput || usernameInput.value.trim() === payload.username;
    return samePage && samePasswordInput && sameUsernameInput && sameAccount;
  };

  // Input and focus handlers run synchronously and can replace the form or navigate.
  if (!targetIsCurrent()) {
    return false;
  }
  setInputValue(passwordInput, payload.password);
  passwordInput.focus();
  return targetIsCurrent() && passwordInput.value === payload.password;
}

ipcRenderer.on(BROWSER_CREDENTIAL_FILL_CHANNEL, (_event, rawPayload: unknown) => {
  if (!isMainFrame() || typeof rawPayload !== "object" || rawPayload === null) {
    return;
  }
  const payload = rawPayload as Partial<BrowserCredentialFillPayload>;
  const offerId = typeof payload.offerId === "string" ? payload.offerId : null;
  if (
    !offerId ||
    typeof payload.url !== "string" ||
    typeof payload.username !== "string" ||
    typeof payload.password !== "string" ||
    normalizeBrowserCredentialPage(payload.url) !==
      normalizeBrowserCredentialPage(window.location.href)
  ) {
    if (offerId) {
      ipcRenderer.send(BROWSER_CREDENTIAL_FILL_RESULT_CHANNEL, { offerId, filled: false });
    }
    return;
  }
  fillingCredential = true;
  const filled = fillCredentialInputs({
    offerId,
    url: payload.url,
    username: payload.username,
    password: payload.password,
    accountUsername: typeof payload.accountUsername === "string" ? payload.accountUsername : null,
  });
  fillingCredential = false;
  credentialInteraction = null;
  ipcRenderer.send(BROWSER_CREDENTIAL_FILL_RESULT_CHANNEL, {
    offerId,
    filled,
  });
});

ipcRenderer.on(BROWSER_CREDENTIAL_DISCOVER_REQUEST_CHANNEL, () => {
  if (!isMainFrame()) {
    return;
  }
  lastCredentialDiscoveryKey = null;
  scheduleCredentialDiscovery();
});

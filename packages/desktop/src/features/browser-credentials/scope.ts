export interface BrowserCredentialScope {
  kind: "origin" | "service";
  key: string;
  label: string;
  path: string;
}

export function normalizeBrowserCredentialPath(pathname: string): string {
  if (pathname === "/") {
    return pathname;
  }
  const normalized = pathname.replace(/\/+$/g, "");
  return normalized || "/";
}

export function normalizeBrowserCredentialPage(urlValue: string): string | null {
  try {
    const url = new URL(urlValue);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return `${url.origin}${normalizeBrowserCredentialPath(url.pathname)}`;
  } catch {
    return null;
  }
}

export function resolveBrowserCredentialScope(urlValue: string): BrowserCredentialScope | null {
  let url: URL;
  try {
    url = new URL(urlValue);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }

  const path = normalizeBrowserCredentialPath(url.pathname);
  return {
    kind: "origin",
    key: url.origin,
    label: url.host,
    path,
  };
}

export function browserCredentialScopesEqual(
  first: BrowserCredentialScope,
  second: BrowserCredentialScope,
): boolean {
  return first.kind === second.kind && first.key === second.key && first.path === second.path;
}

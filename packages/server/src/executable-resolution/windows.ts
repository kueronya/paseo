import { readdirSync } from "node:fs";
import { extname, join } from "node:path";
import type { ProcessEnvRecord } from "../server/paseo-env.js";

const RESOLUTION_TTL_MS = 60_000;
const MAX_CACHED_RESOLUTIONS = 64;

interface CachedWindowsExecutable {
  path: string;
  expiresAt: number;
}

interface WindowsFindExecutableOptions {
  enumeratePathCandidates: (name: string) => Promise<string[]>;
  probeExecutable: (executablePath: string, timeoutMs: number) => Promise<boolean>;
  exists: (path: string) => boolean;
  localAppData?: string;
  probeTimeoutMs: number;
  env?: ProcessEnvRecord;
}

interface WindowsExecutableExistsOptions {
  exists: (path: string) => boolean;
}

function hasPathSeparator(value: string): boolean {
  return value.includes("/") || value.includes("\\");
}

function enumerateLiteralPathCandidates(executablePath: string): string[] {
  if (extname(executablePath)) {
    return [executablePath];
  }
  return [executablePath, `${executablePath}.exe`, `${executablePath}.cmd`];
}

function enumerateWingetPackageCandidates(
  name: string,
  localAppData: string | undefined,
): string[] {
  if (!localAppData) {
    return [];
  }

  const wingetPackages = join(localAppData, "Microsoft", "WinGet", "Packages");
  let packageDirs: string[];
  try {
    packageDirs = readdirSync(wingetPackages, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return [];
  }

  const exeName = `${name}.exe`;
  return packageDirs.map((packageDir) => join(wingetPackages, packageDir, exeName));
}

async function find(input: string, options: WindowsFindExecutableOptions): Promise<string | null> {
  if (hasPathSeparator(input)) {
    return findFirstProbeable(enumerateLiteralPathCandidates(input), options);
  }

  const pathCandidates = await options.enumeratePathCandidates(input);
  const wingetCandidates = enumerateWingetPackageCandidates(
    input,
    options.localAppData ?? process.env.LOCALAPPDATA,
  ).filter(options.exists);

  return findFirstProbeable([...pathCandidates, ...wingetCandidates], options);
}

async function findFirstProbeable(
  candidates: string[],
  options: WindowsFindExecutableOptions,
): Promise<string | null> {
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    if (!options.exists(candidate)) {
      continue;
    }
    if (await options.probeExecutable(candidate, options.probeTimeoutMs)) {
      return candidate;
    }
  }
  return null;
}

function exists(executablePath: string, options: WindowsExecutableExistsOptions): string | null {
  for (const candidate of enumerateLiteralPathCandidates(executablePath)) {
    if (options.exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function createWindowsExecutableResolver(now: () => number = Date.now) {
  const cache = new Map<string, CachedWindowsExecutable>();
  const pending = new Map<string, Promise<string | null>>();

  async function resolveCached(
    input: string,
    options: WindowsFindExecutableOptions,
    key: string,
  ): Promise<string | null> {
    const cached = cache.get(key);
    const reusable = cached && cached.expiresAt > now() && options.exists(cached.path);
    if (reusable && (await options.probeExecutable(cached.path, options.probeTimeoutMs))) {
      return cached.path;
    }
    cache.delete(key);

    const path = await find(input, options);
    // Refresh successful lookups periodically so new higher-priority installations are found.
    // Missing commands are never cached: installing a provider must make it available immediately.
    if (path) {
      if (cache.size >= MAX_CACHED_RESOLUTIONS) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
      cache.set(key, { path, expiresAt: now() + RESOLUTION_TTL_MS });
    }
    return path;
  }

  return async function resolve(
    input: string,
    options: WindowsFindExecutableOptions,
  ): Promise<string | null> {
    if (hasPathSeparator(input)) return find(input, options);
    const key = JSON.stringify([
      input,
      options.env?.PATH ?? process.env.PATH,
      options.env?.PATHEXT ?? process.env.PATHEXT,
      options.localAppData ?? process.env.LOCALAPPDATA,
      process.cwd(),
      options.probeTimeoutMs,
    ]);
    const active = pending.get(key);
    if (active) return active;
    const resolution = resolveCached(input, options, key);
    pending.set(key, resolution);
    try {
      return await resolution;
    } finally {
      pending.delete(key);
    }
  };
}

export const windowsExecutableResolution = {
  exists,
  find: createWindowsExecutableResolver(),
};

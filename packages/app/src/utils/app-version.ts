import Constants from "expo-constants";
import appPackage from "../../package.json";

const BUILD_LABEL = process.env.EXPO_PUBLIC_PASEO_BUILD_LABEL?.trim().replace(/^\+/, "") || null;

function toVersionOrNull(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }

  return trimmed;
}

export function resolveAppVersion(): string | null {
  const packageVersion = toVersionOrNull(appPackage?.version);
  if (packageVersion) {
    return packageVersion;
  }

  const expoVersion = toVersionOrNull(Constants.expoConfig?.version);
  if (expoVersion) {
    return expoVersion;
  }

  const manifestVersion = toVersionOrNull(
    (Constants as unknown as { manifest?: { version?: unknown } }).manifest?.version,
  );
  if (manifestVersion) {
    return manifestVersion;
  }

  return null;
}

export function resolveAppDisplayVersion(): string | null {
  const version = resolveAppVersion();
  if (!version || !BUILD_LABEL) {
    return version;
  }

  return version.includes("+") ? `${version}.${BUILD_LABEL}` : `${version}+${BUILD_LABEL}`;
}

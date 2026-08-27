import { afterEach, describe, expect, it, vi } from "vitest";

async function loadAppVersion(buildLabel?: string) {
  vi.resetModules();
  if (buildLabel === undefined) {
    vi.stubEnv("EXPO_PUBLIC_PASEO_BUILD_LABEL", "");
  } else {
    vi.stubEnv("EXPO_PUBLIC_PASEO_BUILD_LABEL", buildLabel);
  }
  return import("./app-version");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveAppDisplayVersion", () => {
  it("uses the package version when the build has no label", async () => {
    const { resolveAppDisplayVersion, resolveAppVersion } = await loadAppVersion();

    expect(resolveAppDisplayVersion()).toBe(resolveAppVersion());
  });

  it("appends the custom build label without changing the compatibility version", async () => {
    const { resolveAppDisplayVersion, resolveAppVersion } = await loadAppVersion("custom");

    expect(resolveAppVersion()).toBe("0.6.1");
    expect(resolveAppDisplayVersion()).toBe("0.6.1+custom");
  });

  it("accepts a label with a leading plus", async () => {
    const { resolveAppDisplayVersion } = await loadAppVersion("+custom");

    expect(resolveAppDisplayVersion()).toBe("0.6.1+custom");
  });
});

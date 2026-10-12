import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const appDirectory = path.resolve(import.meta.dirname, "..");

function runConfigScript(script: string, environment: Partial<NodeJS.ProcessEnv> = {}) {
  const output = execFileSync(process.execPath, ["-e", script], {
    cwd: appDirectory,
    encoding: "utf8",
    env: { ...process.env, ...environment },
  });
  return JSON.parse(output);
}

describe("Android AsyncStorage configuration", () => {
  it("writes a 64 MiB database limit into Gradle properties", () => {
    const output = execFileSync(
      process.execPath,
      [
        "-e",
        `
          const plugin = require("./plugins/with-android-async-storage-size");
          const config = plugin({ name: "Paseo", slug: "paseo" }, 64);
          const mod = config.mods.android.gradleProperties;
          mod({ ...config, modResults: [], modRequest: {}, modRawConfig: config })
            .then((result) => process.stdout.write(JSON.stringify(result.modResults)));
        `,
      ],
      { cwd: appDirectory, encoding: "utf8" },
    );

    expect(JSON.parse(output)).toEqual([
      { type: "property", key: "AsyncStorage_db_size_in_MB", value: "64" },
    ]);
  });
});

describe("Android TV configuration", () => {
  it.each([
    ["shield", "Paseo TV", "sh.paseo.tv"],
    ["shield-development", "Paseo TV Debug", "sh.paseo.tv.debug"],
  ])(
    "gives %s its own landscape app and removes upstream cloud configuration",
    (variant, name, packageId) => {
      const config = runConfigScript(
        `
        const { getConfig } = require("@expo/config");
        const { exp } = getConfig(process.cwd());
        process.stdout.write(JSON.stringify(exp));
      `,
        {
          APP_VARIANT: variant,
          PASEO_FDROID_BUILD: "0",
          GOOGLE_SERVICES_FILE_PROD: "/must-not-use/google-services.json",
          GOOGLE_SERVICES_FILE_DEBUG: "/must-not-use/google-services.debug.json",
        },
      );

      expect(config.name).toBe(name);
      expect(config.android.package).toBe(packageId);
      expect(config.scheme).toBe(packageId);
      expect(config.orientation).toBe("landscape");
      expect(config.extra.tvBuild).toBe(true);
      expect(config.android.blockedPermissions).toEqual(["android.permission.CAMERA"]);
      expect(config.android.permissions).toContain("android.permission.RECORD_AUDIO");
      expect(config.android.googleServicesFile).toBeUndefined();
      expect(config.ios.googleServicesFile).toBeUndefined();
      expect(config.owner).toBeUndefined();
      expect(config.extra.eas).toBeUndefined();
      expect(config.plugins).not.toContain("expo-notifications");
      expect(config.plugins).not.toContainEqual(expect.arrayContaining(["expo-notifications"]));
      expect(config.plugins).not.toContainEqual(expect.arrayContaining(["expo-camera"]));
    },
  );

  it.each([
    ["production", "sh.paseo"],
    ["development", "sh.paseo.debug"],
  ])("preserves %s phone identity and orientation", (variant, packageId) => {
    const config = runConfigScript(
      `
        const { getConfig } = require("@expo/config");
        const { exp } = getConfig(process.cwd());
        process.stdout.write(JSON.stringify(exp));
      `,
      { APP_VARIANT: variant, PASEO_FDROID_BUILD: "0" },
    );

    expect(config.android.package).toBe(packageId);
    expect(config.scheme).toBe("paseo");
    expect(config.orientation).toBe("portrait");
    expect(config.extra.tvBuild).toBe(false);
    expect(config.owner).toBe("getpaseo");
    expect(config.extra.eas.projectId).toBe("0e7f65ce-0367-46c8-a238-2b65963d235a");
  });

  it("adds TV launch support once while preserving deep links and unrelated hardware features", () => {
    const manifest = runConfigScript(`
      const plugin = require("./plugins/with-android-tv");
      const config = plugin({ name: "Paseo TV", slug: "paseo-tv" });
      const mod = config.mods.android.manifest;
      const manifest = {
        "uses-feature": [
          { $: { "android:name": "android.hardware.touchscreen", "android:required": "true" } },
          { $: { "android:name": "android.hardware.touchscreen", "android:required": "true" } },
          { $: { "android:name": "android.hardware.wifi", "android:required": "false" } },
        ],
        application: [{
          $: {},
          activity: [{
            $: { "android:name": ".MainActivity", "android:screenOrientation": "portrait" },
            "intent-filter": [
              {
                action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
                category: [{ $: { "android:name": "android.intent.category.LAUNCHER" } }],
              },
              {
                action: [{ $: { "android:name": "android.intent.action.VIEW" } }],
                data: [{ $: { "android:scheme": "sh.paseo.tv" } }],
              },
            ],
          }],
        }],
      };
      const modConfig = { ...config, modResults: { manifest }, modRequest: {}, modRawConfig: config };
      mod(modConfig).then(first => mod(first)).then(second => {
        process.stdout.write(JSON.stringify(second.modResults.manifest));
      });
    `);

    const application = manifest.application[0];
    const activity = application.activity[0];
    expect(application.$["android:banner"]).toBe("@drawable/paseo_tv_banner");
    expect(activity.$["android:banner"]).toBe("@drawable/paseo_tv_banner");
    expect(activity.$["android:screenOrientation"]).toBe("landscape");
    expect(activity["intent-filter"]).toEqual([
      {
        action: [{ $: { "android:name": "android.intent.action.MAIN" } }],
        category: [
          { $: { "android:name": "android.intent.category.LAUNCHER" } },
          { $: { "android:name": "android.intent.category.LEANBACK_LAUNCHER" } },
        ],
      },
      {
        action: [{ $: { "android:name": "android.intent.action.VIEW" } }],
        data: [{ $: { "android:scheme": "sh.paseo.tv" } }],
      },
    ]);
    expect(manifest["uses-feature"]).toEqual([
      { $: { "android:name": "android.hardware.wifi", "android:required": "false" } },
      { $: { "android:name": "android.software.leanback", "android:required": "true" } },
      { $: { "android:name": "android.hardware.touchscreen", "android:required": "false" } },
      { $: { "android:name": "android.hardware.camera", "android:required": "false" } },
      { $: { "android:name": "android.hardware.camera.any", "android:required": "false" } },
      { $: { "android:name": "android.hardware.camera.autofocus", "android:required": "false" } },
      { $: { "android:name": "android.hardware.microphone", "android:required": "false" } },
    ]);
  });

  it.each([
    [{}, "application"],
    [{ application: [{ $: {}, activity: [] }] }, "MainActivity"],
  ])("fails clearly when a required %s manifest entry is missing", (manifest, entry) => {
    const failure = runConfigScript(`
      const plugin = require("./plugins/with-android-tv");
      const config = plugin({ name: "Paseo TV", slug: "paseo-tv" });
      const mod = config.mods.android.manifest;
      mod({ ...config, modResults: { manifest: ${JSON.stringify(manifest)} }, modRequest: {}, modRawConfig: config })
        .catch(error => process.stdout.write(JSON.stringify(error.message)));
    `);

    expect(failure).toBe(
      `Could not configure Android TV without ${entry === "application" ? "an application" : "a MainActivity"} manifest entry`,
    );
  });

  it("passes an absolute Expo bundle entry once for Windows monorepo builds", () => {
    const result = runConfigScript(`
      const plugin = require("./plugins/with-android-tv");
      const config = plugin({ name: "Paseo TV", slug: "paseo-tv" });
      const mod = config.mods.android.appBuildGradle;
      const input = { ...config, modResults: { language: "groovy", contents: 'react {\\n    bundleCommand = "export:embed"\\n}' }, modRequest: {}, modRawConfig: config };
      mod(input).then(first => mod(first)).then(result => process.stdout.write(JSON.stringify(result.modResults.contents)));
    `);
    expect(result).toContain('"--entry-file", entryFile.get().asFile.absolutePath');
    expect(result).toContain('entryFile = file("../../index.tv.ts")');
    expect(result).toContain('hermesFlags = ["-Og", "-output-source-map"]');
    expect(result).toContain('"--max-workers", "2"');
    expect(result.match(/extraPackagerArgs\.addAll/g)).toHaveLength(1);
  });

  it("copies the home-screen banner to an xhdpi Android resource", () => {
    const platformProjectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-tv-config-"));
    try {
      runConfigScript(
        `
          const plugin = require("./plugins/with-android-tv");
          const config = plugin({ name: "Paseo TV", slug: "paseo-tv" });
          const mod = config.mods.android.dangerous;
          mod({ ...config, modResults: {}, modRequest: {
            projectRoot: process.cwd(), platformProjectRoot: process.env.PASEO_TV_TEST_PROJECT_ROOT,
          }, modRawConfig: config }).then(() => process.stdout.write("null"));
        `,
        { PASEO_TV_TEST_PROJECT_ROOT: platformProjectRoot },
      );

      const resource = fs.readFileSync(
        path.join(platformProjectRoot, "app/src/main/res/drawable-xhdpi/paseo_tv_banner.png"),
      );
      const banner = fs.readFileSync(
        path.join(appDirectory, "assets/images/android-tv-banner.png"),
      );
      expect(resource.equals(banner)).toBe(true);
      expect(resource.subarray(1, 4).toString("ascii")).toBe("PNG");
      expect(resource.readUInt32BE(16)).toBe(320);
      expect(resource.readUInt32BE(20)).toBe(180);
    } finally {
      fs.rmSync(platformProjectRoot, { recursive: true, force: true });
    }
  });
});

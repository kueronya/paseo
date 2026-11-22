const fs = require("node:fs/promises");
const path = require("node:path");
const {
  withAndroidManifest,
  withAppBuildGradle,
  withDangerousMod,
} = require("expo/config-plugins");

const MAIN_ACTION = "android.intent.action.MAIN";
const TV_LAUNCHER_CATEGORY = "android.intent.category.LEANBACK_LAUNCHER";
const TV_FEATURES = [
  ["android.software.leanback", "true"],
  ["android.hardware.touchscreen", "false"],
  ["android.hardware.camera", "false"],
  ["android.hardware.camera.any", "false"],
  ["android.hardware.camera.autofocus", "false"],
  ["android.hardware.microphone", "false"],
];

function withAndroidTv(config) {
  config = withAppBuildGradle(config, (modConfig) => {
    const marker = "// Paseo TV bundle entry";
    const anchor = 'bundleCommand = "export:embed"';
    const source = modConfig.modResults.contents;
    if (source.includes(marker)) return modConfig;
    if (modConfig.modResults.language !== "groovy" || !source.includes(anchor)) {
      throw new Error("Could not configure the Android TV Expo bundle entry in app/build.gradle");
    }
    // RN's Windows CLI paths are relative to the app; Expo resolves relative entries
    // against Metro's monorepo root. The final CLI option supplies the absolute entry.
    // Full Hermes optimization of the generated protocol validator exhausted this
    // personal build machine's memory. Keep release JS with the lighter optimizer.
    modConfig.modResults.contents = source.replace(
      anchor,
      `${anchor}\n    ${marker}\n    entryFile = file("../../index.tv.ts")\n    hermesFlags = ["-Og", "-output-source-map"]\n    extraPackagerArgs.addAll(["--entry-file", entryFile.get().asFile.absolutePath, "--max-workers", "2"])`,
    );
    return modConfig;
  });

  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    const application = manifest.application?.[0];
    if (!application) {
      throw new Error("Could not configure Android TV without an application manifest entry");
    }

    const mainActivity = application.activity?.find((activity) => {
      const name = activity.$["android:name"];
      return name === "MainActivity" || name.endsWith(".MainActivity");
    });
    if (!mainActivity) {
      throw new Error("Could not configure Android TV without a MainActivity manifest entry");
    }

    const intentFilters = mainActivity["intent-filter"] ?? [];
    let launcherFilter = intentFilters.find((filter) =>
      filter.action?.some((action) => action.$["android:name"] === MAIN_ACTION),
    );
    if (!launcherFilter) {
      launcherFilter = { action: [{ $: { "android:name": MAIN_ACTION } }], category: [] };
      intentFilters.push(launcherFilter);
    }

    const categories = launcherFilter.category ?? [];
    const otherCategories = categories.filter(
      (category) => category.$["android:name"] !== TV_LAUNCHER_CATEGORY,
    );
    launcherFilter.category = [...otherCategories, { $: { "android:name": TV_LAUNCHER_CATEGORY } }];
    mainActivity["intent-filter"] = intentFilters;
    mainActivity.$["android:screenOrientation"] = "landscape";
    mainActivity.$["android:banner"] = "@drawable/paseo_tv_banner";
    application.$["android:banner"] = "@drawable/paseo_tv_banner";

    const features = manifest["uses-feature"] ?? [];
    const tvFeatureNames = new Set(TV_FEATURES.map(([name]) => name));
    const otherFeatures = features.filter(
      (feature) => !tvFeatureNames.has(feature.$["android:name"]),
    );
    const tvFeatures = TV_FEATURES.map(([name, required]) => ({
      $: { "android:name": name, "android:required": required },
    }));
    manifest["uses-feature"] = [...otherFeatures, ...tvFeatures];
    return modConfig;
  });

  return withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const bannerPath = path.join(
        modConfig.modRequest.projectRoot,
        "assets",
        "images",
        "android-tv-banner.png",
      );
      const drawableDirectory = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "res",
        "drawable-xhdpi",
      );
      await fs.mkdir(drawableDirectory, { recursive: true });
      await fs.copyFile(bannerPath, path.join(drawableDirectory, "paseo_tv_banner.png"));
      return modConfig;
    },
  ]);
}

module.exports = withAndroidTv;

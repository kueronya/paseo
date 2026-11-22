import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appRoot = path.join(root, "packages/app");
const androidRoot = path.join(appRoot, "android");
const flags = new Set(process.argv.slice(2));
for (const flag of flags) {
  if (flag !== "--development" && flag !== "--prebuild-only" && flag !== "--emulator") {
    throw new Error(`Unknown Android TV build option: ${flag}`);
  }
}
const development = flags.has("--development");
const prebuildOnly = flags.has("--prebuild-only");
const emulator = flags.has("--emulator");
const npmCli = process.env.npm_execpath;
if (!npmCli) {
  throw new Error("Run this build with npm run android:tv.");
}
const env = {
  ...process.env,
  APP_VARIANT: development ? "shield-development" : "shield",
  NODE_ENV: development ? "development" : "production",
  EXPO_PUBLIC_PASEO_BUILD_LABEL: "custom",
  CI: "1",
};

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!prebuildOnly) {
  const sdkRoot = env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT;
  if (!sdkRoot || !existsSync(sdkRoot)) {
    throw new Error("Set ANDROID_HOME to your Android SDK directory before building Paseo TV.");
  }
  if (!env.JAVA_HOME || !existsSync(path.join(env.JAVA_HOME, "bin"))) {
    throw new Error("Set JAVA_HOME to a Java 21 JDK before building Paseo TV.");
  }
  if (process.platform === "win32") {
    const ninjaPath = path.join(sdkRoot, "cmake", env.CMAKE_VERSION ?? "3.22.1", "bin/ninja.exe");
    if (existsSync(ninjaPath)) {
      const version = spawnSync(ninjaPath, ["--version"], { encoding: "utf8", windowsHide: true });
      const match = /^(\d+)\.(\d+)/.exec(version.stdout?.trim() ?? "");
      if (match && Number(match[1]) === 1 && Number(match[2]) < 12) {
        throw new Error(
          `Update ${ninjaPath} to Ninja 1.12 or newer for Windows long paths. See docs/android.md.`,
        );
      }
    }
  }
}

run(process.execPath, [npmCli, "run", "build:app-deps"]);
run(process.execPath, [npmCli, "run", "build:terminal-webview", "--workspace=@getpaseo/app"]);
run(
  process.execPath,
  [
    path.join(root, "node_modules/expo/bin/cli"),
    "prebuild",
    "--platform",
    "android",
    "--clean",
    "--no-install",
  ],
  appRoot,
);

if (!prebuildOnly) {
  const buildType = development ? "debug" : "release";
  const gradleArgs = [
    development ? ":app:assembleDebug" : ":app:assembleRelease",
    `-PreactNativeArchitectures=${emulator ? "x86" : "arm64-v8a"}`,
    "--no-daemon",
    "--max-workers=1",
    "-Dorg.gradle.parallel=false",
  ];
  if (process.platform === "win32") {
    run("cmd.exe", ["/d", "/c", "gradlew.bat", ...gradleArgs], androidRoot);
  } else {
    run(path.join(androidRoot, "gradlew"), gradleArgs, androidRoot);
  }
  const artifactRoot = path.join(root, "artifacts/android-tv");
  mkdirSync(artifactRoot, { recursive: true });
  const apkPath = path.join(
    artifactRoot,
    `paseo-tv${emulator ? "-emulator" : ""}${development ? "-debug" : ""}.apk`,
  );
  copyFileSync(
    path.join(androidRoot, `app/build/outputs/apk/${buildType}/app-${buildType}.apk`),
    apkPath,
  );
  process.stdout.write(`\nPaseo TV APK: ${apkPath}\n`);
}

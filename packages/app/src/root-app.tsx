import { RenderProfile } from "@/utils/render-profiler";
import Constants from "expo-constants";
import { Platform } from "react-native";
import type { ComponentProps } from "react";
import type { ExpoRoot } from "expo-router";
import { RootRouter } from "@/navigation/root-router";
export { RootRouter } from "@/navigation/root-router";

// Keep Expo's platform filtering, route root, and lazy import configuration.
const { ctx: context } = require("expo-router/_ctx") as {
  ctx: ComponentProps<typeof ExpoRoot>["context"];
};

export function RootApp() {
  if (Platform.OS === "android" && Constants.expoConfig?.extra?.tvBuild === true) {
    const { TVApp } = require("./tv/app") as typeof import("./tv/app");
    return <TVApp />;
  }
  return (
    <RenderProfile id="App">
      <RootRouter context={context} />
    </RenderProfile>
  );
}

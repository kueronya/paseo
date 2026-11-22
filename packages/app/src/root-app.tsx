import { RenderProfile } from "@/utils/render-profiler";
import type { ComponentProps } from "react";
import type { ExpoRoot } from "expo-router";
import { RootRouter } from "@/navigation/root-router";
export { RootRouter } from "@/navigation/root-router";

// Keep Expo's platform filtering, route root, and lazy import configuration.
const { ctx: context } = require("expo-router/_ctx") as {
  ctx: ComponentProps<typeof ExpoRoot>["context"];
};

export function RootApp() {
  return (
    <RenderProfile id="App">
      <RootRouter context={context} />
    </RenderProfile>
  );
}

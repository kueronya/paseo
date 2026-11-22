import { requireNativeViewManager } from "expo-modules-core";
import type { ViewProps } from "react-native";

export const TVFocusContainer = requireNativeViewManager<ViewProps & { active: boolean }>(
  "PaseoTVVoice",
);

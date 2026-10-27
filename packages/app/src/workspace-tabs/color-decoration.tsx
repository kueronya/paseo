import { useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { identityTint } from "@/styles/identity-colors";
import type { WorkspaceTabColor } from "./colors";

interface WorkspaceTabColorDecorationProps {
  color: WorkspaceTabColor;
  testID?: string;
}

export function WorkspaceTabColorDecoration({ color, testID }: WorkspaceTabColorDecorationProps) {
  const style = useMemo(() => {
    if (color === "none") return null;
    return [styles.tint, { backgroundColor: identityTint(color) }];
  }, [color]);
  if (!style) return null;
  return <View style={style} pointerEvents="none" testID={testID} />;
}

const styles = StyleSheet.create((theme) => ({
  tint: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: theme.borderRadius.md,
  },
}));

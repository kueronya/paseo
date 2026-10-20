import { useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { identityColor, identityTint } from "@/styles/identity-colors";
import type { WorkspaceTabColor } from "./colors";

interface WorkspaceTabColorDecorationProps {
  color: WorkspaceTabColor;
  variant: "tint" | "line";
  testID?: string;
}

export function WorkspaceTabColorDecoration({
  color,
  variant,
  testID,
}: WorkspaceTabColorDecorationProps) {
  const style = useMemo(() => {
    if (color === "none") return null;
    const backgroundColor = variant === "line" ? identityColor(color) : identityTint(color);
    return [styles[variant], { backgroundColor }];
  }, [color, variant]);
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
  line: {
    position: "absolute",
    bottom: 0,
    left: theme.spacing[2],
    right: theme.spacing[2],
    height: theme.borderWidth[2],
    borderRadius: theme.borderRadius.full,
    zIndex: 3,
  },
}));

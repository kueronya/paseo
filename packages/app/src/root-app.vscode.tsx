import type { ComponentProps } from "react";
import type { ExpoRoot } from "expo-router";
import { RootRouter } from "@/navigation/root-router";
import { useEmbeddedSnapshot, post } from "@/vscode/bridge";
import { View, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";

declare const require: {
  context(
    path: string,
    recursive: boolean,
    pattern: RegExp,
  ): ComponentProps<typeof ExpoRoot>["context"];
};
const context = require.context("./vscode/routes", true, /\.tsx$/);
function connect() {
  post({ type: "command", command: "connect" });
}
function startService() {
  post({ type: "command", command: "startService" });
}
function setPassword() {
  post({ type: "command", command: "setPassword" });
}

export function RootApp() {
  const snapshot = useEmbeddedSnapshot();
  if (!snapshot?.serverId)
    return (
      <View style={styles.connection}>
        <Text style={styles.title}>Paseo</Text>
        <Text style={styles.text}>
          {snapshot?.error ?? "Connect to your Paseo service to open workspaces and chats."}
        </Text>
        <Button onPress={connect}>Connect</Button>
        <Button variant="ghost" onPress={startService}>
          Start service
        </Button>
        <Button variant="ghost" onPress={setPassword}>
          Set password
        </Button>
      </View>
    );
  const endpoint = new URL(snapshot.endpoint);
  Reflect.set(globalThis, "__PASEO_INITIAL_DAEMON_CONNECTION__", {
    listen: endpoint.host,
    useTls: endpoint.protocol === "wss:",
  });
  return <RootRouter key={snapshot.serverId} context={context} initialLocation="/new" />;
}
const styles = StyleSheet.create((theme) => ({
  connection: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
    padding: theme.spacing[4],
    gap: theme.spacing[3],
    justifyContent: "center",
  },
  title: { color: theme.colors.foreground, fontSize: theme.fontSize.lg },
  text: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
}));

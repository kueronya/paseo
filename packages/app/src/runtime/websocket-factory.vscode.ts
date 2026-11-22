import { embeddedWebSocketFactory } from "@/vscode/bridge";
export function createAppWebSocketFactory() {
  return embeddedWebSocketFactory;
}

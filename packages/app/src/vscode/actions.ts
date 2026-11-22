import { post } from "./bridge";
import { checkpointDrafts } from "./drafts";
import type { WebviewMessage } from "../../../vscode/src/messages";

export async function dispatch(message: WebviewMessage): Promise<void> {
  await checkpointDrafts();
  post(message);
}

export function command(name: Extract<WebviewMessage, { type: "command" }>["command"]): void {
  void dispatch({ type: "command", command: name });
}

export function createWorkspace(): void {
  command("createWorkspace");
}

export function showWorkspaces(): void {
  command("showWorkspaces");
}

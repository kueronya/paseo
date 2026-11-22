# Paseo for VS Code

Run Paseo chats in native editor tabs and use the sidebar to browse workspaces. Each workspace opens in its own VS Code window; selecting an already-open workspace focuses that window. The extension connects to your Paseo daemon; your phone and other Paseo clients use the same agent sessions.

## Try the extension

From the repository root:

```sh
npm install
npm run dev:vscode
```

This builds the extension and opens an Extension Development Host window. Select the Paseo activity-bar icon. The sidebar contains workspace navigation and a chat picker; conversations and new chat drafts open in editor tabs.

The extension connects to `ws://127.0.0.1:6767/ws`. Use **Paseo: Connect to daemon** after changing `paseo.daemonUrl` in VS Code settings. **Paseo: Set daemon password** stores a password in VS Code Secret Storage.

The **Workspaces** overview reuses Paseo's project groups, pinned workspaces, status indicators, and display preferences. Search by project, workspace title, branch, or directory. Select a workspace to open or focus its window and chat tab. Selecting a chat in the current workspace opens its editor tab, or focuses the tab if it is already open.

Use **New workspace** in the overview to open Paseo's workspace form. Choose a project and isolation mode, select a model, and send your first prompt. The extension waits for the agent to be created before opening or focusing the workspace's VS Code window. To register the open folder, use **Paseo: Add current folder as workspace**.

**New chat** opens a new editor tab with Paseo's composer, model picker, and permission controls. Each draft has its own tab; sending its first message turns that tab into the conversation. Text drafts are saved through the extension host. Closing an editor tab leaves its agent running.

Selecting another workspace preserves the current window and its tabs. VS Code focuses an existing window for the selected directory, or creates a new window when it is not open. Reopening VS Code restores chat and draft tabs. A window without a matching Paseo workspace starts at the overview. Changing workspaces on another device does not change this window.

To install a VSIX instead of using the development host:

```sh
npm run package:vscode
code --install-extension packages/vscode/dist/paseo-vscode.vsix --force
```

## Start the service

**Paseo: Start service** runs the installed Paseo CLI's `daemon start` command, attaches if that home already has a daemon, and connects to its published address. It never stops or restarts a daemon. Closing VS Code leaves it running.

If `paseo` is not on PATH, set `paseo.cliCommand` to the installed CLI path. The extension also checks standard Paseo Desktop installation paths. `paseo.home` defaults to `~/.paseo`; it does not inherit this checkout's development home.

To start the built source-checkout daemon, first run `npm run build:server`, then set:

```json
{
  "paseo.cliCommand": "node",
  "paseo.cliArgs": ["C:/path/to/paseo/packages/cli/bin/paseo"],
  "paseo.home": "C:/path/to/your/paseo-home"
}
```

Configure that home's listener with the Paseo CLI before starting it if another daemon already uses the default port. See [daemon management](https://github.com/getpaseo/paseo/blob/HEAD/../../public-docs/cli.md#daemon-management).

## Supported scope

- Desktop VS Code with a single filesystem folder per window.
- Direct WebSocket connections. For SSH/WSL/dev containers, install the extension in the workspace environment and run Paseo beside those files. Selecting a workspace assumes daemon paths refer to that environment.
- Text prompts, Markdown replies, expandable tool output, permission decisions and question forms, interrupt, older history, file links, and adding the editor selection to a draft.
- Browser previews, terminals, and Git/PR workflows use VS Code's existing tools. Multi-root windows, direct relay pairing, and Paseo's Electron browser bridge are not supported. Voice and image attachment handoff between webviews are not verified yet.

Only trusted workspaces activate the extension. Daemon and CLI settings have machine scope; workspace content cannot change the executable used to start the service.

## Development

`npm run build:vscode` builds the app dependencies, exports Paseo's Expo web UI with the `vscode` platform overlay, and bundles the extension host. Rebuild, then run **Developer: Reload Window** in the development host to pick up changes. The VSIX contains the UI and client; it does not bundle a daemon or agent provider.

The embedded entry uses the app's `NewWorkspaceScreen`, `AgentConversationPanel`, composer, menus, and providers. The VS Code shell owns workspace selection and chat placement. Transport and AsyncStorage adapters forward to the extension host, keeping credentials in Secret Storage and text drafts outside webview lifetimes. The theme follows VS Code's light/dark setting. Workspace handoffs are persisted before opening the folder and consumed on startup or window focus, because an existing destination window does not restart its extension host.

Expo's browser history adapter cannot own a `vscode-webview:` document URL. The embedded Metro build disables that adapter and bundle splitting; asset URLs use the webview resource base. Keep these overrides isolated from ordinary browser and desktop exports.

In CDP tests, reload with **Developer: Reload Window**. Reloading the workbench document directly leaves native resource handlers alive and can concatenate repeated copies of a webview bundle.

Unit tests live beside the extension's state and timeline code. The daemon-backed integration test is `packages/server/src/server/daemon-e2e/vscode.e2e.test.ts`, included in the existing server integration job. It uses an isolated real daemon and deterministic test providers.

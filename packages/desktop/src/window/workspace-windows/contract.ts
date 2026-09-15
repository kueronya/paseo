export interface WorkspaceWindowSelection {
  serverId: string;
  workspaceId: string;
  route: string;
}

export interface WorkspaceWindowLocation {
  x: number;
  y: number;
}

export interface SharedWindowState {
  revision: number;
  value: string;
}

export interface WorkspaceWindowsBridge {
  windowId: string;
  readState(name: string, seed: string): SharedWindowState;
  commitState(name: string, expectedRevision: number, value: string): SharedWindowState;
  onState(handler: (name: string, state: SharedWindowState) => void): () => void;
  selectWorkspace(selection: WorkspaceWindowSelection, windowIds: string[]): Promise<void>;
  open(
    windowId: string,
    selection: WorkspaceWindowSelection,
    location?: WorkspaceWindowLocation,
    show?: boolean,
  ): Promise<void>;
  focus(windowId: string): Promise<void>;
  reveal(windowId: string, selection: WorkspaceWindowSelection): Promise<void>;
  onWorkspace(handler: (selection: WorkspaceWindowSelection) => void): () => void;
  drop(): Promise<{ windowId: string | null; location: WorkspaceWindowLocation }>;
}

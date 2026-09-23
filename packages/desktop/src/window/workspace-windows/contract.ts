export interface WorkspaceWindowSelection {
  serverId: string;
  workspaceId: string;
  route: string;
}

export interface WorkspaceWindowLocation {
  x: number;
  y: number;
}

export interface WorkspaceWindowDropTarget {
  paneId: string;
  position: "center" | "left" | "right" | "top" | "bottom";
  tabIndex?: number;
}

export interface WorkspaceWindowDragHover {
  requestId: number;
  workspaceKey: string;
  tabId: string;
  point: WorkspaceWindowLocation;
}

export interface WorkspaceWindowDrop {
  windowId: string | null;
  location: WorkspaceWindowLocation;
  target?: WorkspaceWindowDropTarget;
  cancelled?: boolean;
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
  selectWorkspace(
    selection: WorkspaceWindowSelection,
    windowIds: string[],
    options?: { activate: boolean },
  ): Promise<void>;
  open(
    windowId: string,
    selection: WorkspaceWindowSelection,
    location?: WorkspaceWindowLocation,
    show?: boolean,
  ): Promise<void>;
  focus(windowId: string): Promise<void>;
  reveal(windowId: string, selection: WorkspaceWindowSelection): Promise<void>;
  onWorkspace(handler: (selection: WorkspaceWindowSelection) => void): () => void;
  beginDrag(workspaceKey: string, tabId: string): void;
  cancelDrag(): void;
  onDragHover(handler: (hover: WorkspaceWindowDragHover | null) => void): () => void;
  reportDropTarget(requestId: number, target: WorkspaceWindowDropTarget | null): void;
  drop(): Promise<WorkspaceWindowDrop>;
}

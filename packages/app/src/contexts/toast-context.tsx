import { createContext, useContext, useMemo, type ReactNode } from "react";
import { ToastViewport, useToastHost, type ToastApi } from "@/components/toast-host";
import { ToastApiProvider, useToast } from "./toast-api-context";

export { ToastApiProvider, useToast } from "./toast-api-context";

const WorkspaceToastApiContext = createContext<((key: string) => ToastApi) | null>(null);
const ParentToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({
  workspaceKey = null,
  children,
}: {
  workspaceKey?: string | null;
  children: ReactNode;
}) {
  const { api, createWorkspaceApi, toast, dismiss } = useToastHost(workspaceKey);

  return (
    <ToastApiProvider api={api}>
      <WorkspaceToastApiContext.Provider value={createWorkspaceApi}>
        {children}
      </WorkspaceToastApiContext.Provider>
      <ToastViewport toast={toast} onDismiss={dismiss} />
    </ToastApiProvider>
  );
}

export function WorkspaceToastScope({
  workspaceKey,
  children,
}: {
  workspaceKey: string | null;
  children: ReactNode;
}) {
  const parent = useToast();
  const createWorkspaceApi = useContext(WorkspaceToastApiContext);
  const api = useMemo(
    () => (workspaceKey && createWorkspaceApi ? createWorkspaceApi(workspaceKey) : parent),
    [createWorkspaceApi, parent, workspaceKey],
  );
  return (
    <ParentToastContext.Provider value={parent}>
      <ToastApiProvider api={api}>{children}</ToastApiProvider>
    </ParentToastContext.Provider>
  );
}

/** Use for actions whose feedback needs to follow the user out of a workspace, such as archive. */
export function useToastOutsideWorkspace(): ToastApi {
  const parent = useContext(ParentToastContext);
  const toast = useToast();
  return parent ?? toast;
}

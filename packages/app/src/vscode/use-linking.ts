import { useLinking as useBrowserLinking } from "expo-router/build/fork/useLinking";

// VS Code owns the document URL. Expo still supplies the initial navigation
// state, but browser history and incoming document links must stay disabled.
export function useLinking(...[ref, options, onUnhandled]: Parameters<typeof useBrowserLinking>) {
  return useBrowserLinking(ref, { ...options, enabled: false }, onUnhandled);
}

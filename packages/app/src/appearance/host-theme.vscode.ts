import { useSyncExternalStore } from "react";
import { isWeb } from "@/constants/platform";

function readTheme(): "dark" | "light" {
  return isWeb && document.body.classList.contains("vscode-light") ? "light" : "dark";
}
function subscribe(listener: () => void): () => void {
  if (!isWeb) return () => {};
  const observer = new MutationObserver(listener);
  observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
export function useHostTheme(): "dark" | "light" {
  return useSyncExternalStore(subscribe, readTheme);
}

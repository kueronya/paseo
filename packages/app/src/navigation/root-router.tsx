import { useCallback, useState, type ComponentProps } from "react";
import { ExpoRoot } from "expo-router";
import Head from "expo-router/head";
import { QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { queryClient } from "@/data/query-client";
import { I18nProvider } from "@/i18n/provider";
import { installRouteLeavePopStateGuard } from "@/navigation/route-leave-guard";
import { RootErrorBoundary } from "@/components/root-error-boundary";

export function RootRouter({
  context: routes,
  initialLocation,
}: Pick<ComponentProps<typeof ExpoRoot>, "context"> & { initialLocation?: string }) {
  useState(() => {
    installRouteLeavePopStateGuard();
    return true;
  });
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((value) => value + 1), []);

  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <SafeAreaProvider>
          <RootErrorBoundary key={generation} onReload={reload}>
            <Head.Provider>
              {/* Recreate the router at a safe destination before a failed route can mount. */}
              <ExpoRoot
                context={routes}
                location={generation === 0 ? initialLocation : (initialLocation ?? "/open-project")}
              />
            </Head.Provider>
          </RootErrorBoundary>
        </SafeAreaProvider>
      </I18nProvider>
    </QueryClientProvider>
  );
}

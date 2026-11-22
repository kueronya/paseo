import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useMutation } from "@tanstack/react-query";
import { CircleX, Target } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { PlanModeIcon } from "@/agent-controls/icons";
import { AgentControlTrigger } from "./agent-controls/control";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ComposerEditingSession } from "./editing-session";

export type ComposerMode = "plan" | "goal";

export function useComposerModes({
  session,
  provider,
  planEnabled,
  setPlanEnabled,
  onError,
}: {
  session: ComposerEditingSession;
  provider: string | null;
  planEnabled: boolean;
  setPlanEnabled: (enabled: boolean) => Promise<void>;
  onError: (message: string) => void;
}) {
  const entry = useSyncExternalStore(session.subscribe, session.getMode, session.getMode);
  const mode = entry?.provider === provider ? entry.kind : null;
  const currentScope = useRef({ session, provider });
  currentScope.current = { session, provider };
  const mutation = useMutation({
    mutationFn: async (change: {
      next: ReturnType<ComposerEditingSession["getMode"]>;
      previous: ReturnType<ComposerEditingSession["getMode"]>;
      session: ComposerEditingSession;
      provider: string;
      planEnabled: boolean;
      setPlanEnabled: (enabled: boolean) => Promise<void>;
    }) => {
      if (change.next?.kind === "plan" || change.planEnabled || change.previous?.kind === "plan") {
        await change.setPlanEnabled(change.next?.kind === "plan");
      }
    },
    onError: (error, change) => {
      if (change.session.getMode() !== change.next) return;
      change.session.setMode(change.previous);
      if (
        currentScope.current.session === change.session &&
        currentScope.current.provider === change.provider
      )
        onError(error.message);
    },
  });
  const { mutate } = mutation;
  const isPending =
    mutation.isPending &&
    mutation.variables?.session === session &&
    mutation.variables.provider === provider;
  const select = useCallback(
    (kind: ComposerMode | null) => {
      if (isPending || !provider) return;
      const previous = session.getMode();
      if (previous?.provider === provider && previous.kind === kind) return;
      const next = kind === null ? null : { kind, provider };
      session.setMode(next);
      mutate({ next, previous, session, provider, planEnabled, setPlanEnabled });
    },
    [isPending, mutate, provider, session, planEnabled, setPlanEnabled],
  );

  // Provider changes from the command center also replace the composer mode.
  // Wait for our own mutation so a pending acknowledgement cannot undo a selection.
  const previousPlan = useRef<{
    session: ComposerEditingSession;
    provider: string;
    enabled: boolean;
  } | null>(null);
  useEffect(() => {
    if (isPending || !provider) return;
    const previous =
      previousPlan.current?.session === session && previousPlan.current.provider === provider
        ? previousPlan.current.enabled
        : undefined;
    if (planEnabled && previous !== true) session.setMode({ kind: "plan", provider });
    else if (!planEnabled && previous && session.getMode()?.kind === "plan") session.setMode(null);
    previousPlan.current = { session, provider, enabled: planEnabled };
  }, [isPending, planEnabled, provider, session]);
  return { mode, select, isPending };
}

interface ComposerModeControls {
  mode: ComposerMode | null;
  select: (mode: ComposerMode | null) => void;
  disabled: boolean;
}
const ModeContext = createContext<ComposerModeControls | null>(null);
export function useComposerModeControls() {
  return useContext(ModeContext);
}

export function ComposerModeProvider({
  mode,
  select,
  disabled,
  children,
}: ComposerModeControls & { children: ReactNode }) {
  const value = useMemo(() => ({ mode, select, disabled }), [mode, select, disabled]);
  return <ModeContext.Provider value={value}>{children}</ModeContext.Provider>;
}

export function ComposerModeControl({ disabled = false }: { disabled?: boolean }) {
  const controls = useContext(ModeContext);
  const { t } = useTranslation();
  const activeMode = controls?.mode;
  const onPress = useCallback(() => controls?.select(null), [controls]);
  if (!controls || !activeMode) return null;
  const kind = activeMode;
  const label = t(kind === "goal" ? "agentGoals.title" : "composerModes.plan");
  const action = t(kind === "goal" ? "agentGoals.cancelEntry" : "composerModes.clearPlan");
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild triggerRefProp="ref">
        <AgentControlTrigger
          icon={kind === "goal" ? Target : PlanModeIcon}
          hoverIcon={CircleX}
          surface="toolbar"
          label={label}
          open
          onPress={onPress}
          disabled={disabled || controls.disabled}
          accessibilityLabel={action}
          testID={`composer-${kind}-mode`}
        />
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltip}>{action}</Text>
      </TooltipContent>
    </Tooltip>
  );
}
const styles = StyleSheet.create((theme) => ({
  tooltip: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
}));

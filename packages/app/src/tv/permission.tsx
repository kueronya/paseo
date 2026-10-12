import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  ScrollView,
  Text,
  View,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import { useSessionStore } from "@/stores/session-store";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { derivePendingPermissionKey, normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import {
  areQuestionsAnswered,
  buildQuestionFormAnswers,
  parseQuestionFormQuestions,
  questionShowsTextInput,
  resolveDismissLabel,
  shouldSubmitEmptyOnDismiss,
  type QuestionSelections,
  type QuestionOtherTexts,
  type QuestionFormQuestion,
  type QuestionOption,
} from "@/components/question-form-card-core";
import { TVButton } from "./controls";
import { TVDictation } from "./dictation";

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, gap: theme.spacing[3] },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xl,
    fontWeight: theme.fontWeight.medium,
  },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.lg },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.lg },
  content: { gap: theme.spacing[3], paddingVertical: theme.spacing[2] },
  row: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));

export function useTVPermission(serverId: string, agentId: string, client: DaemonClient | null) {
  useEffect(() => {
    if (!client) return;
    const feed = client.observeEvents(["agent_permission_request", "agent_permission_resolved"]);
    feed.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type === "agent_permission_request") {
          const { agentId: requestedAgentId, request } = message.payload;
          const key = derivePendingPermissionKey(requestedAgentId, request);
          useSessionStore.getState().setPendingPermissions(serverId, (current) => {
            const next = new Map(current);
            next.set(key, { key, agentId: requestedAgentId, request });
            return next;
          });
        } else if (message.type === "agent_permission_resolved") {
          const { agentId: resolvedAgentId, requestId } = message.payload;
          clearResolvedPermission(serverId, resolvedAgentId, requestId);
        }
      },
    });
    return () => {
      void feed
        .release()
        .catch((error: unknown) => console.warn("[TV] Permission feed release failed", error));
    };
  }, [client, serverId]);
  return useSessionStore((state) => {
    const session = state.sessions[serverId];
    for (const pending of session?.pendingPermissions.values() ?? []) {
      if (pending.agentId === agentId) return pending.request;
    }
    return session?.agents.get(agentId)?.pendingPermissions[0] ?? null;
  });
}

export function TVPermission({
  serverId,
  agentId,
  request,
  client,
  connected,
}: {
  serverId: string;
  agentId: string;
  request: AgentPermissionRequest;
  client: DaemonClient;
  connected: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [voiceAnswer, setVoiceAnswer] = useState<{ index: number; multiSelect: boolean } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const scrollRef = useRef<ScrollView>(null);
  const position = useRef(0);
  const [selections, setSelections] = useState<QuestionSelections>({});
  const [otherTexts, setOtherTexts] = useState<QuestionOtherTexts>({});
  const questions = useMemo(
    () => (request.kind === "question" ? parseQuestionFormQuestions(request.input) : null),
    [request.input, request.kind],
  );
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const respond = useCallback(
    async (response: AgentPermissionResponse) => {
      if (busy || !connected) return;
      setBusy(true);
      setError(null);
      try {
        await client.respondToPermissionAndWait(agentId, request.id, response);
        clearResolvedPermission(serverId, agentId, request.id);
        // The decision is already acknowledged. Refreshing its remaining metadata is separate
        // from the user action, so a refresh failure cannot invite a duplicate decision.
        void client
          .fetchAgent({ agentId })
          .then((result) => {
            if (result)
              getHostRuntimeStore().acceptAgentSnapshot(
                serverId,
                normalizeAgentSnapshot(result.agent, serverId),
              );
            return result;
          })
          .catch((failure: unknown) =>
            console.warn("[TV] Agent refresh after decision failed", failure),
          );
      } catch (failure) {
        if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [agentId, busy, client, connected, request.id, serverId],
  );
  const speakAnswer = useCallback((index: number, multiSelect: boolean) => {
    setVoiceAnswer({ index, multiSelect });
  }, []);
  const closeDictation = useCallback(() => setVoiceAnswer(null), []);
  const acceptTranscript = useCallback(
    (text: string) => {
      if (!voiceAnswer) return;
      const { index, multiSelect } = voiceAnswer;
      setOtherTexts((current) => ({ ...current, [index]: text }));
      if (!multiSelect) setSelections((current) => ({ ...current, [index]: new Set<number>() }));
    },
    [voiceAnswer],
  );
  const actions = request.actions?.length
    ? request.actions
    : [
        { id: "reject", label: "Deny", behavior: "deny" as const },
        {
          id: "accept",
          label: request.kind === "plan" ? "Implement" : "Allow once",
          behavior: "allow" as const,
        },
      ];
  const detail = permissionDetail(request);
  const disabled = busy || !connected;
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    position.current = event.nativeEvent.contentOffset.y;
  }, []);
  const pageUp = useCallback(
    () => scrollRef.current?.scrollTo({ y: Math.max(0, position.current - 220), animated: true }),
    [],
  );
  const pageDown = useCallback(
    () => scrollRef.current?.scrollTo({ y: position.current + 220, animated: true }),
    [],
  );
  const submitAnswers = useCallback(() => {
    if (!questions) return;
    void respond({
      behavior: "allow",
      updatedInput: {
        ...request.input,
        answers: buildQuestionFormAnswers(questions, selections, otherTexts),
      },
    });
  }, [otherTexts, questions, request.input, respond, selections]);
  const dismiss = useCallback(() => {
    if (!questions) return;
    if (shouldSubmitEmptyOnDismiss(questions)) submitAnswers();
    else void respond({ behavior: "deny", message: "Dismissed by user" });
  }, [questions, respond, submitAnswers]);

  return (
    <View style={styles.root}>
      {voiceAnswer ? (
        <TVDictation
          serverId={serverId}
          client={client}
          onTranscript={acceptTranscript}
          onClose={closeDictation}
        />
      ) : null}
      <Text style={styles.title}>
        {request.title ?? request.name ?? "Agent needs your decision"}
      </Text>
      <Text style={styles.hint}>
        {busy ? "Working…" : "Choose an explicit response with the remote."}
      </Text>
      <ScrollView
        ref={scrollRef}
        onScroll={onScroll}
        scrollEventThrottle={100}
        contentContainerStyle={styles.content}
      >
        {request.description ? <Text style={styles.text}>{request.description}</Text> : null}
        {questions?.map((question, index) => (
          <TVQuestion
            key={question.question}
            question={question}
            index={index}
            disabled={disabled}
            selected={selections[index]}
            otherText={otherTexts[index]}
            setSelections={setSelections}
            setOtherTexts={setOtherTexts}
            speakAnswer={speakAnswer}
          />
        ))}
        {!questions && detail ? <Text style={styles.text}>{detail}</Text> : null}
      </ScrollView>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.row}>
        <TVButton onPress={pageUp}>Page up</TVButton>
        <TVButton onPress={pageDown}>Page down</TVButton>
        {questions ? (
          <>
            <TVButton disabled={disabled} onPress={dismiss}>
              {resolveDismissLabel(questions)}
            </TVButton>
            <TVButton
              disabled={disabled || !areQuestionsAnswered(questions, selections, otherTexts)}
              onPress={submitAnswers}
            >
              Submit answers
            </TVButton>
          </>
        ) : (
          actions
            .filter((action) => request.kind !== "question" || action.behavior === "deny")
            .map((action, index) => (
              <TVPermissionAction
                key={action.id}
                preferred={index === 0}
                disabled={disabled}
                action={action}
                respond={respond}
              />
            ))
        )}
      </View>
    </View>
  );
}

function permissionDetail(request: AgentPermissionRequest): string {
  const detail = request.detail;
  if (detail?.type === "shell") return [detail.cwd, detail.command].filter(Boolean).join("\n");
  if (detail?.type === "edit") {
    const changes =
      detail.unifiedDiff ??
      `Before:\n${detail.oldString ?? ""}\n\nAfter:\n${detail.newString ?? ""}`;
    return `${detail.filePath}\n\n${changes}`;
  }
  if (detail?.type === "write" || detail?.type === "read")
    return `${detail.filePath}\n\n${detail.content ?? ""}`;
  if (detail?.type === "plan") return detail.text;
  if (typeof request.metadata?.planText === "string") return request.metadata.planText;
  return request.input ? JSON.stringify(request.input, null, 2) : "";
}

function TVQuestion({
  question,
  index,
  disabled,
  selected,
  otherText,
  setSelections,
  setOtherTexts,
  speakAnswer,
}: {
  question: QuestionFormQuestion;
  index: number;
  disabled: boolean;
  selected?: ReadonlySet<number>;
  otherText?: string;
  setSelections: Dispatch<SetStateAction<QuestionSelections>>;
  setOtherTexts: Dispatch<SetStateAction<QuestionOtherTexts>>;
  speakAnswer(index: number, multiSelect: boolean): void;
}) {
  const toggle = useCallback(
    (optionIndex: number) => {
      setSelections((current) => {
        const next = new Set(question.multiSelect ? current[index] : []);
        if (next.has(optionIndex)) next.delete(optionIndex);
        else next.add(optionIndex);
        return { ...current, [index]: next };
      });
      if (!question.multiSelect) setOtherTexts((current) => ({ ...current, [index]: "" }));
    },
    [index, question.multiSelect, setOtherTexts, setSelections],
  );
  const speak = useCallback(() => {
    void speakAnswer(index, question.multiSelect);
  }, [index, question.multiSelect, speakAnswer]);
  return (
    <View style={styles.content}>
      <Text style={styles.text}>{question.question}</Text>
      {question.options.map((option, optionIndex) => (
        <TVQuestionOption
          key={option.label}
          option={option}
          index={optionIndex}
          preferred={index === 0 && optionIndex === 0}
          disabled={disabled}
          selected={selected?.has(optionIndex) ?? false}
          toggle={toggle}
        />
      ))}
      {questionShowsTextInput(question) ? (
        <TVButton disabled={disabled} onPress={speak}>
          Speak answer
        </TVButton>
      ) : null}
      {otherText ? <Text style={styles.text}>{otherText}</Text> : null}
    </View>
  );
}

function TVQuestionOption({
  option,
  index,
  preferred,
  disabled,
  selected,
  toggle,
}: {
  option: QuestionOption;
  index: number;
  preferred: boolean;
  disabled: boolean;
  selected: boolean;
  toggle(index: number): void;
}) {
  const choose = useCallback(() => toggle(index), [index, toggle]);
  return (
    <TVButton
      hasTVPreferredFocus={preferred}
      disabled={disabled}
      selected={selected}
      labelLines={3}
      onPress={choose}
    >
      {option.label}
      {option.description ? ` · ${option.description}` : ""}
    </TVButton>
  );
}

function TVPermissionAction({
  action,
  preferred,
  disabled,
  respond,
}: {
  action: NonNullable<AgentPermissionRequest["actions"]>[number];
  preferred: boolean;
  disabled: boolean;
  respond(response: AgentPermissionResponse): Promise<void>;
}) {
  const choose = useCallback(() => {
    void respond(
      action.behavior === "allow"
        ? { behavior: "allow", selectedActionId: action.id }
        : { behavior: "deny", selectedActionId: action.id, message: "Denied by user" },
    );
  }, [action.behavior, action.id, respond]);
  return (
    <TVButton hasTVPreferredFocus={preferred} disabled={disabled} onPress={choose}>
      {action.label}
    </TVButton>
  );
}

function clearResolvedPermission(serverId: string, agentId: string, requestId: string) {
  const store = useSessionStore.getState();
  store.setPendingPermissions(serverId, (current) => {
    const next = new Map(current);
    for (const [key, pending] of next) {
      if (pending.agentId === agentId && pending.request.id === requestId) next.delete(key);
    }
    return next;
  });
  const agent = store.sessions[serverId]?.agents.get(agentId);
  if (agent?.pendingPermissions.some((request) => request.id === requestId)) {
    getHostRuntimeStore().acceptAgentSnapshot(serverId, {
      ...agent,
      pendingPermissions: agent.pendingPermissions.filter((request) => request.id !== requestId),
    });
  }
}

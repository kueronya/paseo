import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { EditingTextInput, type EditingTextInputHandle } from "@/components/ui/text-input";
import {
  ArrowDown,
  ArrowUp,
  CornerDownRight,
  Ellipsis,
  ListEnd,
  Pencil,
  Trash2,
} from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentQueueMutation, QueuedAgentMessage } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useIsCompactFormFactor } from "@/constants/layout";
import { ICON_SIZE, type Theme } from "@/styles/theme";

export type QueuedPromptPresentation = Pick<QueuedAgentMessage, "id" | "text" | "status" | "error">;
export type QueuedPromptAction = Exclude<AgentQueueMutation, { kind: "enqueue" }>;

interface QueuedPromptListProps {
  messages: readonly QueuedPromptPresentation[];
  onAction(action: QueuedPromptAction): Promise<void>;
  isActive?: boolean;
}

interface QueueRowState {
  editingText: string | null;
  pending: boolean;
  error: string | null;
}

type QueueRowEvent =
  | { kind: "edit"; text: string | null }
  | { kind: "pending" }
  | { kind: "success" }
  | { kind: "failure"; error: string };

function queueRowReducer(state: QueueRowState, event: QueueRowEvent): QueueRowState {
  switch (event.kind) {
    case "edit":
      return { ...state, editingText: event.text, error: null };
    case "pending":
      return { ...state, pending: true, error: null };
    case "success":
      return { editingText: null, pending: false, error: null };
    case "failure":
      return { ...state, pending: false, error: event.error };
  }
}

const ThemedEllipsis = withUnistyles(Ellipsis);
const ThemedListEnd = withUnistyles(ListEnd);
const ThemedTrash = withUnistyles(Trash2);
const ThemedPencil = withUnistyles(Pencil);
const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedArrowDown = withUnistyles(ArrowDown);
const ThemedCornerDownRight = withUnistyles(CornerDownRight);
const iconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const editMenuIcon = <ThemedPencil size={ICON_SIZE.sm} uniProps={iconMapping} />;
const moveUpMenuIcon = <ThemedArrowUp size={ICON_SIZE.sm} uniProps={iconMapping} />;
const moveDownMenuIcon = <ThemedArrowDown size={ICON_SIZE.sm} uniProps={iconMapping} />;
const interruptMenuIcon = <ThemedCornerDownRight size={ICON_SIZE.sm} uniProps={iconMapping} />;
const QUEUE_VIEWPORT_MAX_HEIGHT = 160;

function QueuedPromptRow({
  message,
  index,
  count,
  onAction,
  isActive,
}: {
  message: QueuedPromptPresentation;
  index: number;
  count: number;
  onAction: QueuedPromptListProps["onAction"];
  isActive: boolean;
}) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!isActive) setMenuOpen(false);
  }, [isActive]);
  const [state, dispatch] = useReducer(queueRowReducer, {
    editingText: null,
    pending: false,
    error: null,
  });
  const locked = state.pending || message.status === "dispatching";
  const canSend = !locked && message.status === "queued";
  const error = state.error ?? message.error;
  const editingInput = useRef<EditingTextInputHandle | null>(null);

  const act = useCallback(
    async (action: QueuedPromptAction): Promise<void> => {
      if (locked) return;
      dispatch({ kind: "pending" });
      try {
        await onAction(action);
        dispatch({ kind: "success" });
      } catch (failure) {
        dispatch({
          kind: "failure",
          error: failure instanceof Error ? failure.message : t("composer.errors.failedToSend"),
        });
      }
    },
    [locked, onAction, t],
  );

  const steerNow = useCallback(
    () => void act({ kind: "send", messageId: message.id, behavior: "steer" }),
    [act, message.id],
  );
  const interruptNow = useCallback(
    () => void act({ kind: "send", messageId: message.id, behavior: "interrupt" }),
    [act, message.id],
  );
  const startEdit = useCallback(
    () => dispatch({ kind: "edit", text: message.text }),
    [message.text],
  );
  const moveUp = useCallback(
    () => void act({ kind: "move", messageId: message.id, direction: "up" }),
    [act, message.id],
  );
  const moveDown = useCallback(
    () => void act({ kind: "move", messageId: message.id, direction: "down" }),
    [act, message.id],
  );
  const remove = useCallback(
    () => void act({ kind: "remove", messageId: message.id }),
    [act, message.id],
  );
  const cancelEdit = useCallback(() => dispatch({ kind: "edit", text: null }), []);
  const saveEdit = useCallback(() => {
    if (state.editingText === null) return;
    const text = editingInput.current?.getText() ?? state.editingText;
    void act({ kind: "edit", messageId: message.id, text });
  }, [act, message.id, state.editingText]);

  const editText = state.editingText;
  return (
    <View style={styles.item} testID={`queued-message-${message.id}`}>
      <View style={styles.row}>
        <ThemedListEnd size={ICON_SIZE.sm} uniProps={iconMapping} />
        {editText === null ? (
          <Text style={styles.text} numberOfLines={1}>
            {message.text}
          </Text>
        ) : (
          <EditingTextInput
            ref={editingInput}
            accessibilityLabel={t("composer.queue.edit")}
            initialValue={editText}
            multiline
            autoFocus={isActive}
            editable={!locked}
            style={styles.input}
          />
        )}
        {editText === null ? (
          <View style={styles.actions}>
            <Button
              variant="ghost"
              size={isCompact ? "sm" : "xs"}
              leftIcon={CornerDownRight}
              disabled={!canSend}
              loading={locked}
              onPress={steerNow}
            >
              {t("composer.queue.steerNow")}
            </Button>
            <ToolbarButton
              label={t("composer.queue.delete")}
              compact={isCompact}
              disabled={locked}
              onPress={remove}
              testID={`queued-message-delete-${message.id}`}
            >
              <ThemedTrash size={ICON_SIZE.sm} uniProps={iconMapping} />
            </ToolbarButton>
            <DropdownMenu
              compactMode="sheet"
              open={isActive && menuOpen}
              onOpenChange={setMenuOpen}
            >
              <ToolbarButton
                kind="menu"
                label={t("composer.queue.actions")}
                compact={isCompact}
                disabled={locked || !isActive}
              >
                <ThemedEllipsis size={ICON_SIZE.sm} uniProps={iconMapping} />
              </ToolbarButton>
              <DropdownMenuContent align="end" minWidth={220}>
                <DropdownMenuItem disabled={!canSend} onSelect={startEdit} leading={editMenuIcon}>
                  {t("composer.queue.edit")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={locked || index === 0}
                  onSelect={moveUp}
                  leading={moveUpMenuIcon}
                >
                  {t("composer.queue.moveUp")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={locked || index === count - 1}
                  onSelect={moveDown}
                  leading={moveDownMenuIcon}
                >
                  {t("composer.queue.moveDown")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={!canSend}
                  onSelect={interruptNow}
                  leading={interruptMenuIcon}
                >
                  {t("composer.queue.interruptNow")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </View>
        ) : (
          <>
            <Button variant="ghost" size="sm" disabled={locked} onPress={cancelEdit}>
              {t("composer.queue.cancel")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={locked}
              loading={state.pending}
              onPress={saveEdit}
            >
              {t("composer.queue.save")}
            </Button>
          </>
        )}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

export function QueuedPromptList({ messages, onAction, isActive = true }: QueuedPromptListProps) {
  if (messages.length === 0) return null;
  return (
    <ScrollView
      style={styles.list}
      keyboardShouldPersistTaps="handled"
      testID="queued-message-list"
    >
      {messages.map((message, index) => (
        <QueuedPromptRow
          key={message.id}
          message={message}
          index={index}
          count={messages.length}
          onAction={onAction}
          isActive={isActive}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: { maxHeight: QUEUE_VIEWPORT_MAX_HEIGHT, flexGrow: 0, flexShrink: 1 },
  item: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    gap: theme.spacing[1],
  },
  row: {
    minHeight: theme.spacing[8],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 0,
  },
  text: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  input: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    padding: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.sm,
    minHeight: theme.spacing[8],
    maxHeight: theme.spacing[32],
  },
  error: {
    marginLeft: ICON_SIZE.sm + theme.spacing[2],
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
}));

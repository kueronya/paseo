import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Modal, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { TVButton, TVTextInput } from "./controls";

const styles = StyleSheet.create((theme) => ({
  preview: { flex: 1, minWidth: 0, alignItems: "flex-start" },
  editor: {
    flex: 1,
    padding: theme.spacing[6],
    gap: theme.spacing[3],
    backgroundColor: theme.colors.surface0,
  },
  header: { flexDirection: "row", alignItems: "center", gap: theme.spacing[3] },
  title: { flex: 1, color: theme.colors.foreground, fontSize: theme.fontSize.xl },
  input: { flex: 1, textAlignVertical: "top", fontSize: theme.fontSize.xl },
}));

interface TVDraftProps {
  prompt: string;
  onChangeText(text: string): void;
  disabled: boolean;
}

export function TVDraft({ prompt, onChangeText, disabled }: TVDraftProps) {
  const [editing, setEditing] = useState(false);
  const open = useCallback(() => setEditing(true), []);
  const close = useCallback(() => setEditing(false), []);
  return (
    <>
      <TVButton
        style={styles.preview}
        accessibilityLabel="Edit message draft"
        labelLines={3}
        disabled={disabled}
        onPress={open}
      >
        {prompt || "Write a message…"}
      </TVButton>
      {editing ? (
        <TVDraftEditor initialValue={prompt} onChangeText={onChangeText} onClose={close} />
      ) : null}
    </>
  );
}

function TVDraftEditor({
  initialValue,
  onChangeText,
  onClose,
}: {
  initialValue: string;
  onChangeText(text: string): void;
  onClose(): void;
}) {
  const inputRef = useRef<EditingTextInputHandle>(null);
  const closing = useRef(false);
  const focus = useCallback(() => inputRef.current?.focus(), []);
  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    Keyboard.dismiss();
    onClose();
  }, [onClose]);
  useEffect(() => {
    // Android's multiline editor consumes D-pad arrows even after the IME closes.
    // Unmount it on keyboard dismissal so navigation resumes on the draft button.
    const subscription = Keyboard.addListener("keyboardDidHide", close);
    return () => subscription.remove();
  }, [close]);
  return (
    <Modal visible onShow={focus} onRequestClose={close}>
      <View style={styles.editor}>
        <View style={styles.header}>
          <Text style={styles.title}>Edit draft</Text>
          <TVButton onPress={close}>Done</TVButton>
        </View>
        <TVTextInput
          ref={inputRef}
          style={styles.input}
          accessibilityLabel="Message draft"
          initialValue={initialValue}
          onChangeText={onChangeText}
          multiline
          returnKeyType="done"
          submitBehavior="blurAndSubmit"
          onSubmitEditing={close}
        />
      </View>
    </Modal>
  );
}

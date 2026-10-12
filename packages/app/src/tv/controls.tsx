import { useCallback, useMemo, useState, type PropsWithChildren, type Ref } from "react";
import {
  Pressable,
  Text,
  type PressableProps,
  type PressableStateCallbackType,
  type View,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { EditingTextInput, type EditingTextInputProps } from "@/components/ui/text-input";

const styles = StyleSheet.create((theme) => ({
  button: {
    minHeight: 48,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[2],
    borderColor: "transparent",
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
  },
  selected: { backgroundColor: theme.colors.surface3, borderColor: theme.colors.accentBright },
  focused: { borderColor: theme.colors.foreground },
  disabled: { opacity: theme.opacity[50] },
  label: { color: theme.colors.foreground, fontSize: theme.fontSize.lg, flexShrink: 1 },
  input: {
    minHeight: 52,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[2],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
  },
}));

export function TVButton({
  children,
  selected = false,
  disabled: disabledProp = false,
  labelLines = 1,
  onFocus,
  onBlur,
  style,
  ref,
  ...props
}: PropsWithChildren<
  PressableProps & { selected?: boolean; labelLines?: number; ref?: Ref<View> }
>) {
  const disabled = disabledProp === true;
  const [focused, setFocused] = useState(false);
  const accessibilityState = useMemo(() => ({ disabled, selected }), [disabled, selected]);
  const handleFocus = useCallback<NonNullable<PressableProps["onFocus"]>>(
    (event) => {
      setFocused(true);
      onFocus?.(event);
    },
    [onFocus],
  );
  const handleBlur = useCallback<NonNullable<PressableProps["onBlur"]>>(
    (event) => {
      setFocused(false);
      onBlur?.(event);
    },
    [onBlur],
  );
  const buttonStyle = useCallback(
    (state: PressableStateCallbackType) => [
      styles.button,
      selected ? styles.selected : null,
      disabled ? styles.disabled : null,
      typeof style === "function" ? style(state) : style,
      focused && !disabled ? styles.focused : null,
    ],
    [disabled, focused, selected, style],
  );
  return (
    <Pressable
      {...props}
      ref={ref}
      accessibilityRole="button"
      accessible={!disabled}
      accessibilityState={accessibilityState}
      disabled={disabled}
      focusable={!disabled}
      tabIndex={disabled ? -1 : 0}
      onFocus={handleFocus}
      onBlur={handleBlur}
      style={buttonStyle}
    >
      <Text numberOfLines={labelLines} style={styles.label}>
        {children}
      </Text>
    </Pressable>
  );
}

export function TVTextInput({
  onFocus,
  onBlur,
  style,
  editable = true,
  ...props
}: EditingTextInputProps) {
  const [focused, setFocused] = useState(false);
  const handleFocus = useCallback<NonNullable<EditingTextInputProps["onFocus"]>>(
    (event) => {
      setFocused(true);
      onFocus?.(event);
    },
    [onFocus],
  );
  const handleBlur = useCallback<NonNullable<EditingTextInputProps["onBlur"]>>(
    (event) => {
      setFocused(false);
      onBlur?.(event);
    },
    [onBlur],
  );
  return (
    <EditingTextInput
      {...props}
      editable={editable}
      focusable={editable}
      onFocus={handleFocus}
      onBlur={handleBlur}
      style={[styles.input, style, focused && editable ? styles.focused : null]}
    />
  );
}

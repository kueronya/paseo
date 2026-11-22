import { useCallback, useMemo, useState, type PropsWithChildren, type Ref } from "react";
import { Text, View, type PressableProps, type PressableStateCallbackType } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  EditingTextInput,
  type EditingTextInputHandle,
  type EditingTextInputProps,
} from "@/components/ui/text-input";
import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import { useMenuContext } from "@/components/ui/menu";
import { PressHighlight } from "@/components/ui/press-highlight";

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
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    marginTop: theme.spacing[1],
    textAlign: "center",
  },
  menu: { padding: theme.spacing[2], gap: theme.spacing[2] },
  menuAction: { alignItems: "flex-start" },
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
  description,
  onFocus,
  onBlur,
  style,
  ref,
  ...props
}: PropsWithChildren<
  PressableProps & {
    selected?: boolean;
    labelLines?: number;
    description?: string;
    ref?: Ref<View>;
  }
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
    <PressHighlight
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
      {description ? (
        <Text numberOfLines={2} style={styles.description}>
          {description}
        </Text>
      ) : null}
    </PressHighlight>
  );
}

export function TVTextInput({
  onFocus,
  onBlur,
  style,
  editable = true,
  ref,
  ...props
}: EditingTextInputProps & { ref?: Ref<EditingTextInputHandle> }) {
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
      ref={ref}
      editable={editable}
      focusable={editable}
      onFocus={handleFocus}
      onBlur={handleBlur}
      style={[styles.input, style, focused && editable ? styles.focused : null]}
    />
  );
}

export function TVMenu({
  label = "More",
  accessibilityLabel = label,
  children,
}: PropsWithChildren<{ label?: string; accessibilityLabel?: string }>) {
  return (
    <DropdownMenu>
      <TVMenuTrigger label={label} accessibilityLabel={accessibilityLabel} />
      <DropdownMenuContent align="end" width={320}>
        <View style={styles.menu}>{children}</View>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TVMenuTrigger({
  label,
  accessibilityLabel,
}: {
  label: string;
  accessibilityLabel: string;
}) {
  const { open, setOpen, triggerRef } = useMenuContext("TVMenuTrigger");
  const toggle = useCallback(() => setOpen(!open), [open, setOpen]);
  return (
    <TVButton
      ref={triggerRef}
      collapsable={false}
      accessibilityLabel={accessibilityLabel}
      selected={open}
      onPress={toggle}
    >
      {label}
    </TVButton>
  );
}

export function TVMenuAction({
  children,
  onSelect,
  disabled,
  preferred = false,
}: PropsWithChildren<{ onSelect(): void; disabled?: boolean; preferred?: boolean }>) {
  const { selectItem } = useMenuContext("TVMenuAction");
  const select = useCallback(() => selectItem(onSelect, true), [onSelect, selectItem]);
  return (
    <TVButton
      style={styles.menuAction}
      disabled={disabled}
      hasTVPreferredFocus={preferred}
      onPress={select}
    >
      {children}
    </TVButton>
  );
}

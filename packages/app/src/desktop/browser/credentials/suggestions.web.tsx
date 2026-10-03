import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { MenuRoot, MenuItem, MenuLabel, type Rect } from "@/components/ui/menu";
import { MenuPage } from "@/components/ui/menu/menu-item";
import { AnchoredSurface } from "@/components/ui/menu/menu-overlay";
import { getResidentBrowserWebview } from "@/desktop/browser/resident-webviews";
import { getOverlayRoot, OverlayLayerProvider, useOverlayLayer } from "@/lib/overlay-root";
import type { BrowserCredentialSuggestionsProps } from "./suggestions";

function AccountSuggestion({
  account,
  pendingAction,
  onFill,
}: Pick<BrowserCredentialSuggestionsProps, "pendingAction" | "onFill"> & {
  account: BrowserCredentialSuggestionsProps["accounts"][number];
}) {
  const select = useCallback(() => onFill(account.credentialId), [account.credentialId, onFill]);
  return (
    <MenuItem
      onSelect={select}
      closeOnSelect={false}
      disabled={pendingAction !== null}
      status={pendingAction === account.credentialId ? "pending" : "idle"}
    >
      {account.username}
    </MenuItem>
  );
}

export function BrowserCredentialSuggestions({
  browserId,
  anchor,
  accounts,
  pendingAction,
  error,
  onFill,
  onDismiss,
}: BrowserCredentialSuggestionsProps) {
  const { t } = useTranslation();
  const layer = useOverlayLayer("floating");
  const [rect, setRect] = useState<Rect | null>(null);
  const anchorRef = useRef<View>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayStyle = useMemo<CSSProperties>(
    () => ({ position: "fixed", inset: 0, pointerEvents: "none", zIndex: layer }),
    [layer],
  );
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onDismiss();
      }
    },
    [onDismiss],
  );
  const onOpenChange = useCallback(
    (open: boolean) => {
      if (!open) onDismiss();
    },
    [onDismiss],
  );

  useLayoutEffect(() => {
    const webview = getResidentBrowserWebview(browserId);
    if (!webview) return;
    const update = () => {
      const bounds = webview.getBoundingClientRect();
      if (bounds.width <= 1 || bounds.height <= 1) {
        setRect(null);
        return;
      }
      const scaleX = bounds.width / anchor.viewportWidth;
      const scaleY = bounds.height / anchor.viewportHeight;
      setRect({
        x: bounds.x + anchor.x * scaleX,
        y: bounds.y + anchor.y * scaleY,
        width: anchor.width * scaleX,
        height: anchor.height * scaleY,
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(webview);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target))
        onDismiss();
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      document.removeEventListener("pointerdown", dismissOutside, true);
    };
  }, [anchor, browserId, onDismiss]);

  if (!rect) return null;
  return createPortal(
    <OverlayLayerProvider layer={layer}>
      <div ref={containerRef} style={overlayStyle} onKeyDown={onKeyDown}>
        <MenuRoot open onOpenChange={onOpenChange} dismissKeyboardOnOpen={false}>
          <AnchoredSurface
            open
            onClose={onDismiss}
            anchorRect={rect}
            anchorRef={anchorRef}
            autoFocus={false}
            animated={false}
            backdrop={false}
            minWidth={Math.max(240, rect.width)}
            maxWidth={Math.max(320, rect.width)}
            maxHeight={280}
            scrollable
            testID="browser-credential-suggestions"
          >
            <View pointerEvents="auto">
              <MenuPage depth={0}>
                <MenuLabel>{t("workspace.browser.credentials.offerTitle")}</MenuLabel>
                {accounts.map((account) => (
                  <AccountSuggestion
                    key={account.credentialId}
                    account={account}
                    pendingAction={pendingAction}
                    onFill={onFill}
                  />
                ))}
                {error ? (
                  <Text style={styles.error} accessibilityRole="alert">
                    {error}
                  </Text>
                ) : null}
                <MenuItem
                  onSelect={onDismiss}
                  disabled={pendingAction !== null}
                  closeOnSelect={false}
                >
                  {t("workspace.browser.credentials.notNow")}
                </MenuItem>
              </MenuPage>
            </View>
          </AnchoredSurface>
        </MenuRoot>
      </div>
    </OverlayLayerProvider>,
    getOverlayRoot(),
  );
}

const styles = StyleSheet.create((theme) => ({
  error: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
}));

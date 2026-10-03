import type { BrowserCredentialOfferPrompt, CredentialFieldAnchor } from "./model";

export interface BrowserCredentialSuggestionsProps {
  browserId: string;
  anchor: CredentialFieldAnchor;
  accounts: BrowserCredentialOfferPrompt["accounts"];
  pendingAction: string | null;
  error: string | null;
  onFill(credentialId: string): void;
  onDismiss(): void;
}

export function BrowserCredentialSuggestions(_props: BrowserCredentialSuggestionsProps) {
  return null;
}

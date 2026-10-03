import { z } from "zod";

export const BROWSER_CREDENTIAL_DISCOVER_CHANNEL = "paseo:browser-credentials:discover";
export const BROWSER_CREDENTIAL_DISCOVER_REQUEST_CHANNEL =
  "paseo:browser-credentials:discover-request";
export const BROWSER_CREDENTIAL_SUBMITTED_CHANNEL = "paseo:browser-credentials:submitted";
export const BROWSER_CREDENTIAL_USERNAME_SUBMITTED_CHANNEL =
  "paseo:browser-credentials:username-submitted";
export const BROWSER_CREDENTIAL_FILL_CHANNEL = "paseo:browser-credentials:fill";
export const BROWSER_CREDENTIAL_FILL_RESULT_CHANNEL = "paseo:browser-credentials:fill-result";
export const BROWSER_CREDENTIAL_RENDERER_EVENT_CHANNEL = "paseo:event:browser-credentials";

export const MAX_BROWSER_CREDENTIAL_USERNAME_LENGTH = 1_000;

const BrowserCredentialUsernameTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("editable") }),
  z.object({
    kind: z.literal("fixed"),
    username: z.string().trim().min(1).max(MAX_BROWSER_CREDENTIAL_USERNAME_LENGTH),
  }),
  z.object({ kind: z.literal("absent") }),
]);

export type BrowserCredentialUsernameTarget = z.infer<typeof BrowserCredentialUsernameTargetSchema>;

const BrowserCredentialAnchorSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().max(100_000),
  height: z.number().positive().max(100_000),
  viewportWidth: z.number().positive().max(100_000),
  viewportHeight: z.number().positive().max(100_000),
});

export type BrowserCredentialAnchor = z.infer<typeof BrowserCredentialAnchorSchema>;

export const BrowserCredentialDiscoverySchema = z.discriminatedUnion("hasPassword", [
  z.object({ hasPassword: z.literal(false) }),
  z.object({
    hasPassword: z.literal(true),
    usernameTarget: BrowserCredentialUsernameTargetSchema,
    anchor: BrowserCredentialAnchorSchema.optional(),
  }),
]);

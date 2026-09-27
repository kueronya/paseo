import { z } from "zod";

const DraftSchema = z.looseObject({ updatedAt: z.number(), version: z.number() });
const EnvelopeSchema = z.looseObject({
  state: z.looseObject({
    drafts: z.record(z.string(), DraftSchema),
    createModalDraft: DraftSchema.nullable(),
  }),
  version: z.number(),
});

export function mergeDraftRecords<T extends { updatedAt: number; version: number }>(
  current: Record<string, T>,
  incoming: Record<string, T>,
): Record<string, T> {
  const result = { ...current };
  for (const [key, record] of Object.entries(incoming)) {
    const previous = result[key];
    if (
      !previous ||
      record.updatedAt > previous.updatedAt ||
      (record.updatedAt === previous.updatedAt && record.version >= previous.version)
    )
      result[key] = record;
  }
  return result;
}

/** Separate webviews checkpoint whole stores; preserve edits to other chats. */
export function mergeDraftStorage(current: string | undefined, incoming: string): string {
  if (!current) return incoming;
  const previous = EnvelopeSchema.parse(JSON.parse(current));
  const next = EnvelopeSchema.parse(JSON.parse(incoming));
  const drafts = mergeDraftRecords(previous.state.drafts, next.state.drafts);
  return JSON.stringify({ ...next, state: { ...next.state, drafts } });
}

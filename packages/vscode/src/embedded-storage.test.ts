import { expect, test } from "vitest";
import { mergeDraftStorage } from "./embedded-storage";

function record(text: string, updatedAt: number, lifecycle = "active") {
  return { input: { text, attachments: [] }, updatedAt, version: 1, lifecycle };
}
function checkpoint(drafts: Record<string, ReturnType<typeof record>>) {
  return JSON.stringify({ state: { drafts, createModalDraft: null }, version: 5 });
}

test("concurrent sidebar and editor checkpoints preserve drafts for both chats", () => {
  const current = checkpoint({ sidebar: record("Review diff", 20), editor: record("Old", 10) });
  const incoming = checkpoint({ sidebar: record("Stale", 10), editor: record("Add tests", 30) });
  expect(JSON.parse(mergeDraftStorage(current, incoming)).state.drafts).toEqual({
    sidebar: record("Review diff", 20),
    editor: record("Add tests", 30),
  });
});

test("a late checkpoint cannot restore a submitted draft", () => {
  const current = checkpoint({ chat: record("", 30, "sent") });
  const incoming = checkpoint({ chat: record("Send this", 20) });
  expect(JSON.parse(mergeDraftStorage(current, incoming)).state.drafts.chat).toEqual(
    record("", 30, "sent"),
  );
});

test("the record version orders edits made within the same millisecond", () => {
  const edited = { ...record("Latest", 30), version: 2 };
  const current = checkpoint({ chat: edited });
  expect(
    JSON.parse(mergeDraftStorage(current, checkpoint({ chat: record("Old", 30) }))).state.drafts
      .chat,
  ).toEqual(edited);
});

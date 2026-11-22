import { flushDraftPersistStorage } from "@/stores/draft-store";
import { flushEmbeddedStorage } from "./bridge";

export async function checkpointDrafts(): Promise<void> {
  await flushDraftPersistStorage();
  // The store may already have started a throttled write. Wait for its host ack too.
  await flushEmbeddedStorage();
}

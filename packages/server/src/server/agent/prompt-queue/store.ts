import { randomUUID } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import type { Logger } from "pino";
import { z } from "zod";
import { AgentAttachmentSchema, QueuedAgentMessageSchema } from "@getpaseo/protocol/messages";
import { writeJsonFileAtomic } from "../../atomic-file.js";

export const StoredQueuedMessageSchema = QueuedAgentMessageSchema.extend({
  attachments: AgentAttachmentSchema.array().optional(),
  failureScope: z.literal("message").optional(),
});
const QueueFileSchema = z.record(z.string(), z.array(StoredQueuedMessageSchema));
export type StoredQueuedMessage = z.infer<typeof StoredQueuedMessageSchema>;

export interface PromptQueueStorage {
  load(): Promise<Record<string, StoredQueuedMessage[]>>;
  save(queues: Record<string, StoredQueuedMessage[]>): Promise<void>;
}

export class FilePromptQueueStorage implements PromptQueueStorage {
  constructor(
    private readonly filePath: string,
    private readonly logger: Logger,
  ) {}

  async load(): Promise<Record<string, StoredQueuedMessage[]>> {
    let contents: string;
    try {
      contents = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(contents);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      const quarantinePath = `${this.filePath}.invalid-${randomUUID()}`;
      await rename(this.filePath, quarantinePath);
      this.logger.error({ err, quarantinePath }, "Quarantined invalid prompt queue file");
      return {};
    }
    // A downgraded daemon may encounter valid JSON that only a newer schema accepts.
    return QueueFileSchema.parse(parsed);
  }

  async save(queues: Record<string, StoredQueuedMessage[]>): Promise<void> {
    await writeJsonFileAtomic(this.filePath, queues);
  }
}

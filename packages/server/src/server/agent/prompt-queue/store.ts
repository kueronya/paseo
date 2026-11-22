import { readFile } from "node:fs/promises";
import { z } from "zod";
import {
  AgentAttachmentSchema,
  QueuedAgentMessageSchema,
  type QueuedAgentMessage,
} from "@getpaseo/protocol/messages";
import { writeJsonFileAtomic } from "../../atomic-file.js";

const StoredQueuedMessageSchema = QueuedAgentMessageSchema.extend({
  attachments: AgentAttachmentSchema.array().optional(),
});
const QueueFileSchema = z.record(z.string(), z.array(StoredQueuedMessageSchema));

export interface PromptQueueStorage {
  load(): Promise<Record<string, QueuedAgentMessage[]>>;
  save(queues: Record<string, QueuedAgentMessage[]>): Promise<void>;
}

export class FilePromptQueueStorage implements PromptQueueStorage {
  constructor(private readonly filePath: string) {}

  async load(): Promise<Record<string, QueuedAgentMessage[]>> {
    try {
      return QueueFileSchema.parse(JSON.parse(await readFile(this.filePath, "utf8")));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
      throw error;
    }
  }

  async save(queues: Record<string, QueuedAgentMessage[]>): Promise<void> {
    await writeJsonFileAtomic(this.filePath, queues);
  }
}

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const WorkspaceHandoffSchema = z.object({
  id: z.string(),
  serverId: z.string(),
  workspaceId: z.string(),
  agentId: z.string().optional(),
});
type WorkspaceHandoff = z.infer<typeof WorkspaceHandoffSchema>;

// Read from disk on focus: another extension host's globalState cache can lag
// behind the native window activation that follows a write.
export class WorkspaceHandoffs {
  constructor(private readonly storageDirectory: string) {}

  private file(directory: string): string {
    const resolved = path.resolve(directory);
    const identity = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    const key = createHash("sha256").update(identity).digest("hex");
    return path.join(this.storageDirectory, "workspace-open", `${key}.json`);
  }

  async write(directory: string, selection: Omit<WorkspaceHandoff, "id">): Promise<void> {
    const file = this.file(directory);
    const request = { ...selection, id: randomUUID() };
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${request.id}.tmp`;
    await writeFile(temporary, JSON.stringify(request), { mode: 0o600 });
    await rename(temporary, file);
  }

  async read(directory: string): Promise<WorkspaceHandoff | null> {
    try {
      return WorkspaceHandoffSchema.parse(JSON.parse(await readFile(this.file(directory), "utf8")));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    }
  }

  async complete(directory: string, id: string): Promise<void> {
    const current = await this.read(directory);
    if (current?.id === id) await unlink(this.file(directory));
  }
}

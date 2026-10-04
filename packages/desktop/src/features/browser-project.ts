import { z } from "zod";

export const BrowserProjectSchema = z.object({
  serverId: z.string().trim().min(1),
  projectId: z.string().trim().min(1),
});

export type BrowserProject = z.infer<typeof BrowserProjectSchema>;

export function browserProjectsEqual(
  first: BrowserProject | null,
  second: BrowserProject | null,
): boolean {
  return (
    first !== null &&
    second !== null &&
    first.serverId === second.serverId &&
    first.projectId === second.projectId
  );
}

import { z } from "zod";
import { IDENTITY_COLOR_NAMES } from "@/styles/identity-colors";
import type { WorkspaceTabTarget } from "./model";

const WorkspaceTabColorSchema = z.enum(["none", ...IDENTITY_COLOR_NAMES]);
export type WorkspaceTabColor = z.infer<typeof WorkspaceTabColorSchema>;
export const WORKSPACE_TAB_COLOR_OPTIONS = WorkspaceTabColorSchema.options;

const colorDefaults = {
  agent: WorkspaceTabColorSchema.catch("violet"),
  draft: WorkspaceTabColorSchema.catch("violet"),
  provider_subagent: WorkspaceTabColorSchema.catch("indigo"),
  browser: WorkspaceTabColorSchema.catch("sky"),
  terminal: WorkspaceTabColorSchema.catch("amber"),
  file: WorkspaceTabColorSchema.catch("emerald"),
  files: WorkspaceTabColorSchema.catch("emerald"),
  working_diff: WorkspaceTabColorSchema.catch("orange"),
  commit_diff: WorkspaceTabColorSchema.catch("orange"),
  changes_tree: WorkspaceTabColorSchema.catch("orange"),
  pull_request: WorkspaceTabColorSchema.catch("pink"),
  setup: WorkspaceTabColorSchema.catch("teal"),
  plugin: WorkspaceTabColorSchema.catch("indigo"),
  new_tab: WorkspaceTabColorSchema.catch("none"),
} satisfies Record<WorkspaceTabTarget["kind"], z.ZodCatch<typeof WorkspaceTabColorSchema>>;

const colors = z.object(colorDefaults);
export const DEFAULT_WORKSPACE_TAB_COLORS = colors.parse({});
export const WorkspaceTabColorsSchema = colors.catch(DEFAULT_WORKSPACE_TAB_COLORS);
export type WorkspaceTabColors = z.infer<typeof WorkspaceTabColorsSchema>;
export const WORKSPACE_TAB_COLOR_KINDS = colors.keyof().options;

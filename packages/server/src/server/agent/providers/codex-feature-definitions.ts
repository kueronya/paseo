import type { AgentFeature, AgentFeatureToggle } from "../agent-sdk-types.js";

const CODEX_FAST_MODE_SUPPORTED_MODEL_PREFIXES = ["gpt-5", "gpt-4.1", "o3", "o4-mini"] as const;

export interface CodexModelSpeedInfo {
  additionalSpeedTiers?: string[];
  serviceTiers?: Array<{ id: string; name?: string; description?: string }>;
}

export interface CodexFastModeAvailability {
  /** Null means neither catalog metadata nor the legacy fallback establishes availability. */
  available: boolean | null;
  description?: string;
}

export const CODEX_FAST_MODE_FEATURE: Omit<AgentFeatureToggle, "value"> = {
  type: "toggle",
  id: "fast_mode",
  label: "Fast",
  description: "Priority inference at 2x usage",
  tooltip: "Toggle fast mode",
  icon: "zap",
};

export const CODEX_PLAN_MODE_FEATURE: Omit<AgentFeatureToggle, "value"> = {
  type: "toggle",
  id: "plan_mode",
  label: "Plan",
  description: "Switch Codex into planning-only collaboration mode",
  tooltip: "Toggle plan mode",
  icon: "list-todo",
};

function normalizeCodexModelId(modelId: string | null | undefined): string | null {
  const normalized = typeof modelId === "string" ? modelId.trim() : "";
  return normalized.length > 0 ? normalized : null;
}

function codexModelSupportsFastMode(modelId: string | null | undefined): boolean {
  const normalizedModelId = normalizeCodexModelId(modelId);
  if (!normalizedModelId) {
    return false;
  }
  return CODEX_FAST_MODE_SUPPORTED_MODEL_PREFIXES.some(
    (prefix) => normalizedModelId === prefix || normalizedModelId.startsWith(prefix),
  );
}

export function resolveCodexFastModeAvailability(input: {
  modelId: string | null | undefined;
  speedInfo: CodexModelSpeedInfo | undefined;
}): CodexFastModeAvailability {
  const serviceTiers = input.speedInfo?.serviceTiers;
  if (serviceTiers !== undefined) {
    const priority = serviceTiers.find((tier) => tier.id === "priority");
    return { available: priority !== undefined, description: priority?.description };
  }
  const speedTiers = input.speedInfo?.additionalSpeedTiers;
  if (speedTiers === undefined) {
    // COMPAT(codex-speed-tier-metadata): added in v0.7.2, remove after 2027-03-07.
    // Older CLIs and custom catalogs can omit speed metadata. An empty list explicitly disables Fast.
    return { available: codexModelSupportsFastMode(input.modelId) ? true : null };
  }
  return { available: speedTiers.includes("fast") };
}

export function buildCodexFeatures(input: {
  fastMode: CodexFastModeAvailability;
  fastModeEnabled: boolean;
  planModeEnabled: boolean;
  planModeAvailable?: boolean;
}): AgentFeature[] {
  const features: AgentFeature[] = [];

  if (input.fastMode.available) {
    features.push({
      ...CODEX_FAST_MODE_FEATURE,
      description: input.fastMode.description ?? CODEX_FAST_MODE_FEATURE.description,
      value: input.fastModeEnabled,
    });
  }

  if (input.planModeAvailable !== false) {
    features.push({
      ...CODEX_PLAN_MODE_FEATURE,
      value: input.planModeEnabled,
    });
  }

  return features;
}

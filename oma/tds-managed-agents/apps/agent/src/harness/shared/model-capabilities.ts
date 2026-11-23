import type { LanguageModel } from "ai";

/** Provider-published ceilings. A gateway or deployment can impose lower limits. */
export interface ModelCapabilities {
  contextWindowTokens: number;
  maxInputTokens: number;
  maxOutputTokens?: number;
  recommendedOutputTokens?: number;
}

// Keep this registry provider-neutral: model cards and gateway deployments may
// use aliases, while Agent metadata remains the authority for deployed limits.
const MODEL_CAPABILITIES: ReadonlyArray<{
  matches: (id: string) => boolean;
  capabilities: ModelCapabilities;
}> = [
  {
    matches: (id) => /(?:^|[\/-])gpt-5\.6(?:[.-]|$)/i.test(id),
    capabilities: {
      contextWindowTokens: 1_050_000,
      maxInputTokens: 922_000,
      maxOutputTokens: 128_000,
      recommendedOutputTokens: 32_000,
    },
  },
  {
    matches: (id) => /(?:^|[\/-])gpt-6(?:[.-]|$)/i.test(id),
    capabilities: {
      contextWindowTokens: 1_050_000,
      maxInputTokens: 922_000,
      maxOutputTokens: 128_000,
      // Large enough for reasoning-heavy turns while avoiding a maximum-size
      // response reservation on every request. Deployments can override this.
      recommendedOutputTokens: 32_000,
    },
  },
  {
    matches: (id) => /(?:^|[\/-])gemini-3\.8-flash(?:[.-]|$)/i.test(id),
    capabilities: {
      contextWindowTokens: 1_048_576,
      maxInputTokens: 983_040,
      maxOutputTokens: 65_536,
      recommendedOutputTokens: 32_000,
    },
  },
  {
    matches: (id) => /opus-4-[67]|sonnet-4-6/i.test(id),
    capabilities: {
      contextWindowTokens: 1_000_000,
      maxInputTokens: 1_000_000,
    },
  },
  {
    matches: (id) => /haiku-4-5/i.test(id),
    capabilities: {
      contextWindowTokens: 200_000,
      maxInputTokens: 200_000,
    },
  },
  {
    matches: (id) => /opus|sonnet/i.test(id),
    capabilities: {
      contextWindowTokens: 200_000,
      maxInputTokens: 200_000,
    },
  },
  {
    matches: (id) => /minimax/i.test(id),
    capabilities: {
      contextWindowTokens: 1_000_000,
      maxInputTokens: 1_000_000,
    },
  },
];

export function modelIdentifier(model: LanguageModel): string {
  return typeof model === "string" ? model : model.modelId;
}

export function resolveModelCapabilities(model: LanguageModel): ModelCapabilities | undefined {
  const id = modelIdentifier(model);
  return MODEL_CAPABILITIES.find((entry) => entry.matches(id))?.capabilities;
}

export function knownModelContextWindowTokens(model: LanguageModel): number | undefined {
  return resolveModelCapabilities(model)?.contextWindowTokens;
}

export function hasConfiguredModelBudget(metadata: Record<string, unknown>): boolean {
  return ["context_window_tokens", "context_input_tokens", "context_output_tokens"]
    .some((key) => typeof metadata[key] === "number" && Number.isSafeInteger(metadata[key]) && (metadata[key] as number) > 0);
}

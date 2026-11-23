// @generated — do not edit directly.
// Source: packages/api-types/src/model-pricing.ts

/**
 * Reference pay-as-you-go rates in USD per 1M tokens.
 *
 * Azure prices vary by deployment type (Global/Data Zone/Regional), region,
 * agreement, and batch/priority mode. These defaults represent the public
 * Global Standard rates and are estimates for analytics, not invoice data.
 * Workspaces should override them when their Azure meter differs.
 */
export interface ModelTokenPrice {
  input: number;
  cachedInput?: number;
  output: number;
  source: "azure-global-standard-reference";
}

const PRICES: Record<string, ModelTokenPrice> = {
  "gpt-4.1": { input: 2, cachedInput: 0.5, output: 8, source: "azure-global-standard-reference" },
  "gpt-4.1-mini": { input: 0.4, cachedInput: 0.1, output: 1.6, source: "azure-global-standard-reference" },
  "gpt-4.1-nano": { input: 0.1, cachedInput: 0.025, output: 0.4, source: "azure-global-standard-reference" },
  "gpt-4o": { input: 2.5, cachedInput: 1.25, output: 10, source: "azure-global-standard-reference" },
  "gpt-4o-mini": { input: 0.15, cachedInput: 0.075, output: 0.6, source: "azure-global-standard-reference" },
  "o3-mini": { input: 1.1, cachedInput: 0.55, output: 4.4, source: "azure-global-standard-reference" },
  "o4-mini": { input: 1.1, cachedInput: 0.275, output: 4.4, source: "azure-global-standard-reference" },
};

export function resolveModelTokenPrice(model: string | null | undefined): ModelTokenPrice | undefined {
  if (!model) return undefined;
  const normalized = model.toLowerCase().replace(/^azure[/:]/, "").replace(/-(global|regional|data-zone|standard)$/i, "");
  return PRICES[normalized] ?? Object.entries(PRICES).find(([key]) => normalized.startsWith(`${key}-`))?.[1];
}

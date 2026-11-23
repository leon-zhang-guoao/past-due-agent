/**
 * Some OpenAI reasoning models only accept their default sampling settings.
 * Azure/OpenAI return 400 when clients send a non-default temperature to
 * models such as o4-mini. Keep this helper intentionally conservative:
 * match only standalone o-series model segments (o1/o3/o4...), not gpt-4o.
 */
export function supportsCustomTemperature(modelId: string): boolean {
  const segments = modelId.toLowerCase().split(/[/:._-]+/).filter(Boolean);
  return !segments.some((segment) => /^o\d/.test(segment));
}

export function temperatureIfSupported(
  modelId: string,
  temperature: number,
): { temperature?: number } {
  return supportsCustomTemperature(modelId) ? { temperature } : {};
}

/**
 * Azure GPT-5 and o-series deployments reject the legacy `max_tokens` field
 * used by Chat Completions. Send their required `max_completion_tokens`
 * field through the OpenAI provider instead.
 */
export function outputTokenLimitOptions(
  modelId: string,
  maxTokens: number,
): {
  maxOutputTokens?: number;
  providerOptions?: { openai: { maxCompletionTokens: number } };
} {
  const normalized = modelId.toLowerCase();
  const requiresCompletionTokens = /(^|[/:._-])(?:azure-)?gpt-(?:5|o\d)/.test(normalized)
    || /(^|[/:._-])o\d/.test(normalized);
  return requiresCompletionTokens
    ? { providerOptions: { openai: { maxCompletionTokens: maxTokens } } }
    : { maxOutputTokens: maxTokens };
}

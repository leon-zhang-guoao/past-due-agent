import { describe, expect, it } from "vitest";
import {
  outputTokenLimitOptions,
  supportsCustomTemperature,
  temperatureIfSupported,
} from "../../packages/shared/src/model-options";

describe("model temperature compatibility", () => {
  it("omits custom temperature for standalone o-series reasoning models", () => {
    expect(supportsCustomTemperature("o4-mini")).toBe(false);
    expect(supportsCustomTemperature("azure-gpt-o4-mini")).toBe(false);
    expect(supportsCustomTemperature("openai/o3")).toBe(false);
    expect(temperatureIfSupported("azure-gpt-o4-mini", 0.1)).toEqual({});
  });

  it("keeps custom temperature for non-o-series models, including gpt-4o", () => {
    expect(supportsCustomTemperature("gpt-4o")).toBe(true);
    expect(supportsCustomTemperature("claude-sonnet-4-6")).toBe(true);
    expect(temperatureIfSupported("gpt-4o", 0.1)).toEqual({ temperature: 0.1 });
  });
});

describe("model output token compatibility", () => {
  it("uses max_completion_tokens for Azure GPT-5 and o-series deployments", () => {
    expect(outputTokenLimitOptions("azure-gpt-5.4-mini", 1800)).toEqual({
      providerOptions: { openai: { maxCompletionTokens: 1800 } },
    });
    expect(outputTokenLimitOptions("azure-gpt-o4-mini", 1800)).toEqual({
      providerOptions: { openai: { maxCompletionTokens: 1800 } },
    });
  });

  it("uses the portable output token option for other models", () => {
    expect(outputTokenLimitOptions("claude-sonnet-4-6", 1800)).toEqual({ maxOutputTokens: 1800 });
  });
});

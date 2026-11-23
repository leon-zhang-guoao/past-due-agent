import { describe, expect, it } from "vitest";
import { classifyAskOmaReadIntent } from "../src/lib/ask-oma-read-intent-service.js";

describe("Ask OMA read intent service", () => {
  it("validates the model proposal before allowing a configured high-confidence route", async () => {
    const result = await classifyAskOmaReadIntent({
      question: "Why did this session stop after the first model request?",
      lowConfidenceThreshold: 0.8,
      generate: async () => ({
        output: { schema_version: "oma.ask-oma-intent.v1", intent: "explain", confidence: 0.91, needs_clarification: false },
        text: "",
      }),
    });

    expect(result).toMatchObject({
      proposal: { intent: "explain", confidence: 0.91 },
      route: { kind: "resolved", intent: "explain" },
    });
  });

  it("requires an explicit platform choice until a confidence policy is configured", async () => {
    const result = await classifyAskOmaReadIntent({
      question: "Can you help me with this?",
      lowConfidenceThreshold: null,
      generate: async () => ({
        output: { schema_version: "oma.ask-oma-intent.v1", intent: "explain", confidence: 0.99, needs_clarification: false },
        text: "",
      }),
    });

    expect(result.route).toMatchObject({
      kind: "selection_required",
      reason: "policy_unconfigured",
      candidates: expect.arrayContaining([expect.objectContaining({ id: "explain" })]),
    });
  });

  it("fails closed to explicit selection when a provider does not honour structured output", async () => {
    const result = await classifyAskOmaReadIntent({
      question: "Compare the latest two eval runs.",
      lowConfidenceThreshold: 0.8,
      generate: async () => ({ output: null, text: "not valid json" }),
    });

    expect(result.route).toMatchObject({ kind: "selection_required", reason: "unsupported_intent" });
  });
});

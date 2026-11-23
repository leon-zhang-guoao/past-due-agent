import { describe, expect, it } from "vitest";
import { routeAskOmaReadIntent } from "../src/lib/ask-oma-intent-routing.js";
import { resolveAskOmaReadIntent } from "../src/lib/ask-oma-read-policy.js";

describe("Ask OMA intent routing", () => {
  it("accepts a high-confidence, valid read intent without allowing the model to select execution", () => {
    expect(routeAskOmaReadIntent({
      proposal: { intent: "explain", confidence: 0.91, needsClarification: false },
      lowConfidenceThreshold: 0.8,
    })).toEqual({ kind: "resolved", intent: "explain" });
  });

  it("returns only platform-defined choices when the proposal is uncertain", () => {
    expect(routeAskOmaReadIntent({
      proposal: { intent: "explain", confidence: 0.72, needsClarification: false },
      lowConfidenceThreshold: 0.8,
    })).toMatchObject({
      kind: "selection_required",
      reason: "low_confidence",
      candidates: [expect.objectContaining({ id: "explain", availability: "available" })],
    });
  });

  it("does not convert an unknown model-proposed intent into a capability", () => {
    expect(routeAskOmaReadIntent({
      proposal: { intent: "publish", confidence: 0.99, needsClarification: false },
      lowConfidenceThreshold: 0.8,
    })).toMatchObject({ kind: "selection_required", reason: "unsupported_intent" });
  });

  it("only resolves a resource intent when that authorized workflow supplied it", () => {
    const diagnose = resolveAskOmaReadIntent("diagnose");
    const explain = resolveAskOmaReadIntent("explain");
    expect(diagnose).not.toBeNull();
    expect(explain).not.toBeNull();
    expect(routeAskOmaReadIntent({
      proposal: { intent: "diagnose", confidence: 0.91, needsClarification: false },
      lowConfidenceThreshold: 0.8,
      candidates: [explain!, diagnose!],
    })).toEqual({ kind: "resolved", intent: "diagnose" });
  });
});

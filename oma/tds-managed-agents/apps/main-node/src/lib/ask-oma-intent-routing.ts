import {
  listAvailableAskOmaReadIntents,
  resolveAskOmaReadIntent,
  type AskOmaReadIntentDefinition,
  type AskOmaReadIntentId,
} from "./ask-oma-read-policy.js";

export interface AskOmaIntentProposal {
  /** Model-proposed intent only. It cannot name a capability, tool, or mode. */
  intent: unknown;
  confidence: unknown;
  needsClarification: boolean;
}

export type AskOmaIntentRoute =
  | { kind: "resolved"; intent: AskOmaReadIntentId }
  | {
      kind: "selection_required";
      reason: "low_confidence" | "needs_clarification" | "unsupported_intent" | "policy_unconfigured";
      candidates: readonly AskOmaReadIntentDefinition[];
    };

/**
 * Applies the control-plane confidence policy to a model proposal. The policy
 * value is injected by the caller so it can be calibrated and versioned from
 * production evidence instead of being embedded in a prompt or a UI.
 */
export function routeAskOmaReadIntent(input: {
  proposal: AskOmaIntentProposal;
  lowConfidenceThreshold: number;
  /** The already-authorized page/workflow decides which intents can execute. */
  candidates?: readonly AskOmaReadIntentDefinition[];
}): AskOmaIntentRoute {
  const candidates = input.candidates ?? listAvailableAskOmaReadIntents();
  const proposed = resolveAskOmaReadIntent(input.proposal.intent);
  const intent = proposed && candidates.find((candidate) => candidate.id === proposed.id);
  if (!intent) {
    return { kind: "selection_required", reason: "unsupported_intent", candidates };
  }
  if (input.proposal.needsClarification) {
    return { kind: "selection_required", reason: "needs_clarification", candidates };
  }
  const confidence = typeof input.proposal.confidence === "number" ? input.proposal.confidence : Number.NaN;
  if (!Number.isFinite(confidence) || confidence < input.lowConfidenceThreshold) {
    return { kind: "selection_required", reason: "low_confidence", candidates };
  }
  return { kind: "resolved", intent: intent.id };
}

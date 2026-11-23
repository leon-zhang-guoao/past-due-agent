import { Output, jsonSchema } from "ai";
import {
  listAvailableAskOmaReadIntents,
  type AskOmaReadIntentDefinition,
  type AskOmaReadIntentId,
} from "./ask-oma-read-policy.js";
import {
  routeAskOmaReadIntent,
  type AskOmaIntentProposal,
  type AskOmaIntentRoute,
} from "./ask-oma-intent-routing.js";

interface AskOmaReadIntentModelOutput {
  schema_version: "oma.ask-oma-intent.v1";
  intent: string;
  confidence: number;
  needs_clarification: boolean;
}

const intentSchema = jsonSchema<AskOmaReadIntentModelOutput>({
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "intent", "confidence", "needs_clarification"],
  properties: {
    schema_version: { type: "string", const: "oma.ask-oma-intent.v1" },
    intent: { type: "string", enum: ["explain", "diagnose", "evaluate", "compare", "inspect"] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    needs_clarification: { type: "boolean" },
  },
});

export const askOmaReadIntentOutput = Output.object({
  schema: intentSchema,
  name: "ask_oma_read_intent",
  description: "A bounded Ask OMA read intent proposal",
});

export const ASK_OMA_READ_INTENT_SYSTEM = [
  "You classify an Ask OMA request into one of the supplied read intents.",
  "You do not select tools, permissions, an execution mode, a workflow, or a target resource.",
  "Return only the structured intent object.",
  "Use needs_clarification when the request needs the user to select among plausible intents.",
].join(" ");

export interface AskOmaReadIntentResult {
  proposal: {
    intent: AskOmaReadIntentId | null;
    confidence: number;
    needs_clarification: boolean;
  };
  route: AskOmaIntentRoute;
}

/**
 * The model is allowed to propose an intent only. This boundary validates the
 * proposal and applies a platform-provided confidence policy before returning
 * a route. An absent policy fails closed to an explicit user selection.
 */
export async function classifyAskOmaReadIntent(input: {
  question: string;
  lowConfidenceThreshold: number | null;
  candidates?: readonly AskOmaReadIntentDefinition[];
  generate: (input: { system: string; prompt: string }) => Promise<{ output: unknown; text: string }>;
}): Promise<AskOmaReadIntentResult> {
  const candidates = input.candidates ?? listAvailableAskOmaReadIntents();
  const generated = await input.generate({
    system: ASK_OMA_READ_INTENT_SYSTEM,
    prompt: `Request:\n${input.question}\n\nAvailable intents:\n${candidates.map((intent) => `- ${intent.id}: ${intent.description}`).join("\n")}`,
  });
  const proposal = parseIntentProposal(generated.output, generated.text);
  const route = input.lowConfidenceThreshold === null
    ? { kind: "selection_required" as const, reason: "policy_unconfigured" as const, candidates }
    : routeAskOmaReadIntent({ proposal, lowConfidenceThreshold: input.lowConfidenceThreshold, candidates });
  return {
    proposal: {
      intent: isAskOmaReadIntentId(proposal.intent) ? proposal.intent : null,
      confidence: proposal.confidence as number,
      needs_clarification: proposal.needsClarification,
    },
    route,
  };
}

function parseIntentProposal(output: unknown, text: string): AskOmaIntentProposal {
  const candidate = isRecord(output) ? output : parseJsonObject(text);
  if (!candidate) return { intent: null, confidence: 0, needsClarification: true };
  return {
    intent: candidate.intent,
    confidence: typeof candidate.confidence === "number" && Number.isFinite(candidate.confidence)
      ? Math.max(0, Math.min(1, candidate.confidence))
      : 0,
    needsClarification: candidate.needs_clarification === true,
  };
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isAskOmaReadIntentId(value: unknown): value is AskOmaReadIntentId {
  return value === "explain" || value === "diagnose" || value === "evaluate" || value === "compare" || value === "inspect";
}

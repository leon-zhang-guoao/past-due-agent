/**
 * Platform-owned policy for the first Ask OMA capability.  Intent selection
 * may be model-assisted, but the capability boundary and execution choice are
 * deterministic and cannot be widened by a model response.
 */
export const ASK_OMA_READ_CAPABILITY = {
  id: "ask_oma.read",
  version: "1.0.0",
  knowledgeSkill: "oma-knowledge",
  tools: [
    "get_agent",
    "get_eval_evidence",
    "get_session_events",
    "get_session_model_spans",
  ],
} as const;

export type AskOmaReadIntentId =
  | "explain"
  | "diagnose"
  | "evaluate"
  | "compare"
  | "inspect";

export interface AskOmaReadIntentDefinition {
  id: AskOmaReadIntentId;
  capability: typeof ASK_OMA_READ_CAPABILITY.id;
  description: string;
  /** Planned intents stay out of fallback choices until an authorized executor exists. */
  availability: "available" | "planned";
}

const READ_INTENTS: readonly AskOmaReadIntentDefinition[] = [
  { id: "explain", capability: "ask_oma.read", description: "Explain OMA concepts, product behavior, or the selected resource.", availability: "available" },
  { id: "diagnose", capability: "ask_oma.read", description: "Analyze observed failures and recommend evidence-based next verification.", availability: "planned" },
  { id: "evaluate", capability: "ask_oma.read", description: "Analyze one Evaluation Run and its immutable evidence.", availability: "planned" },
  { id: "compare", capability: "ask_oma.read", description: "Compare two or more authorized resources using their historical evidence.", availability: "planned" },
  { id: "inspect", capability: "ask_oma.read", description: "Inspect the authorized configuration of an Agent, Session, Harness, Skill, MCP, or Eval.", availability: "planned" },
];

export function resolveAskOmaReadIntent(value: unknown): AskOmaReadIntentDefinition | null {
  return typeof value === "string"
    ? READ_INTENTS.find((intent) => intent.id === value) ?? null
    : null;
}

export function resolveAvailableAskOmaReadIntent(value: unknown): AskOmaReadIntentDefinition | null {
  const intent = resolveAskOmaReadIntent(value);
  return intent?.availability === "available" ? intent : null;
}

export interface AskOmaReadWorkFacts {
  intent: AskOmaReadIntentId;
  resourceCount: number;
  attachmentCount: number;
  requiresFileExtraction: boolean;
  mayWaitForUser: boolean;
  allowsParallelWork: boolean;
  estimatedToolCalls: number;
}

export type AskOmaReadExecutionPlan =
  | { mode: "direct_session" }
  | { mode: "temporal_workflow"; workflowType: "askOmaReadWorkflowV1" };

/**
 * Versioned, conservative execution policy.  It deliberately uses verified
 * task facts rather than a model-proposed execution mode.
 */
export const ASK_OMA_READ_EXECUTION_POLICY = {
  id: "ask_oma_read_execution",
  version: "1.0.0",
  direct: {
    allowedIntents: ["explain", "diagnose", "evaluate", "inspect"] as const,
    maxResourceCount: 1,
    maxEstimatedToolCalls: 8,
    allowFileExtraction: false,
    allowWaiting: false,
    allowParallelWork: false,
  },
  temporal: {
    workflowType: "askOmaReadWorkflowV1" as const,
  },
} as const;

export function planAskOmaReadExecution(facts: AskOmaReadWorkFacts): AskOmaReadExecutionPlan {
  const direct = ASK_OMA_READ_EXECUTION_POLICY.direct;
  const isDirectIntent = (direct.allowedIntents as readonly string[]).includes(facts.intent);
  const canRunDirect =
    isDirectIntent &&
    facts.resourceCount <= direct.maxResourceCount &&
    facts.estimatedToolCalls <= direct.maxEstimatedToolCalls &&
    (!facts.requiresFileExtraction || direct.allowFileExtraction) &&
    (!facts.mayWaitForUser || direct.allowWaiting) &&
    (!facts.allowsParallelWork || direct.allowParallelWork);

  return canRunDirect
    ? { mode: "direct_session" }
    : { mode: "temporal_workflow", workflowType: ASK_OMA_READ_EXECUTION_POLICY.temporal.workflowType };
}

export function listAskOmaReadIntents(): readonly AskOmaReadIntentDefinition[] {
  return READ_INTENTS;
}

/** Only these choices may be presented as executable today. */
export function listAvailableAskOmaReadIntents(): readonly AskOmaReadIntentDefinition[] {
  return READ_INTENTS.filter((intent) => intent.availability === "available");
}

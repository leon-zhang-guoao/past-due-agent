export const ASK_OMA_CAPABILITIES = ["workspace_resources", "oma_knowledge"] as const;
export type AskOmaCapability = typeof ASK_OMA_CAPABILITIES[number];

const MIN_ROUTE_CONFIDENCE = 0.72;
const ROUTE_CHOICES = [
  {
    value: "workspace_resources",
    description: "The user wants help doing business or operational work, finding a Workspace Agent, or discovering Skills or Connectors for a task.",
  },
  {
    value: "oma_knowledge",
    description: "The user asks how OMA works, how to use or configure OMA, or about documented OMA platform behavior.",
  },
];

export type AskOmaCapabilityRouteResult =
  | { status: "routed"; destination: AskOmaCapability; confidence: number }
  | { status: "clarification_required"; candidates: readonly AskOmaCapability[]; confidence: number };

type ChoiceDecision = {
  status: string;
  type?: string;
  choice?: string;
  confidence?: number;
  probabilities?: Array<{ value: string; probability: number }>;
};

type Decide = (input: {
  type: "choice";
  input: string;
  question: string;
  choices: typeof ROUTE_CHOICES;
}) => Promise<ChoiceDecision>;

/**
 * Route only between two fixed, read-only product capabilities. The model
 * cannot select a Workspace Agent, permission, tool, or execution path.
 */
export async function classifyAskOmaCapability(input: {
  question: string;
  decide?: Decide;
  generate: (input: { system: string; prompt: string }) => Promise<string>;
}): Promise<AskOmaCapabilityRouteResult> {
  if (input.decide) {
    try {
      const decision = await input.decide({
        type: "choice",
        input: input.question,
        question: [
          "Which single Ask OMA capability best addresses this user request?",
          "If it asks how to use, configure, or understand OMA, choose oma_knowledge.",
          "If it asks to perform business work or find Agents, Skills, or Connectors, choose workspace_resources.",
          "For a request that clearly asks for both, choose the capability that answers its direct question first.",
        ].join(" "),
        choices: ROUTE_CHOICES,
      });
      if (decision.status !== "error") {
        const selectedProbability = decision.probabilities?.find(({ value }) => value === decision.choice)?.probability ?? 0;
        const confidence = typeof decision.confidence === "number" && Number.isFinite(decision.confidence)
          ? Math.min(decision.confidence, selectedProbability)
          : 0;
        if (decision.status === "answered" && decision.type === "choice"
          && ASK_OMA_CAPABILITIES.includes(decision.choice as AskOmaCapability)
          && confidence >= MIN_ROUTE_CONFIDENCE) {
          return { status: "routed", destination: decision.choice as AskOmaCapability, confidence };
        }
        // A refusal or uncertain answer is not an endpoint failure. Ask the
        // user to clarify instead of making a second model request.
        return { status: "clarification_required", candidates: ASK_OMA_CAPABILITIES, confidence };
      }
    } catch {
      // Use standard text generation if the optional Decisions endpoint is
      // unavailable or misconfigured.
    }
  }

  let text: string;
  try {
    text = await input.generate({
      system: [
        "Route one user request to exactly one Ask OMA capability.",
        "workspace_resources: the user wants to do business or operational work, find a suitable Workspace Agent, compare available resources, or discover Skills or Connectors for a task.",
        "oma_knowledge: the user asks how OMA works, how to use or configure OMA, or asks about OMA platform concepts and documented behavior.",
        "If a request clearly needs both, choose the capability that answers the user's direct question first.",
        'Return only JSON with fields {"destination":"workspace_resources|oma_knowledge","confidence":0..1,"needs_clarification":boolean}.',
        "Do not answer the user or choose a specific Agent.",
      ].join(" "),
      prompt: `User request:\n${input.question}`,
    });
  } catch {
    // If the selected model cannot classify through its generation endpoint,
    // keep Ask OMA usable with an explicit one-time choice instead of a 500.
    return { status: "clarification_required", candidates: ASK_OMA_CAPABILITIES, confidence: 0 };
  }
  const proposal = parseProposal(text);
  if (!proposal || proposal.needs_clarification || proposal.confidence < MIN_ROUTE_CONFIDENCE) {
    return {
      status: "clarification_required",
      candidates: ASK_OMA_CAPABILITIES,
      confidence: proposal?.confidence ?? 0,
    };
  }
  return { status: "routed", destination: proposal.destination as AskOmaCapability, confidence: proposal.confidence };
}

function parseProposal(text: string): { destination: AskOmaCapability; confidence: number; needs_clarification: boolean } | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (!isRecord(value)
    || !ASK_OMA_CAPABILITIES.includes(value.destination as AskOmaCapability)
    || typeof value.confidence !== "number"
    || !Number.isFinite(value.confidence)) return null;
  return {
    destination: value.destination as AskOmaCapability,
    confidence: Math.max(0, Math.min(1, value.confidence)),
    needs_clarification: value.needs_clarification === true,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

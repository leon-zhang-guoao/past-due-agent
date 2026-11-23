import type { DecisionInput } from "@open-managed-agents/agent/harness/tools";

type DecisionResult =
  | { status: "answered"; type: "predicate"; probability: number }
  | { status: "answered"; type: "choice"; choice: string; probabilities: ChoiceProbability[]; confidence: number }
  | { status: "refused" }
  | { status: "error"; message: string };

interface ChoiceProbability {
  value: string;
  probability: number;
}

function isProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function readChoiceProbabilities(entries: unknown, choices: Set<string>): ChoiceProbability[] | null {
  if (!Array.isArray(entries) || entries.length !== choices.size) return null;
  const seen = new Set<string>();
  const probabilities: ChoiceProbability[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry.value !== "string" || !choices.has(entry.value)
      || seen.has(entry.value) || !isProbability(entry.probability)) return null;
    seen.add(entry.value);
    probabilities.push({ value: entry.value, probability: entry.probability });
  }
  // Allow rounding in gateway output while rejecting impossible distributions.
  const total = probabilities.reduce((sum, entry) => sum + entry.probability, 0);
  return Math.abs(total - 1) <= 0.01 ? probabilities : null;
}

interface DecisionsConnection {
  model: string;
  baseUrl: string;
  decisionsUrl?: string | null;
  apiKey: string;
  customHeaders: Record<string, string> | null;
}

export function bindDecision(connection: DecisionsConnection, {
  name = "oma_decision",
  timeoutMs = 15_000,
  includeHttpErrorDetail = false,
}: { name?: string; timeoutMs?: number; includeHttpErrorDetail?: boolean } = {}) {
  return async (request: DecisionInput, signal?: AbortSignal): Promise<DecisionResult> => {
    const choiceOptions = request.type === "choice" ? request.choices : undefined;
    if (request.type === "choice" && !choiceOptions) {
      return { status: "error", message: "A choice question requires options." };
    }
    try {
      const headers = new Headers(connection.customHeaders ?? {});
      headers.set("content-type", "application/json");
      if (!headers.has("authorization")) headers.set("authorization", `Bearer ${connection.apiKey}`);
      const timeout = AbortSignal.timeout(timeoutMs);
      const decisionsUrl = connection.decisionsUrl?.trim()
        || `${connection.baseUrl.replace(/\/+$/, "")}/decisions`;
      const response = await fetch(decisionsUrl, {
        method: "POST",
        headers,
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        body: JSON.stringify({
          model: connection.model,
          input: request.input,
          questions: [choiceOptions
            ? { type: "choice", name, instructions: request.question, choices: choiceOptions.map(({ value, description }) => ({ value, description: description ?? undefined })) }
            : { type: "predicate", name, instructions: request.question }],
        }),
      });
      if (!response.ok) {
        let detail = "";
        if (includeHttpErrorDetail) {
          const payload = await response.json().catch(() => null) as {
            error?: { message?: unknown };
          } | null;
          if (typeof payload?.error?.message === "string") {
            detail = payload.error.message
              .replaceAll(connection.apiKey, "[redacted]")
              .replace(/[\r\n\t]+/g, " ")
              .slice(0, 240);
          }
        } else {
          await response.body?.cancel();
        }
        return {
          status: "error",
          message: `Decisions endpoint returned HTTP ${response.status}${detail ? `: ${detail}` : "."}`,
        };
      }
      const result = await response.json().catch(() => null) as {
        answers?: Array<{ name?: unknown; type?: unknown; probability?: unknown; choice?: unknown; probabilities?: unknown; confidence?: unknown }>;
      } | null;
      const answer = Array.isArray(result?.answers) && result.answers.length === 1 ? result.answers[0] : null;
      if (answer?.name === name) {
        if (answer.type === "refusal") return { status: "refused" };
        if (choiceOptions && answer.type === "choice") {
          const choices = new Set(choiceOptions.map(({ value }) => value));
          const probabilities = readChoiceProbabilities(answer.probabilities, choices);
          if (typeof answer.choice === "string" && choices.has(answer.choice)
            && probabilities && isProbability(answer.confidence)) {
            return { status: "answered", type: "choice", choice: answer.choice, probabilities, confidence: answer.confidence };
          }
        } else if (request.type !== "choice" && answer.type === "predicate" && isProbability(answer.probability)) {
          return { status: "answered", type: "predicate", probability: answer.probability };
        }
      }
      return { status: "error", message: "Decisions endpoint returned an invalid answer." };
    } catch {
      return { status: "error", message: "Decisions request failed." };
    }
  };
}

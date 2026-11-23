import { Output, jsonSchema } from "ai";

export type AskOmaConfidence = "high" | "medium" | "low";

export interface AskOmaDiagnosticReport {
  schema_version: "oma.ask-oma-diagnostic-report.v1";
  summary: string;
  observations: Array<{
    statement: string;
    evidence_refs: string[];
  }>;
  hypotheses: Array<{
    hypothesis: string;
    confidence: AskOmaConfidence;
    evidence_refs: string[];
    counter_evidence: string[];
    next_verification: string;
  }>;
  recommendations: Array<{
    action: string;
    rationale: string;
    evidence_refs: string[];
  }>;
  limitations: string[];
}

const schema = jsonSchema<AskOmaDiagnosticReport>({
  type: "object",
  additionalProperties: false,
  required: ["schema_version", "summary", "observations", "hypotheses", "recommendations", "limitations"],
  properties: {
    schema_version: { type: "string", const: "oma.ask-oma-diagnostic-report.v1" },
    summary: { type: "string" },
    observations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["statement", "evidence_refs"],
        properties: {
          statement: { type: "string" },
          evidence_refs: { type: "array", items: { type: "string" } },
        },
      },
    },
    hypotheses: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["hypothesis", "confidence", "evidence_refs", "counter_evidence", "next_verification"],
        properties: {
          hypothesis: { type: "string" },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
          evidence_refs: { type: "array", items: { type: "string" } },
          counter_evidence: { type: "array", items: { type: "string" } },
          next_verification: { type: "string" },
        },
      },
    },
    recommendations: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["action", "rationale", "evidence_refs"],
        properties: {
          action: { type: "string" },
          rationale: { type: "string" },
          evidence_refs: { type: "array", items: { type: "string" } },
        },
      },
    },
    limitations: { type: "array", items: { type: "string" } },
  },
});

export const askOmaDiagnosticReportOutput = Output.object({
  schema,
  name: "ask_oma_diagnostic_report",
  description: "An evidence-backed Ask OMA diagnostic report",
});

/** Reject model-invented evidence ids and make unsupported claims visibly low confidence. */
export function groundAskOmaDiagnosticReport(
  report: AskOmaDiagnosticReport,
  validEvidenceRefs: string[],
  evidenceLimitations: string[],
): AskOmaDiagnosticReport {
  const valid = new Set(validEvidenceRefs);
  const refs = (values: string[]) => [...new Set(values.filter((value) => valid.has(value)))];
  return {
    ...report,
    observations: report.observations.map((item) => ({ ...item, evidence_refs: refs(item.evidence_refs) })),
    hypotheses: report.hypotheses.map((item) => {
      const evidence_refs = refs(item.evidence_refs);
      return {
        ...item,
        confidence: evidence_refs.length === 0 ? "low" : item.confidence,
        evidence_refs,
        counter_evidence: evidence_refs.length === 0
          ? [...item.counter_evidence, "No valid normalized evidence reference supports this hypothesis."]
          : item.counter_evidence,
      };
    }),
    recommendations: report.recommendations.map((item) => ({ ...item, evidence_refs: refs(item.evidence_refs) })),
    limitations: [...new Set([...evidenceLimitations, ...report.limitations])],
  };
}

/**
 * Some OpenAI-compatible proxies return a successful text completion but do
 * not honour JSON-schema response formatting. AI SDK then throws lazily when
 * `result.output` is read. Preserve the useful text and return a grounded,
 * explicitly low-confidence report instead of turning Ask OMA into a 500.
 */
export function resolveAskOmaDiagnosticReport(input: {
  getOutput: () => AskOmaDiagnosticReport;
  text: string;
  evidenceRefs: string[];
  evidenceLimitations: string[];
}): AskOmaDiagnosticReport {
  try {
    return groundAskOmaDiagnosticReport(input.getOutput(), input.evidenceRefs, input.evidenceLimitations);
  } catch {
    const parsed = parseDiagnosticReport(input.text);
    if (parsed) return groundAskOmaDiagnosticReport(parsed, input.evidenceRefs, input.evidenceLimitations);
    return groundAskOmaDiagnosticReport({
      schema_version: "oma.ask-oma-diagnostic-report.v1",
      summary: fallbackSummary(input.text),
      observations: [],
      hypotheses: [{
        hypothesis: "The provider response could not be validated as a structured Ask OMA diagnostic report.",
        confidence: "low",
        evidence_refs: [],
        counter_evidence: ["No provider-valid structured output was available."],
        next_verification: "Retry with a provider/model that supports JSON-schema responses, or inspect the provider response-format configuration.",
      }],
      recommendations: [],
      limitations: ["structured_output_unavailable"],
    }, input.evidenceRefs, input.evidenceLimitations);
  }
}

/** Never render a provider's unvalidated JSON response as a user-facing answer.
 * It is usually an echo of the evidence envelope rather than a diagnosis. */
function fallbackSummary(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "The configured provider returned no structured diagnostic output.";
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object") {
      return "The diagnostic model returned an unrecognized JSON payload instead of an analysis. Retry the request or use a model that follows the Ask OMA report contract.";
    }
  } catch {
    // Plain text remains useful as a low-confidence fallback.
  }
  return trimmed;
}

export function renderAskOmaDiagnosticReport(report: AskOmaDiagnosticReport): string {
  const sections = [`## What matters\n\n${compactDiagnosticText(report.summary, 420)}`];
  const observations = report.observations.slice(0, 3);
  if (observations.length > 0) {
    sections.push(`## Evidence\n\n${observations.map((item) => `- ${compactDiagnosticText(item.statement, 220)}`).join("\n")}`);
  }
  const hypothesis = report.hypotheses[0];
  if (hypothesis) {
    const uncertainty = hypothesis.counter_evidence.length > 0
      ? ` Caveat: ${compactDiagnosticText(hypothesis.counter_evidence[0]!, 160)}`
      : "";
    sections.push(`## Likely cause\n\n- ${compactDiagnosticText(hypothesis.hypothesis, 220)} (${hypothesis.confidence} confidence).${uncertainty}\n- Verify: ${compactDiagnosticText(hypothesis.next_verification, 220)}`);
  }
  const recommendations = report.recommendations.slice(0, 3);
  if (recommendations.length > 0) {
    sections.push(`## Next action\n\n${recommendations.map((item, index) => `${index + 1}. ${compactDiagnosticText(item.action, 220)}`).join("\n")}`);
  }
  if (report.limitations.length > 0) {
    sections.push(`## Caveat\n\n${compactDiagnosticText(report.limitations[0]!, 220)}`);
  }
  return sections.join("\n\n");
}

function compactDiagnosticText(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  const boundary = normalized.lastIndexOf(" ", maxLength - 1);
  return `${normalized.slice(0, boundary > 0 ? boundary : maxLength - 1).trimEnd()}…`;
}

function parseDiagnosticReport(text: string): AskOmaDiagnosticReport | null {
  const candidate = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  for (const json of [candidate, ...embeddedJsonObjects(candidate)]) {
    try {
      const value = JSON.parse(json) as unknown;
      if (isDiagnosticReport(value)) return value;
      const normalized = normalizeDiagnosticReport(value);
      if (normalized) return normalized;
    } catch {
      // Providers sometimes put a valid JSON object between Markdown prose.
    }
  }
  return null;
}

/** Extract complete JSON objects without being confused by braces in strings. */
function embeddedJsonObjects(text: string): string[] {
  const objects: string[] = [];
  for (let start = text.indexOf("{"); start !== -1; start = text.indexOf("{", start + 1)) {
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const character = text[index]!;
      if (quoted) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') quoted = false;
        continue;
      }
      if (character === '"') quoted = true;
      else if (character === "{") depth += 1;
      else if (character === "}" && --depth === 0) {
        objects.push(text.slice(start, index + 1));
        break;
      }
    }
  }
  return objects;
}

/** Accept a bounded legacy/model variant instead of rendering valid evidence as raw JSON. */
function normalizeDiagnosticReport(value: unknown): AskOmaDiagnosticReport | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const refs = (item: unknown) => Array.isArray(item) ? item.filter((ref): ref is string => typeof ref === "string") : [];
  const analysis = Array.isArray(raw.analysis) ? raw.analysis : [];
  const summaryObject = raw.summary && typeof raw.summary === "object" ? raw.summary as Record<string, unknown> : undefined;
  const diagnosticSummary = raw.diagnostic_summary && typeof raw.diagnostic_summary === "object"
    ? raw.diagnostic_summary as Record<string, unknown>
    : undefined;
  const summary = typeof raw.summary === "string"
    ? raw.summary
    : typeof summaryObject?.overall_assessment === "string"
      ? summaryObject.overall_assessment
      : typeof diagnosticSummary?.observation === "string"
        ? diagnosticSummary.observation
      : analysis.length > 0 && analysis[0] && typeof analysis[0] === "object" && typeof (analysis[0] as Record<string, unknown>).summary === "string"
      ? String((analysis[0] as Record<string, unknown>).summary)
      : null;
  if (!summary) return null;
  const observations = Array.isArray(raw.observations)
    ? raw.observations.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const row = item as Record<string, unknown>;
        const statement = typeof row.statement === "string" ? row.statement : typeof row.claim === "string" ? row.claim : null;
        return statement ? [{ statement, evidence_refs: refs(row.evidence_refs) }] : [];
      })
    : [];
  const causal = Array.isArray(raw.causal_chain)
    ? raw.causal_chain.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const row = item as Record<string, unknown>;
        return typeof row.detail === "string" ? [{ statement: row.detail, evidence_refs: refs(row.evidence_refs) }] : [];
      })
    : [];
  const analysisObservations = analysis.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    return typeof row.summary === "string" ? [{ statement: row.summary, evidence_refs: refs(row.evidence_refs) }] : [];
  });
  const findingObservations = Array.isArray(raw.findings) ? raw.findings.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    return typeof row.observation === "string" ? [{
      statement: row.observation,
      evidence_refs: refs(row.evidence_refs),
    }] : [];
  }) : [];
  const recommendations = Array.isArray(raw.errors)
    ? raw.errors.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const row = item as Record<string, unknown>;
        return typeof row.needed_to_make_progress === "string"
          ? [{ action: row.needed_to_make_progress, rationale: typeof row.exact_error === "string" ? row.exact_error : "Model-reported diagnostic error.", evidence_refs: refs(row.evidence_refs) }]
          : [];
      })
    : [];
  if (typeof raw.next_verification === "string") {
    const observation = raw.observation && typeof raw.observation === "object" ? raw.observation as Record<string, unknown> : undefined;
    recommendations.push({ action: raw.next_verification, rationale: "Model-proposed verification step.", evidence_refs: refs(observation?.evidence_refs) });
  }
  if (Array.isArray(raw.findings)) {
    for (const item of raw.findings) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const nextVerification = typeof row.concrete_next_verification === "string"
        ? row.concrete_next_verification
        : typeof row.next_verification === "string" ? row.next_verification : null;
      if (nextVerification) {
        recommendations.push({
          action: nextVerification,
          rationale: typeof row.impact === "string" ? row.impact : "Model-proposed verification step.",
          evidence_refs: refs(row.evidence_refs),
        });
      }
    }
  }
  const conclusion = raw.conclusion && typeof raw.conclusion === "object" ? raw.conclusion as Record<string, unknown> : undefined;
  if (typeof conclusion?.recommendation === "string") {
    recommendations.push({ action: conclusion.recommendation, rationale: "Model conclusion.", evidence_refs: [] });
  }
  if (Array.isArray(raw.recommended_resolution_order)) {
    for (const action of raw.recommended_resolution_order) {
      if (typeof action === "string") {
        recommendations.push({ action, rationale: "Model-proposed resolution order.", evidence_refs: [] });
      }
    }
  }
  return {
    schema_version: "oma.ask-oma-diagnostic-report.v1",
    summary,
    observations: [...observations, ...analysisObservations, ...findingObservations, ...causal],
    hypotheses: [],
    recommendations,
    limitations: ["normalized_provider_variant", ...(Array.isArray(raw.counter_evidence_or_uncertainty) ? ["provider_report_includes_uncertainty"] : [])],
  };
}

function isDiagnosticReport(value: unknown): value is AskOmaDiagnosticReport {
  if (!value || typeof value !== "object") return false;
  const report = value as Partial<AskOmaDiagnosticReport>;
  return report.schema_version === "oma.ask-oma-diagnostic-report.v1"
    && typeof report.summary === "string"
    && Array.isArray(report.observations)
    && Array.isArray(report.hypotheses)
    && Array.isArray(report.recommendations)
    && Array.isArray(report.limitations);
}

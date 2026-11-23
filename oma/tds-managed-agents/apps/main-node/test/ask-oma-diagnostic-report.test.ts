import { describe, expect, it } from "vitest";
import {
  groundAskOmaDiagnosticReport,
  resolveAskOmaDiagnosticReport,
  renderAskOmaDiagnosticReport,
  type AskOmaDiagnosticReport,
} from "../src/lib/ask-oma-diagnostic-report.js";

const report: AskOmaDiagnosticReport = {
  schema_version: "oma.ask-oma-diagnostic-report.v1",
  summary: "One task failed.",
  observations: [{ statement: "The verifier failed the task.", evidence_refs: ["score-1", "invented-1"] }],
  hypotheses: [{
    hypothesis: "The model may have missed an instruction.",
    confidence: "high",
    evidence_refs: ["invented-1"],
    counter_evidence: [],
    next_verification: "Repeat with the same snapshot and a second model.",
  }],
  recommendations: [{ action: "Run a controlled comparison.", rationale: "Isolate the model factor.", evidence_refs: ["score-1"] }],
  limitations: ["Model logs were unavailable."],
};

describe("Ask OMA DiagnosticReport", () => {
  it("extracts and normalizes a diagnostic report embedded between provider prose", () => {
    const resolved = resolveAskOmaDiagnosticReport({
      getOutput: () => { throw new Error("provider schema mismatch"); },
      text: `Summary
{ "schema_version": "oma.ask-oma-diagnostic-report.v1", "diagnostic_summary": { "observation": "The mounted file could not be downloaded.", "evidence_refs": ["event:35"] }, "findings": [{ "observation": "The tester did not run.", "evidence_refs": ["event:57"], "concrete_next_verification": "Repair the mount and rerun the tester." }], "cross_cutting_observations": [], "recommended_resolution_order": ["Validate the mounted artifact."] }

Hypotheses
The raw response continues here.`,
      evidenceRefs: ["event:35", "event:57"],
      evidenceLimitations: [],
    });

    expect(resolved.summary).toBe("The mounted file could not be downloaded.");
    expect(resolved.observations).toEqual(expect.arrayContaining([
      { statement: "The tester did not run.", evidence_refs: ["event:57"] },
    ]));
    expect(resolved.recommendations).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "Repair the mount and rerun the tester." }),
      expect.objectContaining({ action: "Validate the mounted artifact." }),
    ]));
    expect(resolved.limitations).toContain("normalized_provider_variant");
  });

  it("normalizes provider variants that return analysis instead of the canonical report fields", async () => {
    const { resolveAskOmaDiagnosticReport } = await import("../src/lib/ask-oma-diagnostic-report.js");
    const report = resolveAskOmaDiagnosticReport({
      getOutput: () => { throw new Error("provider schema mismatch"); },
      text: JSON.stringify({
        schema_version: "oma.ask-oma-diagnostic-report.v1",
        observation: { evidence_refs: ["event:1"] },
        analysis: [{ topic: "flow", summary: "The tool call completed.", evidence_refs: ["event:1"] }],
        next_verification: "Inspect the tool payload.",
      }),
      evidenceRefs: ["event:1"],
      evidenceLimitations: [],
    });
    expect(report.summary).toBe("The tool call completed.");
    expect(report.observations[0]?.evidence_refs).toEqual(["event:1"]);
    expect(report.recommendations[0]?.action).toBe("Inspect the tool payload.");
  });

  it("normalizes performance findings with an object summary", async () => {
    const { resolveAskOmaDiagnosticReport } = await import("../src/lib/ask-oma-diagnostic-report.js");
    const report = resolveAskOmaDiagnosticReport({
      getOutput: () => { throw new Error("provider schema mismatch"); },
      text: JSON.stringify({
        schema_version: "oma.ask-oma-diagnostic-report.v1",
        summary: { overall_assessment: "No bottleneck is proven." },
        findings: [{ observation: "No timeout was observed.", impact: "No verified timeout.", next_verification: "Inspect execution logs.", evidence_refs: ["event:1"] }],
        conclusion: { recommendation: "Collect latency telemetry." },
      }),
      evidenceRefs: ["event:1"], evidenceLimitations: [],
    });
    expect(report.summary).toBe("No bottleneck is proven.");
    expect(report.observations).toHaveLength(1);
    expect(report.recommendations.map((item) => item.action)).toEqual(["Inspect execution logs.", "Collect latency telemetry."]);
  });
  it("falls back to an evidence-limited report when the provider returns no structured output", () => {
    const resolved = resolveAskOmaDiagnosticReport({
      getOutput: () => { throw new Error("No output generated."); },
      text: "Try comparing the same run with the model changed.",
      evidenceRefs: ["score-1"],
      evidenceLimitations: [],
    });
    expect(resolved.summary).toContain("Try comparing");
    expect(resolved.hypotheses[0]).toMatchObject({ confidence: "low", evidence_refs: [] });
    expect(resolved.limitations).toContain("structured_output_unavailable");
  });

  it("does not expose an echoed evidence JSON payload as the diagnostic answer", () => {
    const resolved = resolveAskOmaDiagnosticReport({
      getOutput: () => { throw new Error("provider schema mismatch"); },
      text: JSON.stringify({
        schema_version: "oma.ask-oma-diagnostic-report.v1",
        question: "Identify errors",
        session: { id: "sess-1" },
      }),
      evidenceRefs: [],
      evidenceLimitations: [],
    });
    expect(resolved.summary).toContain("unrecognized JSON payload");
    expect(resolved.summary).not.toContain("sess-1");
  });

  it("removes invented references and downgrades unsupported hypotheses", () => {
    const grounded = groundAskOmaDiagnosticReport(report, ["score-1"], ["snapshot_provenance_missing:skill"]);
    expect(grounded.observations[0]?.evidence_refs).toEqual(["score-1"]);
    expect(grounded.hypotheses[0]?.evidence_refs).toEqual([]);
    expect(grounded.hypotheses[0]?.confidence).toBe("low");
    expect(grounded.hypotheses[0]?.counter_evidence[0]).toMatch(/No valid normalized evidence/);
    expect(grounded.limitations).toContain("snapshot_provenance_missing:skill");
  });

  it("renders a readable answer without exposing internal evidence identifiers", () => {
    const markdown = renderAskOmaDiagnosticReport(groundAskOmaDiagnosticReport(report, ["score-1"], []));
    expect(markdown).toContain("## What matters");
    expect(markdown).toContain("Verify:");
    expect(markdown).not.toContain("score-1");
    expect(markdown).not.toContain("Evidence:");
  });

  it("keeps a diagnostic answer skimmable when the model returns excessive detail", () => {
    const markdown = renderAskOmaDiagnosticReport({
      ...report,
      summary: "The most important issue is a model timeout. Retry the model request after verifying service availability.",
      observations: Array.from({ length: 5 }, (_, index) => ({ statement: `Observation ${index + 1}`, evidence_refs: [] })),
      hypotheses: Array.from({ length: 3 }, (_, index) => ({
        hypothesis: `Hypothesis ${index + 1}`,
        confidence: "medium" as const,
        evidence_refs: [],
        counter_evidence: [`Uncertainty ${index + 1}`],
        next_verification: `Verify ${index + 1}`,
      })),
      recommendations: Array.from({ length: 4 }, (_, index) => ({ action: `Action ${index + 1}`, rationale: `Why ${index + 1}`, evidence_refs: [] })),
      limitations: ["First limitation", "Second limitation"],
    });

    expect(markdown).toContain("## What matters");
    expect(markdown).toContain("Observation 3");
    expect(markdown).not.toContain("Observation 4");
    expect(markdown).toContain("Action 3");
    expect(markdown).not.toContain("Action 4");
    expect(markdown).not.toContain("Hypothesis 2");
  });
});

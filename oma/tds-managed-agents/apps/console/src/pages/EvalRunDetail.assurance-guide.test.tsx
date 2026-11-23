import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AssuranceReportV1 } from "@open-managed-agents/api-types";
import { deriveAssuranceGuide, manualScanDraft, submitManualScan } from "./EvalRunDetail";
import { AskOmaPanel } from "./SessionDetail";

describe("Assurance Workbench Console", () => {
  it("collapses duplicate dimensions onto the one failed trial instead of listing the full denominator", () => {
    const guide = deriveAssuranceGuide({
      run_id: "run-1",
      decision: { reasons: [
        { code: "effectiveness_below_threshold", message: "Effectiveness below threshold.", evidence_refs: ["eval-trial:run-1:Passing task:0", "eval-trial:run-1:Skill instruction contract:0"] },
        { code: "reliability_below_threshold", message: "Reliability below threshold.", evidence_refs: ["eval-trial:run-1:Passing task:0", "eval-trial:run-1:Skill instruction contract:0"] },
      ] },
    } as unknown as AssuranceReportV1, [
      { id: "Passing task", trials: [{ trial_index: 0, status: "completed", evaluation_status: "passed" }] },
      { id: "Skill instruction contract", trials: [{ trial_index: 0, status: "completed", evaluation_status: "failed" }] },
    ]);
    expect(guide).toHaveLength(1);
    expect(guide[0]).toMatchObject({
      message: "Skill instruction contract failed and is the shared cause of effectiveness and reliability failure.",
      evidenceRefs: ["eval-trial:run-1:Skill instruction contract:0"],
    });
  });

  it("records a manual scan once and refreshes without a duplicate rescore", async () => {
    const calls: string[] = [];
    await submitManualScan({
      runId: "run-1",
      draft: { scanner: { id: "operator-scan", version: "1", config_digest: "sha256:x" }, category: "other", severity: "low", explanation: "observed", evidence_refs: ["eval-trial:trial-1"] },
      api: async <T,>(path: string) => { calls.push(path); return {} as T; },
      invalidate: async (path) => { calls.push(`invalidate:${path}`); },
    });
    expect(calls).toEqual([
      "/v1/evals/runs/run-1/scan",
      "invalidate:/v1/evals/runs/run-1",
      "invalidate:/v1/evals/runs/run-1/scan",
    ]);
  });

  it("keeps the Session Ask OMA panel backward compatible without optional history props", () => {
    render(<AskOmaPanel answer="Existing single-answer behavior" action="custom" question="" loading={false} onQuestionChange={() => {}} onAsk={() => {}} onClose={() => {}} />);
    expect(screen.getByText("Existing single-answer behavior")).toBeInTheDocument();
  });

  it("routes an evidence chip click to the caller", () => {
    const refs: string[] = [];
    render(<AskOmaPanel answer="Answer" action="custom" question="" loading={false} onQuestionChange={() => {}} onAsk={() => {}} onClose={() => {}} messages={[{ id: "m1", answer: "Answer", evidenceRefs: ["eval-trial:trial-1"] }]} onEvidenceRefClick={(ref) => refs.push(ref)} />);
    fireEvent.click(screen.getByRole("button", { name: "eval-trial:trial-1" }));
    expect(refs).toEqual(["eval-trial:trial-1"]);
  });

  it("keeps history visible when the panel is reopened with no current answer", () => {
    render(<AskOmaPanel answer="" action="custom" question="" loading={false} onQuestionChange={() => {}} onAsk={() => {}} onClose={() => {}} messages={[{ id: "m1", answer: "Earlier diagnostic answer" }]} />);
    expect(screen.getByText("Earlier diagnostic answer")).toBeInTheDocument();
    expect(screen.queryByText("Choose a prompt above or ask a custom question.")).not.toBeInTheDocument();
  });

  it("shows a bounded intent choice instead of generic suggestions when routing needs confirmation", () => {
    const selected: string[] = [];
    render(<AskOmaPanel
      answer=""
      action="custom"
      question="Why did this session fail?"
      loading={false}
      onQuestionChange={() => {}}
      onAsk={() => {}}
      onClose={() => {}}
      selection={{
        question: "Why did this session fail?",
        reason: "low_confidence",
        candidates: [
          { id: "explain", description: "Explain how OMA works." },
          { id: "diagnose", description: "Analyze this session's trace." },
        ],
      }}
      onSelectIntent={(intent) => selected.push(intent)}
    />);

    expect(screen.getByText("Choose how Ask OMA should help")).toBeInTheDocument();
    expect(screen.queryByText("How can I help?")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Diagnose this Session/i }));
    expect(selected).toEqual(["diagnose"]);
  });

  it("uses a caller-provided readable label for evidence chips", () => {
    render(<AskOmaPanel answer="Answer" action="custom" question="" loading={false} onQuestionChange={() => {}} onAsk={() => {}} onClose={() => {}} messages={[{ id: "m1", answer: "Answer", evidenceRefs: ["session:sess-1:event:31"] }]} onEvidenceRefClick={() => {}} formatEvidenceRef={() => "Session event #31"} />);
    expect(screen.getByRole("button", { name: "Session event #31" })).toHaveAttribute("title", "session:sess-1:event:31");
  });

  it("clears the submitted chat text immediately while Ask OMA is processing", () => {
    function ControlledPanel() {
      const [question, setQuestion] = useState("");
      const [loading, setLoading] = useState(false);
      return <AskOmaPanel
        answer=""
        action="custom"
        question={question}
        loading={loading}
        onQuestionChange={setQuestion}
        onAsk={() => setLoading(true)}
        onClose={() => {}}
      />;
    }

    render(<ControlledPanel />);
    const textbox = screen.getByPlaceholderText("Ask about this session...");
    fireEvent.change(textbox, { target: { value: "Why did this session fail?" } });
    fireEvent.submit(textbox.closest("form")!);

    expect(textbox).toHaveValue("");
    expect(screen.getByText("Why did this session fail?")).toBeInTheDocument();
  });
});

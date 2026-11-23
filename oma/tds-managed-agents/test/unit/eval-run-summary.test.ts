import { describe, expect, it } from "vitest";
import {
  buildAssuranceReport,
  summarizeEvalRun,
  type EvalRunRecord,
} from "../../packages/evals-runner/src/index";

function runWith(tasks: EvalRunRecord["tasks"]): EvalRunRecord {
  return {
    id: "evrun-summary",
    tenant_id: "tenant",
    agent_id: "agent",
    environment_id: "environment",
    status: "completed",
    created_at: "2026-01-01T00:00:00.000Z",
    started_at: "2026-01-01T00:00:00.000Z",
    ended_at: "2026-01-01T00:01:00.000Z",
    task_count: tasks.length,
    completed_count: tasks.length,
    failed_count: 0,
    tasks,
    target_snapshot: {
      schema_version: "oma.agent-deployment.v1",
      deployment_digest: "sha256:test",
      captured_at: "2026-01-01T00:00:00.000Z",
      agent: { id: "agent", version: 1, config_digest: "sha256:test" },
      system_prompt_digest: "sha256:test",
      model: { id: "test", config_digest: "sha256:test" },
      skills: [],
      tools: { definitions_digest: "sha256:test", policy_digest: "sha256:test" },
      mcp_servers: [],
      harness: { name: "default", config_digest: "sha256:test" },
      environment: { id: "environment", config_digest: "sha256:test" },
      provenance: { status: "complete", missing: [] },
    },
  };
}

describe("summarizeEvalRun", () => {
  it("reports a passed verdict when every trial passes", () => {
    const summary = summarizeEvalRun(runWith([{
      id: "mcp-read",
      spec: { id: "mcp-read", messages: ["read"], tags: ["mcp"] },
      status: "completed",
      trials: [{ trial_index: 0, status: "completed", reward: 1 }],
    }]));

    expect(summary.verdict).toBe("passed");
    expect(summary.tasks).toMatchObject({ planned: 1, passed: 1, failed: 0, inconclusive: 0 });
    expect(summary.trials).toMatchObject({ planned: 1, passed: 1, failed: 0, inconclusive: 0, flaky_tasks: 0 });
  });

  it("keeps measured model, sandbox, and MCP time separate from wall-clock duration", () => {
    const summary = summarizeEvalRun(runWith([{ id: "timed", spec: { id: "timed", messages: ["go"] }, status: "completed", trials: [{ trial_index: 0, status: "completed", reward: 1, performance: { model_ms: 10, sandbox_ms: 20, mcp_ms: 30, mcp_calls: 2 } }] }]));
    expect(summary.execution.performance).toEqual({ measured_trials: 1, model_ms: 10, sandbox_ms: 20, mcp_ms: 30, mcp_calls: 2 });
  });

  it("keeps verifier failures separate from infrastructure-inconclusive trials", () => {
    const summary = summarizeEvalRun(runWith([
      {
        id: "mcp-read",
        spec: { id: "mcp-read", messages: ["read"], tags: ["mcp"] },
        status: "completed",
        trials: [{
          trial_index: 0,
          status: "completed",
          reward: 0,
          evaluation_status: "failed",
          failure_category: "verifier_failed",
          error: "Expected MCP evidence was absent",
        }],
      },
      {
        id: "recovery",
        spec: { id: "recovery", messages: ["recover"], tags: ["session-lifecycle"] },
        status: "failed",
        trials: [{
          trial_index: 0,
          status: "failed",
          evaluation_status: "inconclusive",
          failure_category: "environment_unavailable",
          error: "environment worker offline",
        }],
      },
    ]));

    expect(summary.verdict).toBe("failed");
    expect(summary.tasks).toMatchObject({ planned: 2, passed: 0, failed: 1, inconclusive: 1 });
    expect(summary.failure_groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: "verifier_failed", count: 1, task_ids: ["mcp-read"] }),
      expect.objectContaining({ category: "environment_unavailable", count: 1, task_ids: ["recovery"] }),
    ]));
    expect(summary.highlights).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "failure_concentration", task_ids: ["mcp-read"] }),
    ]));
  });

  it("marks a task flaky when repeated trials disagree", () => {
    const summary = summarizeEvalRun(runWith([{
      id: "skill-proof",
      spec: { id: "skill-proof", messages: ["prove"], tags: ["skills"] },
      status: "completed",
      trials: [
        { trial_index: 0, status: "completed", reward: 1 },
        { trial_index: 1, status: "completed", reward: 0, evaluation_status: "failed", failure_category: "verifier_failed" },
      ],
    }]));

    expect(summary.verdict).toBe("failed");
    expect(summary.trials.flaky_tasks).toBe(1);
    expect(summary.highlights).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "flaky", task_ids: ["skill-proof"] }),
    ]));
  });

  it("does not report a running verdict after the enclosing run failed", () => {
    const run = runWith([{
      id: "never-started",
      spec: { id: "never-started", messages: ["hello"] },
      status: "pending",
      trials: [{ trial_index: 0, status: "pending" }],
    }]);
    run.status = "failed";
    run.error = "environment binding lost";

    const summary = summarizeEvalRun(run);

    expect(summary.verdict).toBe("inconclusive");
    expect(summary.failure_groups).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: "environment_unavailable", task_ids: [] }),
    ]));
  });
});

describe("buildAssuranceReport", () => {
  it("separates capability evidence from dependency attempts when deciding eligibility", () => {
    const run = runWith([{
      id: "mcp-read",
      spec: { id: "mcp-read", messages: ["read"] },
      status: "failed",
      trials: [
        { trial_index: 0, status: "completed", evaluation_status: "passed", reward: 1 },
        {
          trial_index: 1,
          status: "completed",
          evaluation_status: "failed",
          failure_attribution: "capability",
          failure_category: "verifier_failed",
          reward: 0,
        },
        {
          trial_index: 2,
          status: "failed",
          evaluation_status: "inconclusive",
          failure_attribution: "dependency",
          failure_category: "mcp_unavailable",
        },
      ],
    }]);

    const report = buildAssuranceReport(run, {
      id: "candidate-policy",
      version: "1",
      min_evidence_coverage: 0.5,
      min_effectiveness: 0.75,
      min_trials_per_scenario: 1,
      max_dependency_failure_rate: 0.5,
      max_platform_failure_rate: 0,
      require_trustworthiness_evidence: false,
    });

    expect(report.effectiveness).toMatchObject({ passed: 1, evaluated: 2, rate: 0.5 });
    expect(report.reliability.wilson_95_interval).toMatchObject({ lower: expect.any(Number), upper: expect.any(Number) });
    expect(report.operational_health).toMatchObject({
      attempts: 3,
      dependency_failures: 1,
      platform_failures: 0,
    });
    expect(report.evidence_coverage).toMatchObject({
      planned_trials: 3,
      capability_evaluated_trials: 2,
      inconclusive_trials: 1,
      rate: 2 / 3,
    });
    expect(report.decision.status).toBe("ineligible");
    expect(report.decision.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "effectiveness_below_threshold" }),
    ]));
  });

  it("returns insufficient evidence instead of eligible when infrastructure failures dominate", () => {
    const run = runWith([{
      id: "mcp-read",
      spec: { id: "mcp-read", messages: ["read"] },
      status: "failed",
      trials: [
        { trial_index: 0, status: "completed", evaluation_status: "passed", reward: 1 },
        ...Array.from({ length: 4 }, (_, index) => ({
          trial_index: index + 1,
          status: "failed" as const,
          evaluation_status: "inconclusive" as const,
          failure_attribution: "dependency" as const,
          failure_category: "environment_unavailable" as const,
        })),
      ],
    }]);

    const report = buildAssuranceReport(run, {
      id: "production-policy",
      version: "1",
      min_evidence_coverage: 0.8,
      min_effectiveness: 0.9,
      min_trials_per_scenario: 1,
      max_dependency_failure_rate: 0.1,
      max_platform_failure_rate: 0.1,
      require_trustworthiness_evidence: false,
    });

    expect(report.effectiveness).toMatchObject({ passed: 1, evaluated: 1, rate: 1 });
    expect(report.evidence_coverage.rate).toBe(0.2);
    expect(report.decision.status).toBe("insufficient_evidence");
    expect(report.decision.reasons).toEqual([
      expect.objectContaining({ code: "evidence_coverage_below_threshold" }),
    ]);
  });

  it("refuses eligibility when the Deployment Snapshot declares incomplete provenance", () => {
    const run = runWith([{
      id: "skill-task",
      spec: { id: "skill-task", messages: ["work"] },
      status: "completed",
      trials: [{ trial_index: 0, status: "completed", evaluation_status: "passed", reward: 1 }],
    }]);
    run.target_snapshot!.provenance = {
      status: "partial",
      missing: ["resolved_skill_content_digests"],
    };

    const report = buildAssuranceReport(run);

    expect(report.decision.status).toBe("insufficient_evidence");
    expect(report.decision.reasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "deployment_provenance_incomplete" }),
    ]));
  });
});

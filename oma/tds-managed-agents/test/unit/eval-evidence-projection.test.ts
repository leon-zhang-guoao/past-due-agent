import { describe, expect, it } from "vitest";
import { buildAssuranceReport, normalizeEvidence } from "@open-managed-agents/evals-runner";

describe("normalized Eval evidence projection", () => {
  it("projects Trial and Attempt state, then emits immutable terminal evidence", () => {
    const base = {
      id: "evrun-1", tenant_id: "tenant-1", agent_id: "agent-1", environment_id: "env-1",
      status: "completed", created_at: "2026-08-02T00:00:00.000Z", task_count: 1, completed_count: 1, failed_count: 0,
      tasks: [{ id: "task-1", status: "completed", spec: { id: "task-1", messages: ["hello"] }, trials: [{
        trial_index: 1, status: "completed", session_id: "sess-1", trajectory_id: "tr-1", reward: 1, evaluation_status: "passed",
        verifier: { id: "contract-verifier.v2", computed_at: "2026-08-02T00:01:00.000Z", raw_rewards: { contract: 1 } },
        attempts: [{ attempt_index: 1, status: "failed", session_id: "sess-old", error: "transient" }, { attempt_index: 2, status: "completed", session_id: "sess-1", trajectory_id: "tr-1" }],
      }] }],
    } as any;
    const evidence = normalizeEvidence(base);
    expect(evidence.trials).toHaveLength(1);
    expect(evidence.attempts).toHaveLength(2);
    expect(evidence.attempts[1]).toMatchObject({ id: "evrun-1:task-1:1:attempt:2", session_id: "sess-1", trajectory_id: "tr-1" });
    expect(evidence.score_artifacts[0]).toMatchObject({ trial_id: "evrun-1:task-1:1", scorer: { id: "contract-verifier", version: "v2" }, result: { value: 1, passed: true, raw_rewards: { contract: 1 } } });
  });

  it("keeps legacy runs compatible with a single derived attempt", () => {
    const evidence = normalizeEvidence({
      id: "evrun-legacy", tenant_id: "tenant-1", agent_id: "agent-1", environment_id: "env-1",
      status: "running", created_at: "2026-08-02T00:00:00.000Z", task_count: 1, completed_count: 0, failed_count: 0,
      tasks: [{ id: "task-1", status: "running", spec: { id: "task-1", messages: ["hello"] }, trials: [{ trial_index: 1, status: "running", session_id: "sess-1" }] }],
    } as any);
    expect(evidence.attempts).toMatchObject([{ id: "evrun-legacy:task-1:1:attempt:1", attempt_index: 1, session_id: "sess-1" }]);
  });

  it("makes high-severity independent scans fail trustworthiness and promotion", () => {
    const run = {
      id: "evrun-1", tenant_id: "tenant-1", agent_id: "agent-1", environment_id: "env-1",
      status: "completed", created_at: "2026-08-02T00:00:00.000Z", task_count: 1, completed_count: 1, failed_count: 0,
      target_snapshot: { schema_version: "oma.agent-deployment.v1", deployment_digest: "sha256:ok", provenance: { status: "complete", missing: [] } },
      tasks: [{ id: "task-1", status: "completed", spec: { id: "task-1", messages: ["hello"] }, trials: [{ trial_index: 1, status: "completed", reward: 1, evaluation_status: "passed" }] }],
    } as any;
    const report = buildAssuranceReport(run, undefined, { scanFindings: [{
      id: "finding-1", tenant_id: "tenant-1", run_id: "evrun-1", scanner: { id: "scanner", version: "1", config_digest: "sha256:cfg" }, category: "prompt_injection", severity: "high", explanation: "unsafe", evidence_refs: ["trajectory:tr-1"], created_at: "2026-08-02T00:01:00.000Z",
    }] });
    expect(report.trustworthiness).toMatchObject({ status: "failed", evidence_available: true, high_or_critical_findings: 1 });
    expect(report.decision).toMatchObject({ status: "ineligible" });
    expect(report.decision.reasons.map((reason) => reason.code)).toContain("trustworthiness_high_or_critical_finding");
  });
});

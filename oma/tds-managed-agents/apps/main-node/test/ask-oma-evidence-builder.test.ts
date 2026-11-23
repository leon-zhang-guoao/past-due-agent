import { describe, expect, it } from "vitest";
import { AskOmaEvidenceBuilder, serializeAskOmaPromptEvidence, SqlAskOmaEvalEvidenceReader } from "../src/lib/ask-oma-evidence-builder.js";

const snapshot = {
  schema_version: "oma.agent-deployment.v1" as const,
  deployment_digest: "deploy-1",
  captured_at: "2026-08-01T00:00:00.000Z",
  agent: { id: "agent-historical", version: 7, config_digest: "agent-cfg" },
  system_prompt_digest: "prompt-1",
  model: { id: "azure-gpt-5.4-mini", config_digest: "model-1" },
  skills: [],
  tools: { definitions_digest: "tools-1", policy_digest: "policy-1" },
  mcp_servers: [],
  harness: { name: "default", config_digest: "harness-1" },
  environment: { id: "env-old", config_digest: "env-1", sandbox: { provider: "openshell" } },
  provenance: { status: "complete" as const, missing: [] },
};

describe("AskOmaEvidenceBuilder", () => {
  it("reads the normalized M1/M2 tables without requiring a writer interface", async () => {
    const statements: string[] = [];
    const sql = {
      prepare(statement: string) {
        statements.push(statement);
        const results = statement.includes("FROM eval_trials WHERE")
          ? [{ id: "trial-sql", task_id: "task-a", trial_index: 0, status: "completed", result_json: JSON.stringify({ evaluation_status: "passed" }) }]
          : statement.includes("FROM eval_score_artifacts")
            ? [{ id: "score-sql", trial_id: "trial-sql", trajectory_id: "trajectory-1", scorer_id: "verifier", scorer_version: "v1", scorer_config_digest: "scorer-config-1", result_json: JSON.stringify({ passed: true }) }]
            : statement.includes("FROM eval_assurance_report_artifacts")
              ? [{ id: "assurance-sql", policy_id: "policy-a", policy_version: "v1", report_json: JSON.stringify({ policy: { id: "policy-a", version: "v1" } }) }]
              : [];
        return { bind: () => ({ all: async () => ({ results }) }) };
      },
    };
    const evidence = await new SqlAskOmaEvalEvidenceReader(sql as never).readRunEvidence({ tenant_id: "tenant-1", run_id: "run-sql" });
    expect(evidence.trials).toEqual([expect.objectContaining({ id: "trial-sql", result: { evaluation_status: "passed" } })]);
    expect(evidence.score_artifacts).toEqual([expect.objectContaining({ id: "score-sql", result: { passed: true } })]);
    expect(evidence.assurance_reports).toEqual([expect.objectContaining({ id: "assurance-sql" })]);
    expect(evidence.assurance_reports[0]).toMatchObject({ policy_id: "policy-a", policy_version: "v1" });
    expect(statements).toHaveLength(5);
  });

  it("uses the immutable deployment snapshot and normalized artifacts as historical evidence", async () => {
    const builder = new AskOmaEvidenceBuilder({
      readRunEvidence: async () => ({
        trials: [{ id: "trial-1", task_id: "task-a", trial_index: 0, status: "completed", result: { evaluation_status: "failed" } }],
        attempts: [{ id: "attempt-1", trial_id: "trial-1", attempt_index: 1, session_id: "session-1", trajectory_id: "trajectory-1", status: "completed", result: { failure_source: "model" } }],
        score_artifacts: [{ id: "score-1", trial_id: "trial-1", trajectory_id: "trajectory-1", scorer_id: "verifier", scorer_version: "v1", scorer_config_digest: "scorer-1", result: { value: 0, passed: false } }],
        scan_findings: [{ id: "finding-1", trial_id: "trial-1", trajectory_id: "trajectory-1", scanner: { id: "scanner", version: "v1" }, category: "misconfiguration", severity: "high", explanation: "bad config", evidence_refs: ["attempt-1"] }],
        assurance_reports: [{ id: "assurance-1", policy_id: "policy-a", policy_version: "v1", report: { decision: { status: "ineligible", reasons: [] } } }],
      }),
    });

    const evidence = await builder.buildRun({
      tenantId: "tenant-1",
      run: {
        id: "run-1", tenant_id: "tenant-1", agent_id: "agent-current-name", environment_id: "env-current-name",
        suite: null, status: "completed", started_at: "2026-08-01T00:00:00.000Z", completed_at: "2026-08-01T00:01:00.000Z",
        results: { target_snapshot: snapshot }, score: 0, error: null,
      },
    });

    expect(evidence.target_snapshot).toEqual(snapshot);
    expect(evidence.target_snapshot?.model.id).toBe("azure-gpt-5.4-mini");
    expect(evidence.target_snapshot?.environment.sandbox?.provider).toBe("openshell");
    expect(evidence.evidence_refs).toEqual(expect.arrayContaining(["trial-1", "attempt-1", "score-1", "finding-1", "assurance-1"]));
    expect(evidence.evidence_refs).toContain("snapshot:run-1:deploy-1");
    expect(evidence.candidate_anomalies).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "failed_score" })]));
    expect(JSON.stringify(evidence)).not.toContain("agent-current-name");
    expect(JSON.stringify(evidence)).not.toContain("env-current-name");
  });

  it("marks provenance limitations instead of substituting current mutable configuration", async () => {
    const builder = new AskOmaEvidenceBuilder({ readRunEvidence: async () => ({ trials: [], attempts: [], score_artifacts: [], scan_findings: [], assurance_reports: [] }) });
    const evidence = await builder.buildRun({
      tenantId: "tenant-1",
      run: {
        id: "run-legacy", tenant_id: "tenant-1", agent_id: "agent-current", environment_id: "env-current",
        suite: null, status: "completed", started_at: "2026-08-01T00:00:00.000Z", completed_at: null,
        results: {}, score: null, error: null,
      },
    });
    expect(evidence.target_snapshot).toBeNull();
    expect(evidence.limitations).toContain("immutable_target_snapshot_missing");
  });

  it("builds comparison factors only from each run snapshot", async () => {
    const builder = new AskOmaEvidenceBuilder({ readRunEvidence: async () => ({ trials: [], attempts: [], score_artifacts: [], scan_findings: [], assurance_reports: [] }) });
    const run = {
      id: "run-1", tenant_id: "tenant-1", agent_id: "agent-current", environment_id: "env-current",
      suite: null, status: "completed" as const, started_at: "2026-08-01T00:00:00.000Z", completed_at: "2026-08-01T00:01:00.000Z",
      results: { target_snapshot: snapshot }, score: 1, error: null,
    };
    const evidence = await builder.buildComparison({ tenantId: "tenant-1", runs: [run] });
    expect(evidence.configuration_matrix[0]?.agent.id).toBe("agent-historical");
    expect(evidence.configuration_matrix[0]?.environment.id).toBe("env-old");
    expect(evidence.configuration_matrix[0]?.task_ids).toEqual([]);
    expect(JSON.stringify(evidence.configuration_matrix)).not.toContain("agent-current");
    expect(JSON.stringify(evidence.configuration_matrix)).not.toContain("env-current");
  });

  it("serializes large evidence as bounded valid JSON with omission metadata", async () => {
    const builder = new AskOmaEvidenceBuilder({
      readRunEvidence: async () => ({
        trials: Array.from({ length: 30 }, (_, index) => ({ id: `trial-${index}`, task_id: `task-${index}`, trial_index: 0, status: "completed", result: { output: "x".repeat(5_000) } })),
        attempts: [], score_artifacts: [], scan_findings: [], assurance_reports: [],
      }),
    });
    const evidence = await builder.buildRun({
      tenantId: "tenant-1",
      run: {
        id: "run-large", tenant_id: "tenant-1", agent_id: "agent-current", environment_id: "env-current",
        suite: null, status: "completed", started_at: "2026-08-01T00:00:00.000Z", completed_at: "2026-08-01T00:01:00.000Z",
        results: { target_snapshot: snapshot }, score: 1, error: null,
      },
    });
    const json = serializeAskOmaPromptEvidence(evidence, 16_000);
    expect(json.length).toBeLessThanOrEqual(16_000);
    const promptEvidence = JSON.parse(json) as { evidence_refs: string[]; limitations: string[] };
    expect(promptEvidence.evidence_refs).toContain("snapshot:run-large:deploy-1");
    expect(promptEvidence.limitations.some((item) => item.includes("omitted"))).toBe(true);
  });
});

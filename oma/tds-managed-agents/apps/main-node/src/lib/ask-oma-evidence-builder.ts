import type { AgentDeploymentSnapshotV1 } from "@open-managed-agents/shared";
import type { EvalRunRow } from "@open-managed-agents/evals-store";
import type { SqlClient } from "@open-managed-agents/sql-client";

export interface AskOmaStoredEvalEvidence {
  trials: Array<{ id: string; task_id: string; trial_index: number; status: string; result: Record<string, unknown> }>;
  attempts: Array<{ id: string; trial_id: string; attempt_index: number; session_id: string | null; trajectory_id: string | null; status: string; result: Record<string, unknown> }>;
  score_artifacts: Array<{ id: string; trial_id: string; trajectory_id: string | null; scorer_id: string; scorer_version: string; scorer_config_digest: string | null; result: Record<string, unknown> }>;
  scan_findings: Array<{ id: string; trial_id: string | null; trajectory_id: string | null; scanner: Record<string, unknown>; category: string; severity: string; explanation: string; evidence_refs: string[] }>;
  assurance_reports: Array<{ id: string; policy_id: string; policy_version: string; report: Record<string, unknown> }>;
}

export interface AskOmaEvalEvidenceReader {
  readRunEvidence(input: { tenant_id: string; run_id: string }): Promise<AskOmaStoredEvalEvidence>;
}

/** SQL adapter kept private to Ask OMA; M1/M2 evidence writers remain unchanged. */
export class SqlAskOmaEvalEvidenceReader implements AskOmaEvalEvidenceReader {
  constructor(private readonly sql: SqlClient) {}

  async readRunEvidence(input: { tenant_id: string; run_id: string }): Promise<AskOmaStoredEvalEvidence> {
    const [trials, attempts, scores, findings, reports] = await Promise.all([
      this.sql.prepare(`SELECT id, task_id, trial_index, status, result_json FROM eval_trials WHERE tenant_id = ? AND run_id = ? ORDER BY task_id, trial_index, id`).bind(input.tenant_id, input.run_id).all<{ id: string; task_id: string; trial_index: number; status: string; result_json: string }>(),
      this.sql.prepare(`SELECT a.id, a.trial_id, a.attempt_index, a.session_id, a.trajectory_id, a.status, a.result_json FROM eval_attempts a JOIN eval_trials t ON t.id = a.trial_id AND t.tenant_id = a.tenant_id WHERE a.tenant_id = ? AND t.run_id = ? ORDER BY a.trial_id, a.attempt_index, a.id`).bind(input.tenant_id, input.run_id).all<{ id: string; trial_id: string; attempt_index: number; session_id: string | null; trajectory_id: string | null; status: string; result_json: string }>(),
      this.sql.prepare(`SELECT s.id, s.trial_id, s.trajectory_id, s.scorer_id, s.scorer_version, s.scorer_config_digest, s.result_json FROM eval_score_artifacts s JOIN eval_trials t ON t.id = s.trial_id AND t.tenant_id = s.tenant_id WHERE s.tenant_id = ? AND t.run_id = ? ORDER BY s.created_at, s.id`).bind(input.tenant_id, input.run_id).all<{ id: string; trial_id: string; trajectory_id: string | null; scorer_id: string; scorer_version: string; scorer_config_digest: string | null; result_json: string }>(),
      this.sql.prepare(`SELECT id, trial_id, trajectory_id, scanner_json, category, severity, explanation, evidence_refs_json FROM eval_scan_findings WHERE tenant_id = ? AND run_id = ? ORDER BY created_at, id`).bind(input.tenant_id, input.run_id).all<{ id: string; trial_id: string | null; trajectory_id: string | null; scanner_json: string; category: string; severity: string; explanation: string; evidence_refs_json: string }>(),
      this.sql.prepare(`SELECT id, policy_id, policy_version, report_json FROM eval_assurance_report_artifacts WHERE tenant_id = ? AND run_id = ? ORDER BY created_at, id`).bind(input.tenant_id, input.run_id).all<{ id: string; policy_id: string; policy_version: string; report_json: string }>(),
    ]);
    return {
      trials: (trials.results ?? []).map(({ result_json, ...row }) => ({ ...row, result: JSON.parse(result_json) })),
      attempts: (attempts.results ?? []).map(({ result_json, ...row }) => ({ ...row, result: JSON.parse(result_json) })),
      score_artifacts: (scores.results ?? []).map(({ result_json, ...row }) => ({ ...row, result: JSON.parse(result_json) })),
      scan_findings: (findings.results ?? []).map(({ scanner_json, evidence_refs_json, ...row }) => ({ ...row, scanner: JSON.parse(scanner_json), evidence_refs: JSON.parse(evidence_refs_json) })),
      assurance_reports: (reports.results ?? []).map(({ report_json, ...row }) => ({ ...row, report: JSON.parse(report_json) })),
    };
  }
}

export interface AskOmaEvalRunEvidence {
  schema_version: "oma.ask-oma-eval-evidence.v1";
  run: {
    id: string;
    status: string;
    suite: string | null;
    started_at: string;
    completed_at: string | null;
    duration_ms: number | null;
    score: number | null;
    error: string | null;
  };
  target_snapshot: AgentDeploymentSnapshotV1 | null;
  normalized: AskOmaStoredEvalEvidence;
  evidence_refs: string[];
  candidate_anomalies: Array<{ kind: string; evidence_refs: string[]; detail: string }>;
  limitations: string[];
}

export interface AskOmaEvalComparisonEvidence {
  schema_version: "oma.ask-oma-eval-comparison.v1";
  runs: AskOmaEvalRunEvidence[];
  configuration_matrix: Array<Record<string, unknown> & { run_id: string; task_ids: string[] }>;
  evidence_refs: string[];
  limitations: string[];
}

/** Deterministic historical evidence projection for Ask OMA. */
export class AskOmaEvidenceBuilder {
  constructor(private readonly reader: AskOmaEvalEvidenceReader) {}

  async buildRun(input: { tenantId: string; run: EvalRunRow }): Promise<AskOmaEvalRunEvidence> {
    const normalized = await this.reader.readRunEvidence({ tenant_id: input.tenantId, run_id: input.run.id });
    const results = (input.run.results ?? {}) as { target_snapshot?: AgentDeploymentSnapshotV1 };
    const snapshot = results.target_snapshot ?? null;
    const limitations: string[] = [];
    if (!snapshot) limitations.push("immutable_target_snapshot_missing");
    else if (snapshot.provenance.status !== "complete") {
      limitations.push(...snapshot.provenance.missing.map((item) => `snapshot_provenance_missing:${item}`));
    }
    if (normalized.trials.length === 0) limitations.push("normalized_trial_evidence_missing");

    const evidenceRefs = unique([
      ...(snapshot ? [`snapshot:${input.run.id}:${snapshot.deployment_digest}`] : []),
      ...normalized.trials.map((item) => item.id),
      ...normalized.attempts.map((item) => item.id),
      ...normalized.score_artifacts.map((item) => item.id),
      ...normalized.scan_findings.map((item) => item.id),
      ...normalized.assurance_reports.map((item) => item.id),
      ...normalized.scan_findings.flatMap((item) => item.evidence_refs),
    ]);
    const candidateAnomalies: AskOmaEvalRunEvidence["candidate_anomalies"] = [];
    for (const artifact of normalized.score_artifacts) {
      if (artifact.result.passed === false) {
        candidateAnomalies.push({ kind: "failed_score", evidence_refs: [artifact.id, artifact.trial_id], detail: `${artifact.scorer_id}@${artifact.scorer_version} did not pass` });
      }
    }
    for (const finding of normalized.scan_findings) {
      if (finding.severity === "high" || finding.severity === "critical") {
        candidateAnomalies.push({ kind: "high_severity_scan_finding", evidence_refs: [finding.id, ...finding.evidence_refs], detail: `${finding.category}: ${finding.explanation}` });
      }
    }

    return {
      schema_version: "oma.ask-oma-eval-evidence.v1",
      run: {
        id: input.run.id,
        status: input.run.status,
        suite: input.run.suite,
        started_at: input.run.started_at,
        completed_at: input.run.completed_at,
        duration_ms: durationMs(input.run.started_at, input.run.completed_at),
        score: input.run.score,
        error: input.run.error,
      },
      target_snapshot: snapshot,
      normalized,
      evidence_refs: evidenceRefs,
      candidate_anomalies: candidateAnomalies,
      limitations,
    };
  }

  async buildComparison(input: { tenantId: string; runs: EvalRunRow[] }): Promise<AskOmaEvalComparisonEvidence> {
    const runs = await Promise.all(input.runs.map((run) => this.buildRun({ tenantId: input.tenantId, run })));
    return {
      schema_version: "oma.ask-oma-eval-comparison.v1" as const,
      runs,
      configuration_matrix: runs.map((item) => ({
        run_id: item.run.id,
        task_ids: unique(item.normalized.trials.map((trial) => trial.task_id)).sort(),
        deployment_digest: item.target_snapshot?.deployment_digest ?? null,
        agent: item.target_snapshot?.agent ?? null,
        model: item.target_snapshot?.model ?? null,
        skills: item.target_snapshot?.skills ?? null,
        tools: item.target_snapshot?.tools ?? null,
        mcp_servers: item.target_snapshot?.mcp_servers ?? null,
        harness: item.target_snapshot?.harness ?? null,
        environment: item.target_snapshot?.environment ?? null,
        score: item.run.score,
        duration_ms: item.run.duration_ms,
      })),
      evidence_refs: unique(runs.flatMap((item) => item.evidence_refs)),
      limitations: unique(runs.flatMap((item) => item.limitations.map((value) => `${item.run.id}:${value}`))),
    };
  }
}

/** Produces bounded, always-valid JSON while retaining refs, limitations and omission counts. */
export function serializeAskOmaPromptEvidence(
  evidence: AskOmaEvalRunEvidence | AskOmaEvalComparisonEvidence,
  maxChars: number,
): string {
  for (const level of [
    { records: 24, refs: 512, anomalies: 32, stringLength: 1_000 },
    { records: 12, refs: 256, anomalies: 16, stringLength: 600 },
    { records: 6, refs: 128, anomalies: 8, stringLength: 300 },
    { records: 2, refs: 64, anomalies: 4, stringLength: 160 },
  ]) {
    const json = JSON.stringify(compactEvidence(evidence, level));
    if (json.length <= maxChars) return json;
  }
  const minimal = "runs" in evidence
    ? {
        schema_version: evidence.schema_version,
        configuration_matrix: evidence.configuration_matrix,
        evidence_refs: evidence.evidence_refs.slice(0, 32),
        limitations: [...evidence.limitations, `prompt_evidence_refs_omitted:${Math.max(0, evidence.evidence_refs.length - 32)}`],
      }
    : {
        schema_version: evidence.schema_version,
        run: evidence.run,
        target_snapshot: evidence.target_snapshot,
        evidence_refs: evidence.evidence_refs.slice(0, 32),
        limitations: [...evidence.limitations, `prompt_evidence_refs_omitted:${Math.max(0, evidence.evidence_refs.length - 32)}`],
      };
  const minimalJson = JSON.stringify(minimal);
  if (minimalJson.length <= maxChars) return minimalJson;
  return JSON.stringify({
    schema_version: evidence.schema_version,
    evidence_refs: evidence.evidence_refs.slice(0, 8),
    limitations: [...evidence.limitations, "prompt_evidence_reduced_to_fit_context"],
  });
}

function compactEvidence(
  evidence: AskOmaEvalRunEvidence | AskOmaEvalComparisonEvidence,
  limits: { records: number; refs: number; anomalies: number; stringLength: number },
): unknown {
  if ("runs" in evidence) {
    return {
      ...evidence,
      runs: evidence.runs.map((run) => compactRun(run, limits)),
      evidence_refs: limited(evidence.evidence_refs, limits.refs),
      limitations: withOmission(evidence.limitations, "prompt_evidence_refs", evidence.evidence_refs.length, limits.refs),
    };
  }
  return compactRun(evidence, limits);
}

function compactRun(
  evidence: AskOmaEvalRunEvidence,
  limits: { records: number; refs: number; anomalies: number; stringLength: number },
): unknown {
  const normalized = Object.fromEntries(Object.entries(evidence.normalized).map(([name, records]) => [name, {
    items: limited(records, limits.records).map((record) => boundValue(record, limits.stringLength, 0)),
    omitted_count: Math.max(0, records.length - limits.records),
  }]));
  return {
    ...evidence,
    normalized,
    candidate_anomalies: limited(evidence.candidate_anomalies, limits.anomalies),
    evidence_refs: limited(evidence.evidence_refs, limits.refs),
    limitations: [
      ...evidence.limitations,
      ...Object.entries(evidence.normalized)
        .filter(([, records]) => records.length > limits.records)
        .map(([name, records]) => `prompt_${name}_omitted:${records.length - limits.records}`),
      ...(evidence.evidence_refs.length > limits.refs ? [`prompt_evidence_refs_omitted:${evidence.evidence_refs.length - limits.refs}`] : []),
      ...(evidence.candidate_anomalies.length > limits.anomalies ? [`prompt_candidate_anomalies_omitted:${evidence.candidate_anomalies.length - limits.anomalies}`] : []),
    ],
  };
}

function boundValue(value: unknown, maxStringLength: number, depth: number): unknown {
  if (typeof value === "string") return value.length > maxStringLength ? `${value.slice(0, maxStringLength)}…[truncated]` : value;
  if (value === null || typeof value !== "object") return value;
  if (depth >= 6) return "[nested value omitted]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => boundValue(item, maxStringLength, depth + 1));
  return Object.fromEntries(Object.entries(value).slice(0, 50).map(([key, item]) => [key, boundValue(item, maxStringLength, depth + 1)]));
}

function limited<T>(values: T[], limit: number): T[] {
  return values.slice(0, limit);
}

function withOmission(values: string[], label: string, count: number, limit: number): string[] {
  return count > limit ? [...values, `${label}_omitted:${count - limit}`] : values;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function durationMs(startedAt: string, completedAt: string | null): number | null {
  if (!completedAt) return null;
  const duration = Date.parse(completedAt) - Date.parse(startedAt);
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
}

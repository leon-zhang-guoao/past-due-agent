import type { SqlClient } from "@open-managed-agents/sql-client";
import {
  normalizeEvidence,
  type EvalEvidenceSink,
  type EvalScanFinding,
  type EvalScanFindingInput,
} from "@open-managed-agents/evals-runner";
import type { EvalRunRecord } from "@open-managed-agents/evals-runner";

/**
 * Node's normalized evidence store. `results` remains the compatibility
 * projection, while these rows preserve independently addressable evidence.
 * Projection is idempotent: mutable trial/attempt state is upserted; scored
 * and scanned artifacts are append-only.
 */
export class SqlEvalEvidenceStore implements EvalEvidenceSink {
  constructor(private readonly sql: SqlClient) {}

  async project(run: EvalRunRecord): Promise<void> {
    const evidence = normalizeEvidence(run);
    const now = Date.now();
    const statements = [
      ...evidence.trials.map((trial) => this.sql.prepare(
        `INSERT INTO eval_trials (id, tenant_id, run_id, task_id, trial_index, status, result_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, result_json = excluded.result_json, updated_at = excluded.updated_at`,
      ).bind(trial.id, run.tenant_id, trial.run_id, trial.task_id, trial.trial_index, trial.status, JSON.stringify(trial.result), now)),
      ...evidence.attempts.map((attempt) => this.sql.prepare(
        `INSERT INTO eval_attempts (id, tenant_id, trial_id, attempt_index, session_id, trajectory_id, status, result_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id, trajectory_id = excluded.trajectory_id, status = excluded.status, result_json = excluded.result_json, updated_at = excluded.updated_at`,
      ).bind(attempt.id, run.tenant_id, attempt.trial_id, attempt.attempt_index, attempt.session_id ?? null, attempt.trajectory_id ?? null, attempt.status, JSON.stringify(attempt.result), now)),
      ...evidence.score_artifacts.map((artifact) => this.sql.prepare(
        `INSERT INTO eval_score_artifacts (id, tenant_id, trial_id, trajectory_id, scorer_id, scorer_version, scorer_config_digest, result_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      ).bind(artifact.id, run.tenant_id, artifact.trial_id, artifact.trajectory_id ?? null, artifact.scorer.id, artifact.scorer.version, artifact.scorer.config_digest ?? null, JSON.stringify(artifact.result), now)),
    ];
    if (evidence.assurance_report) {
      const report = evidence.assurance_report;
      const id = `${run.id}:assurance:${await contentDigest(JSON.stringify(report))}`;
      statements.push(this.sql.prepare(
        `INSERT INTO eval_assurance_report_artifacts (id, tenant_id, run_id, policy_id, policy_version, report_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      ).bind(id, run.tenant_id, run.id, report.policy.id, report.policy.version, JSON.stringify(report), now));
    }
    if (statements.length) await this.sql.batch(statements);
  }

  async appendScanFinding(input: EvalScanFindingInput): Promise<EvalScanFinding> {
    const createdAt = new Date().toISOString();
    // A scanner may produce several findings in one millisecond. UUID makes
    // every immutable finding independently addressable without relying on a
    // clock-based uniqueness assumption.
    const id = `${input.run_id}:scan:${crypto.randomUUID()}`;
    await this.sql.prepare(
      `INSERT INTO eval_scan_findings (id, tenant_id, run_id, trial_id, trajectory_id, scanner_json, category, severity, explanation, evidence_refs_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, input.tenant_id, input.run_id, input.trial_id ?? null, input.trajectory_id ?? null, JSON.stringify(input.scanner), input.category, input.severity, input.explanation, JSON.stringify(input.evidence_refs), Date.parse(createdAt)).run();
    return { ...input, id, created_at: createdAt };
  }

  async listScanFindings(input: { tenant_id: string; run_id: string }): Promise<EvalScanFinding[]> {
    const rows = await this.sql.prepare(
      `SELECT id, trial_id, trajectory_id, scanner_json, category, severity, explanation, evidence_refs_json, created_at
         FROM eval_scan_findings WHERE tenant_id = ? AND run_id = ? ORDER BY created_at ASC, id ASC`,
    ).bind(input.tenant_id, input.run_id).all<DbFinding>();
    return (rows.results ?? []).map((row) => ({
      id: row.id,
      tenant_id: input.tenant_id,
      run_id: input.run_id,
      ...(row.trial_id ? { trial_id: row.trial_id } : {}),
      ...(row.trajectory_id ? { trajectory_id: row.trajectory_id } : {}),
      scanner: JSON.parse(row.scanner_json),
      category: row.category as EvalScanFindingInput["category"],
      severity: row.severity as EvalScanFindingInput["severity"],
      explanation: row.explanation,
      evidence_refs: JSON.parse(row.evidence_refs_json),
      created_at: new Date(Number(row.created_at)).toISOString(),
    }));
  }

  async deleteRun(input: { tenant_id: string; run_id: string }): Promise<void> {
    // The store deliberately has no cross-store FK: trajectories remain in KV
    // through the legacy migration. Delete every normalized child first.
    const trialIds = await this.sql.prepare(
      `SELECT id FROM eval_trials WHERE tenant_id = ? AND run_id = ?`,
    ).bind(input.tenant_id, input.run_id).all<{ id: string }>();
    const statements = [
      this.sql.prepare(`DELETE FROM eval_assurance_report_artifacts WHERE tenant_id = ? AND run_id = ?`).bind(input.tenant_id, input.run_id),
      this.sql.prepare(`DELETE FROM eval_assurance_reports WHERE tenant_id = ? AND run_id = ?`).bind(input.tenant_id, input.run_id),
      this.sql.prepare(`DELETE FROM eval_scan_findings WHERE tenant_id = ? AND run_id = ?`).bind(input.tenant_id, input.run_id),
      this.sql.prepare(`DELETE FROM eval_run_leases WHERE tenant_id = ? AND run_id = ?`).bind(input.tenant_id, input.run_id),
    ];
    for (const trial of trialIds.results ?? []) {
      statements.push(this.sql.prepare(`DELETE FROM eval_score_artifacts WHERE tenant_id = ? AND trial_id = ?`).bind(input.tenant_id, trial.id));
      statements.push(this.sql.prepare(`DELETE FROM eval_attempts WHERE tenant_id = ? AND trial_id = ?`).bind(input.tenant_id, trial.id));
    }
    statements.push(this.sql.prepare(`DELETE FROM eval_trials WHERE tenant_id = ? AND run_id = ?`).bind(input.tenant_id, input.run_id));
    await this.sql.batch(statements);
  }

  async tryAcquireRunLease(input: { tenant_id: string; run_id: string; owner: string; ttl_ms: number }): Promise<boolean> {
    const now = Date.now();
    const result = await this.sql.prepare(
      `INSERT INTO eval_run_leases (tenant_id, run_id, lease_owner, lease_expires_at, state_version)
       VALUES (?, ?, ?, ?, 1)
       ON CONFLICT(tenant_id, run_id) DO UPDATE SET
         lease_owner = excluded.lease_owner,
         lease_expires_at = excluded.lease_expires_at,
         state_version = eval_run_leases.state_version + 1
       WHERE eval_run_leases.lease_expires_at <= ? OR eval_run_leases.lease_owner = ?`,
    ).bind(input.tenant_id, input.run_id, input.owner, now + input.ttl_ms, now, input.owner).run();
    return (result.meta?.changes ?? 0) > 0;
  }

  async releaseRunLease(input: { tenant_id: string; run_id: string; owner: string }): Promise<void> {
    await this.sql.prepare(
      `DELETE FROM eval_run_leases WHERE tenant_id = ? AND run_id = ? AND lease_owner = ?`,
    ).bind(input.tenant_id, input.run_id, input.owner).run();
  }

  async hasRunLease(input: { tenant_id: string; run_id: string; owner: string }): Promise<boolean> {
    const row = await this.sql.prepare(
      `SELECT 1 AS owned FROM eval_run_leases
        WHERE tenant_id = ? AND run_id = ? AND lease_owner = ? AND lease_expires_at > ?`,
    ).bind(input.tenant_id, input.run_id, input.owner, Date.now()).first<{ owned: number }>();
    return row !== null;
  }
}

interface DbFinding {
  id: string;
  trial_id: string | null;
  trajectory_id: string | null;
  scanner_json: string;
  category: string;
  severity: string;
  explanation: string;
  evidence_refs_json: string;
  created_at: number;
}

export async function ensureEvalEvidenceSchema(
  sql: SqlClient,
  dialect: "sqlite" | "postgres",
): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS eval_trials (
      id TEXT PRIMARY KEY NOT NULL, tenant_id TEXT NOT NULL, run_id TEXT NOT NULL,
      task_id TEXT NOT NULL, trial_index INTEGER NOT NULL, status TEXT NOT NULL,
      result_json TEXT NOT NULL, updated_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eval_trials_run ON eval_trials (tenant_id, run_id, task_id, trial_index);
    CREATE TABLE IF NOT EXISTS eval_attempts (
      id TEXT PRIMARY KEY NOT NULL, tenant_id TEXT NOT NULL, trial_id TEXT NOT NULL,
      attempt_index INTEGER NOT NULL DEFAULT 1, session_id TEXT, trajectory_id TEXT,
      status TEXT NOT NULL, result_json TEXT NOT NULL, updated_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eval_attempts_trial ON eval_attempts (tenant_id, trial_id, attempt_index);
    CREATE TABLE IF NOT EXISTS eval_score_artifacts (
      id TEXT PRIMARY KEY NOT NULL, tenant_id TEXT NOT NULL, trial_id TEXT NOT NULL,
      trajectory_id TEXT, scorer_id TEXT NOT NULL, scorer_version TEXT NOT NULL,
      scorer_config_digest TEXT, result_json TEXT NOT NULL, created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eval_score_artifacts_trial ON eval_score_artifacts (tenant_id, trial_id, created_at);
    CREATE TABLE IF NOT EXISTS eval_scan_findings (
      id TEXT PRIMARY KEY NOT NULL, tenant_id TEXT NOT NULL, run_id TEXT NOT NULL,
      trial_id TEXT, trajectory_id TEXT, scanner_json TEXT NOT NULL, category TEXT NOT NULL,
      severity TEXT NOT NULL, explanation TEXT NOT NULL, evidence_refs_json TEXT NOT NULL, created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eval_scan_findings_run ON eval_scan_findings (tenant_id, run_id, created_at);
    CREATE TABLE IF NOT EXISTS eval_assurance_reports (
      id TEXT PRIMARY KEY NOT NULL, tenant_id TEXT NOT NULL, run_id TEXT NOT NULL UNIQUE,
      policy_id TEXT NOT NULL, policy_version TEXT NOT NULL, report_json TEXT NOT NULL, created_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS eval_assurance_report_artifacts (
      id TEXT PRIMARY KEY NOT NULL, tenant_id TEXT NOT NULL, run_id TEXT NOT NULL,
      policy_id TEXT NOT NULL, policy_version TEXT NOT NULL, report_json TEXT NOT NULL, created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eval_assurance_reports_run ON eval_assurance_report_artifacts (tenant_id, run_id, created_at);
    CREATE TABLE IF NOT EXISTS eval_run_leases (
      tenant_id TEXT NOT NULL, run_id TEXT NOT NULL, lease_owner TEXT NOT NULL,
      lease_expires_at BIGINT NOT NULL, state_version BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (tenant_id, run_id)
    );
  `);
  await ensureEvidenceColumns(sql, dialect);
  await sql.exec(`CREATE INDEX IF NOT EXISTS idx_eval_attempts_trial_order ON eval_attempts (tenant_id, trial_id, attempt_index)`);
}

async function ensureEvidenceColumns(sql: SqlClient, dialect: "sqlite" | "postgres"): Promise<void> {
  if (dialect === "postgres") {
    await sql.exec(`ALTER TABLE eval_attempts ADD COLUMN IF NOT EXISTS attempt_index INTEGER NOT NULL DEFAULT 1`);
    await sql.exec(`ALTER TABLE eval_score_artifacts ADD COLUMN IF NOT EXISTS scorer_config_digest TEXT`);
    return;
  }
  // Existing installations may have the first M2 slice already. SQLite lacks
  // ADD COLUMN IF NOT EXISTS; inspect first so startup is repeatable.
  const attempts = await sql.prepare(`PRAGMA table_info(eval_attempts)`).all<{ name: string }>();
  if (!(attempts.results ?? []).some((column) => column.name === "attempt_index")) {
    await sql.exec(`ALTER TABLE eval_attempts ADD COLUMN attempt_index INTEGER NOT NULL DEFAULT 1`);
  }
  const artifacts = await sql.prepare(`PRAGMA table_info(eval_score_artifacts)`).all<{ name: string }>();
  if (!(artifacts.results ?? []).some((column) => column.name === "scorer_config_digest")) {
    await sql.exec(`ALTER TABLE eval_score_artifacts ADD COLUMN scorer_config_digest TEXT`);
  }
}

async function contentDigest(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

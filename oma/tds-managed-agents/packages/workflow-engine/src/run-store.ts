import type { SqlClient } from "@open-managed-agents/sql-client";
import type { WorkflowRunRecord, WorkflowRunSessionRecord, WorkflowRunSnapshot, WorkflowRunStatus } from "./types.js";

export async function ensureWorkflowEngineSchema(sql: SqlClient): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY NOT NULL,
      tenant_id TEXT NOT NULL,
      application_id TEXT,
      workflow_type TEXT NOT NULL,
      temporal_namespace TEXT NOT NULL,
      temporal_workflow_id TEXT NOT NULL,
      temporal_run_id TEXT,
      status TEXT NOT NULL,
      current_step TEXT,
      projection_revision BIGINT NOT NULL DEFAULT 0,
      requested_by_type TEXT NOT NULL,
      requested_by_id TEXT NOT NULL,
      input_json TEXT NOT NULL,
      result_json TEXT,
      failure_summary TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      completed_at BIGINT,
      UNIQUE (tenant_id, temporal_namespace, temporal_workflow_id)
    );
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_tenant_created
      ON workflow_runs (tenant_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_tenant_status
      ON workflow_runs (tenant_id, status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS workflow_run_sessions (
      workflow_run_id TEXT NOT NULL,
      step_key TEXT NOT NULL,
      attempt BIGINT NOT NULL,
      session_id TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      completed_at BIGINT,
      PRIMARY KEY (workflow_run_id, step_key, attempt),
      UNIQUE (workflow_run_id, session_id)
    );
    CREATE INDEX IF NOT EXISTS idx_workflow_run_sessions_session
      ON workflow_run_sessions (session_id);
    CREATE TABLE IF NOT EXISTS idempotency_records (
      tenant_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      state TEXT NOT NULL,
      resource_type TEXT,
      resource_id TEXT,
      response_status BIGINT,
      response_body TEXT,
      created_at BIGINT NOT NULL,
      expires_at BIGINT NOT NULL,
      PRIMARY KEY (tenant_id, operation, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS idx_idempotency_records_expiry
      ON idempotency_records (expires_at);
  `);
}

/** Durable request deduplication used by workflow routes and adapters. */
export class SqlIdempotencyStore {
  constructor(private readonly sql: SqlClient) {}

  async get(input: { tenantId: string; operation: string; key: string }) {
    const row = await this.sql.prepare(`SELECT * FROM idempotency_records WHERE tenant_id = ? AND operation = ? AND idempotency_key = ?`).bind(input.tenantId, input.operation, input.key).first<{
      request_fingerprint: string; state: string; resource_type: string | null; resource_id: string | null; response_status: number | null; response_body: string | null;
    }>();
    return row ? { ...row, response: row.response_body ? JSON.parse(row.response_body) : null } : null;
  }

  async begin(input: { tenantId: string; operation: string; key: string; fingerprint: string; ttlMs?: number }): Promise<"created" | "exists"> {
    const now = Date.now();
    const result = await this.sql.prepare(`INSERT INTO idempotency_records
      (tenant_id, operation, idempotency_key, request_fingerprint, state, created_at, expires_at)
      VALUES (?, ?, ?, ?, 'in_progress', ?, ?)
      ON CONFLICT(tenant_id, operation, idempotency_key) DO NOTHING`).bind(
      input.tenantId, input.operation, input.key, input.fingerprint, now, now + (input.ttlMs ?? 30 * 24 * 60 * 60 * 1000),
    ).run();
    return result.meta.changes === 1 ? "created" : "exists";
  }

  async complete(input: { tenantId: string; operation: string; key: string; resourceType: string; resourceId: string; responseStatus: number; response: unknown }): Promise<void> {
    await this.sql.prepare(`UPDATE idempotency_records SET state = 'completed', resource_type = ?, resource_id = ?, response_status = ?, response_body = ?
      WHERE tenant_id = ? AND operation = ? AND idempotency_key = ?`).bind(
      input.resourceType, input.resourceId, input.responseStatus, JSON.stringify(input.response), input.tenantId, input.operation, input.key,
    ).run();
  }

  /** Allows a retry after the operation itself failed before producing a result. */
  async abandon(input: { tenantId: string; operation: string; key: string }): Promise<void> {
    await this.sql.prepare(`DELETE FROM idempotency_records WHERE tenant_id = ? AND operation = ? AND idempotency_key = ? AND state = 'in_progress'`)
      .bind(input.tenantId, input.operation, input.key)
      .run();
  }
}

export function requestFingerprint(value: unknown): string {
  return stableJson(value);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")} ]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export class SqlWorkflowRunStore {
  constructor(private readonly sql: SqlClient) {}

  async create(input: Omit<WorkflowRunRecord, "created_at" | "updated_at" | "completed_at" | "result" | "failure_summary">): Promise<WorkflowRunRecord> {
    const now = Date.now();
    await this.sql.prepare(`INSERT INTO workflow_runs (
      id, tenant_id, application_id, workflow_type, temporal_namespace, temporal_workflow_id,
      temporal_run_id, status, current_step, projection_revision, requested_by_type,
      requested_by_id, input_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      input.id, input.tenant_id, input.application_id, input.workflow_type, input.temporal_namespace,
      input.temporal_workflow_id, input.temporal_run_id, input.status, input.current_step,
      input.projection_revision, input.requested_by_type, input.requested_by_id, JSON.stringify(input.input), now, now,
    ).run();
    return (await this.get({ tenantId: input.tenant_id, workflowRunId: input.id }))!;
  }

  async get(input: { tenantId: string; workflowRunId: string }): Promise<WorkflowRunRecord | null> {
    const row = await this.sql.prepare(`SELECT * FROM workflow_runs WHERE tenant_id = ? AND id = ?`).bind(input.tenantId, input.workflowRunId).first<DbRun>();
    return row ? toRun(row) : null;
  }

  async list(input: { tenantId: string; limit?: number }): Promise<WorkflowRunRecord[]> {
    const rows = await this.sql.prepare(`SELECT * FROM workflow_runs WHERE tenant_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`).bind(input.tenantId, Math.max(1, Math.min(input.limit ?? 50, 100))).all<DbRun>();
    return (rows.results ?? []).map(toRun);
  }

  async getByTemporalWorkflowId(input: { tenantId: string; namespace: string; workflowId: string }): Promise<WorkflowRunRecord | null> {
    const row = await this.sql.prepare(`SELECT * FROM workflow_runs WHERE tenant_id = ? AND temporal_namespace = ? AND temporal_workflow_id = ?`).bind(input.tenantId, input.namespace, input.workflowId).first<DbRun>();
    return row ? toRun(row) : null;
  }

  async snapshot(input: { tenantId: string; workflowRunId: string }): Promise<WorkflowRunSnapshot | null> {
    const run = await this.get(input);
    if (!run) return null;
    const rows = await this.sql.prepare(`SELECT * FROM workflow_run_sessions WHERE workflow_run_id = ? ORDER BY created_at ASC`).bind(run.id).all<DbSession>();
    return { ...run, sessions: (rows.results ?? []).map(toSession) };
  }

  async publish(input: { tenantId: string; workflowRunId: string; revision: number; status: WorkflowRunStatus; currentStep?: string | null; result?: unknown; failureSummary?: string | null; temporalRunId?: string | null }): Promise<boolean> {
    const now = Date.now();
    const completedAt = ["completed", "failed", "cancelled"].includes(input.status) ? now : null;
    const result = input.result === undefined ? null : JSON.stringify(input.result);
    const r = await this.sql.prepare(`UPDATE workflow_runs SET
      status = ?, current_step = ?, projection_revision = ?, temporal_run_id = COALESCE(?, temporal_run_id),
      result_json = COALESCE(?, result_json), failure_summary = COALESCE(?, failure_summary),
      updated_at = ?, completed_at = COALESCE(?, completed_at)
      WHERE tenant_id = ? AND id = ? AND projection_revision < ?`).bind(
      input.status, input.currentStep ?? null, input.revision, input.temporalRunId ?? null,
      result, input.failureSummary ?? null, now, completedAt, input.tenantId, input.workflowRunId, input.revision,
    ).run();
    return r.meta.changes === 1;
  }

  async linkSession(input: { workflowRunId: string; stepKey: string; attempt: number; sessionId: string }): Promise<void> {
    const now = Date.now();
    // A workflow may have been deleted while Temporal was winding down. Do
    // not recreate an orphaned relationship after that deletion.
    await this.sql.prepare(`INSERT INTO workflow_run_sessions (workflow_run_id, step_key, attempt, session_id, created_at)
      SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM workflow_runs WHERE id = ?)
      ON CONFLICT(workflow_run_id, step_key, attempt) DO NOTHING`).bind(
      input.workflowRunId, input.stepKey, input.attempt, input.sessionId, now, input.workflowRunId,
    ).run();
  }

  /** Remove the run and its relationship rows after all external resources
   * have been successfully cleaned up. */
  async delete(input: { tenantId: string; workflowRunId: string }): Promise<boolean> {
    await this.sql.prepare(`DELETE FROM workflow_run_sessions WHERE workflow_run_id = ?`).bind(input.workflowRunId).run();
    const result = await this.sql.prepare(`DELETE FROM workflow_runs WHERE tenant_id = ? AND id = ?`).bind(input.tenantId, input.workflowRunId).run();
    return result.meta.changes === 1;
  }
}

interface DbRun { id: string; tenant_id: string; application_id: string | null; workflow_type: WorkflowRunRecord["workflow_type"]; temporal_namespace: string; temporal_workflow_id: string; temporal_run_id: string | null; status: WorkflowRunStatus; current_step: string | null; projection_revision: number; requested_by_type: WorkflowRunRecord["requested_by_type"]; requested_by_id: string; input_json: string; result_json: string | null; failure_summary: string | null; created_at: number; updated_at: number; completed_at: number | null; }
interface DbSession { workflow_run_id: string; step_key: string; attempt: number; session_id: string; created_at: number; completed_at: number | null; }
function iso(value: number | null): string | null { return value === null ? null : new Date(Number(value)).toISOString(); }
function toRun(row: DbRun): WorkflowRunRecord { return { ...row, input: JSON.parse(row.input_json), result: row.result_json ? JSON.parse(row.result_json) : null, created_at: iso(row.created_at)!, updated_at: iso(row.updated_at)!, completed_at: iso(row.completed_at), }; }
function toSession(row: DbSession): WorkflowRunSessionRecord { return { ...row, created_at: iso(row.created_at)!, completed_at: iso(row.completed_at) }; }

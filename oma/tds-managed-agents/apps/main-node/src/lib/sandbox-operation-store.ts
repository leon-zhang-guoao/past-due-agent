import type { SqlClient } from "@open-managed-agents/sql-client";

export interface SandboxOperationResult {
  workId: string;
  tenantId: string;
  environmentId: string;
  sessionId: string;
  ok: boolean;
  resultText: string | null;
  errorText: string | null;
  reportedAt: string;
}

interface DbSandboxOperationResult {
  work_id: string;
  tenant_id: string;
  environment_id: string;
  session_id: string;
  ok: number;
  result_text: string | null;
  error_text: string | null;
  reported_at: number;
}

export async function ensureSandboxOperationResultSchema(
  sql: SqlClient,
): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS sandbox_operation_results (
      work_id TEXT PRIMARY KEY NOT NULL,
      tenant_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      ok INTEGER NOT NULL,
      result_text TEXT,
      error_text TEXT,
      reported_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sandbox_operation_results_session
      ON sandbox_operation_results (tenant_id, environment_id, session_id, reported_at);
  `);
}

export class SqlSandboxOperationResultStore {
  constructor(private readonly sql: SqlClient) {}

  async report(input: {
    workId: string;
    tenantId: string;
    environmentId: string;
    sessionId: string;
    ok: boolean;
    resultText?: string | null;
    errorText?: string | null;
  }): Promise<void> {
    await this.sql
      .prepare(
        `INSERT INTO sandbox_operation_results (
           work_id, tenant_id, environment_id, session_id, ok,
           result_text, error_text, reported_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(work_id) DO UPDATE SET
           ok = excluded.ok,
           result_text = excluded.result_text,
           error_text = excluded.error_text,
           reported_at = excluded.reported_at`,
      )
      .bind(
        input.workId,
        input.tenantId,
        input.environmentId,
        input.sessionId,
        input.ok ? 1 : 0,
        input.resultText ?? null,
        input.errorText ?? null,
        Date.now(),
      )
      .run();
  }

  async get(input: {
    workId: string;
    tenantId: string;
    environmentId: string;
  }): Promise<SandboxOperationResult | null> {
    const row = await this.sql
      .prepare(
        `SELECT work_id, tenant_id, environment_id, session_id, ok,
                result_text, error_text, reported_at
           FROM sandbox_operation_results
          WHERE work_id = ? AND tenant_id = ? AND environment_id = ?`,
      )
      .bind(input.workId, input.tenantId, input.environmentId)
      .first<DbSandboxOperationResult>();
    return row ? fromDb(row) : null;
  }
}

function fromDb(row: DbSandboxOperationResult): SandboxOperationResult {
  return {
    workId: row.work_id,
    tenantId: row.tenant_id,
    environmentId: row.environment_id,
    sessionId: row.session_id,
    ok: Number(row.ok) === 1,
    resultText: row.result_text,
    errorText: row.error_text,
    reportedAt: new Date(Number(row.reported_at)).toISOString(),
  };
}

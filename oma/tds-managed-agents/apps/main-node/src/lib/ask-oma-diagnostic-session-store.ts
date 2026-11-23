import type { SqlClient } from "@open-managed-agents/sql-client";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface AskOmaDiagnosticSessionMapping {
  tenant_id: string;
  eval_run_id: string;
  session_id: string;
  created_at: number;
  last_used_at: number;
  archived_at: number | null;
}

export class AskOmaDiagnosticSessionStore {
  constructor(private readonly sql: SqlClient) {}

  async ensureSchema(): Promise<void> {
    await this.sql.prepare(`CREATE TABLE IF NOT EXISTS ask_oma_diagnostic_sessions (
      tenant_id TEXT NOT NULL,
      eval_run_id TEXT NOT NULL,
      session_id TEXT NOT NULL UNIQUE,
      created_at BIGINT NOT NULL,
      last_used_at BIGINT NOT NULL,
      archived_at BIGINT,
      PRIMARY KEY (tenant_id, eval_run_id)
    )`).run();
    await this.sql.prepare("CREATE INDEX IF NOT EXISTS idx_ask_oma_diagnostic_sessions_expiry ON ask_oma_diagnostic_sessions (archived_at, last_used_at)").run();
  }

  async get(input: { tenantId: string; runId: string }): Promise<AskOmaDiagnosticSessionMapping | null> {
    return await this.sql.prepare(`SELECT tenant_id, eval_run_id, session_id, created_at, last_used_at, archived_at
      FROM ask_oma_diagnostic_sessions WHERE tenant_id = ? AND eval_run_id = ?`)
      .bind(input.tenantId, input.runId).first<AskOmaDiagnosticSessionMapping>();
  }

  async create(input: { tenantId: string; runId: string; sessionId: string; now?: number }): Promise<AskOmaDiagnosticSessionMapping> {
    const now = input.now ?? Date.now();
    // A terminated diagnostic Session is archived but its mapping is retained
    // for audit. Only that archived row may be atomically replaced when the
    // next Ask OMA question needs a fresh Session; a live mapping still wins.
    await this.sql.prepare(`INSERT INTO ask_oma_diagnostic_sessions
      (tenant_id, eval_run_id, session_id, created_at, last_used_at, archived_at) VALUES (?, ?, ?, ?, ?, NULL)
      ON CONFLICT(tenant_id, eval_run_id) DO UPDATE SET
        session_id = excluded.session_id,
        created_at = excluded.created_at,
        last_used_at = excluded.last_used_at,
        archived_at = NULL
      WHERE ask_oma_diagnostic_sessions.archived_at IS NOT NULL`)
      .bind(input.tenantId, input.runId, input.sessionId, now, now).run();
    return { tenant_id: input.tenantId, eval_run_id: input.runId, session_id: input.sessionId, created_at: now, last_used_at: now, archived_at: null };
  }

  async touch(input: { tenantId: string; runId: string; now?: number }): Promise<void> {
    await this.sql.prepare("UPDATE ask_oma_diagnostic_sessions SET last_used_at = ? WHERE tenant_id = ? AND eval_run_id = ? AND archived_at IS NULL")
      .bind(input.now ?? Date.now(), input.tenantId, input.runId).run();
  }

  async archive(input: { tenantId: string; runId: string; now?: number }): Promise<AskOmaDiagnosticSessionMapping | null> {
    const mapping = await this.get(input);
    if (!mapping || mapping.archived_at !== null) return mapping;
    await this.sql.prepare("UPDATE ask_oma_diagnostic_sessions SET archived_at = ? WHERE tenant_id = ? AND eval_run_id = ? AND archived_at IS NULL")
      .bind(input.now ?? Date.now(), input.tenantId, input.runId).run();
    return { ...mapping, archived_at: input.now ?? Date.now() };
  }

  async listExpired(now = Date.now()): Promise<AskOmaDiagnosticSessionMapping[]> {
    const rows = await this.sql.prepare(`SELECT tenant_id, eval_run_id, session_id, created_at, last_used_at, archived_at
      FROM ask_oma_diagnostic_sessions WHERE archived_at IS NULL AND last_used_at <= ?`)
      .bind(now - RETENTION_MS).all<AskOmaDiagnosticSessionMapping>();
    return rows.results ?? [];
  }
}

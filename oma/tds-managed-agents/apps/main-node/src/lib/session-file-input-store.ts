import type { SqlClient } from "@open-managed-agents/sql-client";

export type SessionFileInput = { file_id: string; size_bytes: number };

/** Durable marker for Files uploaded as Session inputs. Sandbox outputs also
 * have a Session scope, so scope_id alone cannot identify quota inputs. */
export class SessionFileInputStore {
  constructor(private readonly sql: SqlClient) {}

  async ensureSchema(): Promise<void> {
    await this.sql.exec(`CREATE TABLE IF NOT EXISTS session_file_inputs (
      tenant_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (tenant_id, session_id, file_id)
    )`);
    await this.sql.exec(`CREATE INDEX IF NOT EXISTS idx_session_file_inputs_session
      ON session_file_inputs (tenant_id, session_id)`);
  }

  async record(input: { tenantId: string; sessionId: string; fileId: string; sizeBytes: number }): Promise<void> {
    await this.sql.prepare(`INSERT INTO session_file_inputs (tenant_id, session_id, file_id, size_bytes, created_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT (tenant_id, session_id, file_id)
      DO UPDATE SET size_bytes = excluded.size_bytes`)
      .bind(input.tenantId, input.sessionId, input.fileId, input.sizeBytes, Date.now()).run();
  }

  async list(input: { tenantId: string; sessionId: string }): Promise<SessionFileInput[]> {
    return this.sql.prepare(`SELECT file_id, size_bytes FROM session_file_inputs
      WHERE tenant_id = ? AND session_id = ? ORDER BY created_at ASC`)
      .bind(input.tenantId, input.sessionId).all<{ file_id: string; size_bytes: number | string }>()
      .then((result) => (result.results ?? []).map((row) => ({ file_id: row.file_id, size_bytes: Number(row.size_bytes) })));
  }

  async deleteByFile(input: { tenantId: string; fileId: string }): Promise<void> {
    await this.sql.prepare("DELETE FROM session_file_inputs WHERE tenant_id = ? AND file_id = ?")
      .bind(input.tenantId, input.fileId).run();
  }

  async deleteBySession(input: { tenantId: string; sessionId: string }): Promise<void> {
    await this.sql.prepare("DELETE FROM session_file_inputs WHERE tenant_id = ? AND session_id = ?")
      .bind(input.tenantId, input.sessionId).run();
  }
}

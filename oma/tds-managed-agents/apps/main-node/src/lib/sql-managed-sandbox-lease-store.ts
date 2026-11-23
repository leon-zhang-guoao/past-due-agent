import type {
  ManagedSandboxCheckpoint,
  ManagedSandboxHandle,
  ManagedSandboxLeaseRecord,
  ManagedSandboxLeaseStore,
} from "@open-managed-agents/sandbox";
import type { SqlClient } from "@open-managed-agents/sql-client";

export async function ensureManagedSandboxLeaseSchema(sql: SqlClient): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS managed_sandbox_leases (
      session_id TEXT PRIMARY KEY NOT NULL,
      tenant_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      sandbox_id TEXT NOT NULL,
      generation BIGINT NOT NULL,
      handle_metadata_json TEXT NOT NULL,
      checkpoint_json TEXT,
      owner_token TEXT,
      revision BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_managed_sandbox_environment
      ON managed_sandbox_leases (tenant_id, environment_id, updated_at);
  `);
}

interface DbLeaseRow {
  session_id: string;
  tenant_id: string;
  environment_id: string;
  provider: string;
  sandbox_id: string;
  generation: number;
  handle_metadata_json: string;
  checkpoint_json: string | null;
  owner_token: string | null;
  revision: number;
}

export class SqlManagedSandboxLeaseStore implements ManagedSandboxLeaseStore {
  constructor(private readonly sql: SqlClient) {}

  async get(sessionId: string): Promise<ManagedSandboxLeaseRecord | null> {
    const row = await this.sql
      .prepare(`SELECT * FROM managed_sandbox_leases WHERE session_id = ?`)
      .bind(sessionId)
      .first<DbLeaseRow>();
    return row ? fromDb(row) : null;
  }

  async save(
    record: Omit<ManagedSandboxLeaseRecord, "revision">,
    expectedRevision: number | null,
  ): Promise<ManagedSandboxLeaseRecord | null> {
    if (expectedRevision === null) {
      const result = await this.sql
        .prepare(
          `INSERT INTO managed_sandbox_leases (
             session_id, tenant_id, environment_id, provider, sandbox_id,
             generation, handle_metadata_json, checkpoint_json, owner_token,
             revision, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT(session_id) DO NOTHING`,
        )
        .bind(...bindRecord(record), Date.now())
        .run();
      if (result.meta.changes !== 1) return null;
    } else {
      const result = await this.sql
        .prepare(
          `UPDATE managed_sandbox_leases
              SET tenant_id = ?, environment_id = ?, provider = ?, sandbox_id = ?,
                  generation = ?, handle_metadata_json = ?, checkpoint_json = ?,
                  owner_token = ?, revision = revision + 1, updated_at = ?
            WHERE session_id = ? AND revision = ?`,
        )
        .bind(
          record.tenantId,
          record.environmentId,
          record.handle.provider,
          record.handle.sandbox_id,
          record.handle.generation,
          JSON.stringify(record.handle.metadata ?? {}),
          record.checkpoint ? JSON.stringify(record.checkpoint) : null,
          record.ownerToken,
          Date.now(),
          record.sessionId,
          expectedRevision,
        )
        .run();
      if (result.meta.changes !== 1) return null;
    }
    return this.get(record.sessionId);
  }

  async delete(sessionId: string, expectedRevision: number): Promise<boolean> {
    const result = await this.sql
      .prepare(
        `DELETE FROM managed_sandbox_leases WHERE session_id = ? AND revision = ?`,
      )
      .bind(sessionId, expectedRevision)
      .run();
    return result.meta.changes === 1;
  }
}

function bindRecord(
  record: Omit<ManagedSandboxLeaseRecord, "revision">,
): unknown[] {
  return [
    record.sessionId,
    record.tenantId,
    record.environmentId,
    record.handle.provider,
    record.handle.sandbox_id,
    record.handle.generation,
    JSON.stringify(record.handle.metadata ?? {}),
    record.checkpoint ? JSON.stringify(record.checkpoint) : null,
    record.ownerToken,
  ];
}

function fromDb(row: DbLeaseRow): ManagedSandboxLeaseRecord {
  const handle: ManagedSandboxHandle = {
    provider: row.provider,
    sandbox_id: row.sandbox_id,
    generation: Number(row.generation),
    metadata: JSON.parse(row.handle_metadata_json) as Record<string, string>,
  };
  return {
    sessionId: row.session_id,
    tenantId: row.tenant_id,
    environmentId: row.environment_id,
    handle,
    checkpoint: row.checkpoint_json
      ? (JSON.parse(row.checkpoint_json) as ManagedSandboxCheckpoint)
      : null,
    ownerToken: row.owner_token,
    revision: Number(row.revision),
  };
}

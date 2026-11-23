import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SqlClient } from "@open-managed-agents/sql-client";

export interface EnvironmentWorkerKeyMeta {
  id: string;
  environment_id: string;
  name: string;
  prefix: string;
  created_at: string;
}

export interface MintedEnvironmentWorkerKey extends EnvironmentWorkerKeyMeta {
  key: string;
}

export async function ensureEnvironmentWorkerKeySchema(
  sql: SqlClient,
): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS environment_worker_keys (
      id TEXT PRIMARY KEY NOT NULL,
      tenant_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      created_at BIGINT NOT NULL,
      revoked_at BIGINT
    );
    CREATE INDEX IF NOT EXISTS idx_environment_worker_keys_environment
      ON environment_worker_keys (tenant_id, environment_id, created_at);
  `);
}

export class SqlEnvironmentWorkerKeyStore {
  constructor(private readonly sql: SqlClient) {}

  async mint(input: {
    tenantId: string;
    environmentId: string;
    name: string;
  }): Promise<MintedEnvironmentWorkerKey> {
    const id = `envkey_${randomUUID().replaceAll("-", "")}`;
    const key = `oma_env_${randomBytes(32).toString("base64url")}`;
    const prefix = key.slice(0, 16);
    const createdAt = Date.now();
    await this.sql
      .prepare(
        `INSERT INTO environment_worker_keys
          (id, tenant_id, environment_id, name, prefix, hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        input.tenantId,
        input.environmentId,
        input.name,
        prefix,
        sha256Hex(key),
        createdAt,
      )
      .run();
    return {
      id,
      environment_id: input.environmentId,
      name: input.name,
      prefix,
      key,
      created_at: new Date(createdAt).toISOString(),
    };
  }

  async authenticate(input: {
    environmentId: string;
    apiKey: string;
  }): Promise<{ tenantId: string } | null> {
    const row = await this.sql
      .prepare(
        `SELECT tenant_id FROM environment_worker_keys
          WHERE environment_id = ? AND hash = ? AND revoked_at IS NULL
          LIMIT 1`,
      )
      .bind(input.environmentId, sha256Hex(input.apiKey))
      .first<{ tenant_id: string }>();
    return row ? { tenantId: row.tenant_id } : null;
  }

  async list(input: {
    tenantId: string;
    environmentId: string;
  }): Promise<EnvironmentWorkerKeyMeta[]> {
    const result = await this.sql
      .prepare(
        `SELECT id, environment_id, name, prefix, created_at
           FROM environment_worker_keys
          WHERE tenant_id = ? AND environment_id = ? AND revoked_at IS NULL
          ORDER BY created_at DESC, id DESC`,
      )
      .bind(input.tenantId, input.environmentId)
      .all<{
        id: string;
        environment_id: string;
        name: string;
        prefix: string;
        created_at: number;
      }>();
    return (result.results ?? []).map((row) => ({
      ...row,
      created_at: new Date(Number(row.created_at)).toISOString(),
    }));
  }

  async revoke(input: {
    tenantId: string;
    environmentId: string;
    keyId: string;
  }): Promise<boolean> {
    const result = await this.sql
      .prepare(
        `UPDATE environment_worker_keys SET revoked_at = ?
          WHERE id = ? AND tenant_id = ? AND environment_id = ?
            AND revoked_at IS NULL`,
      )
      .bind(Date.now(), input.keyId, input.tenantId, input.environmentId)
      .run();
    return result.meta.changes === 1;
  }
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

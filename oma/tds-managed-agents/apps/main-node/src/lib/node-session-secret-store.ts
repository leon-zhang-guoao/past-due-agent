import type { SqlClient } from "@open-managed-agents/sql-client";
import { WebCryptoAesGcm } from "@open-managed-agents/integrations-adapters-node";

export class NodeSessionSecretStore {
  constructor(private readonly sql: SqlClient, private readonly crypto: WebCryptoAesGcm) {}

  async ensureSchema(): Promise<void> {
    await this.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_resource_secrets (
        tenant_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        value_cipher TEXT NOT NULL,
        PRIMARY KEY (tenant_id, session_id, resource_id)
      );
      CREATE INDEX IF NOT EXISTS idx_session_resource_secrets_session
        ON session_resource_secrets (tenant_id, session_id);
    `);
  }

  async put(input: { tenantId: string; sessionId: string; resourceId: string; value: string }): Promise<void> {
    const cipher = await this.crypto.encrypt(input.value);
    await this.sql.prepare(`
      INSERT INTO session_resource_secrets (tenant_id, session_id, resource_id, value_cipher)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (tenant_id, session_id, resource_id) DO UPDATE SET value_cipher = excluded.value_cipher
    `).bind(input.tenantId, input.sessionId, input.resourceId, cipher).run();
  }

  async get(input: { tenantId: string; sessionId: string; resourceId: string }): Promise<string | null> {
    const row = await this.sql.prepare(`
      SELECT value_cipher FROM session_resource_secrets
      WHERE tenant_id = ? AND session_id = ? AND resource_id = ?
    `).bind(input.tenantId, input.sessionId, input.resourceId).first<{ value_cipher: string }>();
    return row ? this.crypto.decrypt(row.value_cipher) : null;
  }

  async deleteAllForSession(input: { tenantId: string; sessionId: string }): Promise<void> {
    await this.sql.prepare(`DELETE FROM session_resource_secrets WHERE tenant_id = ? AND session_id = ?`)
      .bind(input.tenantId, input.sessionId).run();
  }
}

import type { ApiKeyRecord, ApiKeyStorage } from "@open-managed-agents/http-routes";
import type { SqlClient } from "@open-managed-agents/sql-client";

type KeyRole = "member" | "operator" | "admin";

/** The access store owns api_key_roles persistence; route auditing is wired separately.
 * Creator user_id is metadata only and must never be used to infer a role. */
export interface NodeApiKeyAccessStore {
  getKeyRole(tenantId: string, keyId: string): Promise<KeyRole | null>;
  setKeyRole(tenantId: string, keyId: string, role: KeyRole): Promise<void>;
}

function validateRole(role: unknown): asserts role is KeyRole {
  if (role !== "member" && role !== "operator" && role !== "admin") {
    throw new Error("API key role must be member, operator, or admin");
  }
}

export function createNodeApiKeyStorage(sql: SqlClient, accessStore: NodeApiKeyAccessStore): ApiKeyStorage {
  return {
    async insert({ id, hash, prefix, record }) {
      const role = record.role === undefined ? "member" : record.role;
      validateRole(role);
      await sql.prepare(`INSERT INTO api_keys (id, tenant_id, user_id, name, prefix, hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(id, record.tenant_id, record.user_id ?? null,
        record.name, prefix, hash, Date.parse(record.created_at)).run();
      try {
        await accessStore.setKeyRole(record.tenant_id, id, role);
      } catch (error) {
        // The databases may be separate: never leave a usable partially minted key.
        await sql.prepare(`UPDATE api_keys SET revoked_at = ? WHERE tenant_id = ? AND id = ?`)
          .bind(Date.now(), record.tenant_id, id).run();
        throw error;
      }
    },
    async listByTenant(tenantId) {
      const rows = await sql.prepare(`SELECT id, name, prefix, created_at FROM api_keys
        WHERE tenant_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`)
        .bind(tenantId).all<{ id: string; name: string; prefix: string; created_at: number }>();
      return Promise.all((rows.results ?? []).map(async (row) => ({
        ...row,
        created_at: new Date(row.created_at).toISOString(),
        role: await accessStore.getKeyRole(tenantId, row.id),
      })));
    },
    async findByHash(hash) {
      const row = await sql.prepare(`SELECT id, tenant_id, user_id, name, created_at FROM api_keys
        WHERE hash = ? AND revoked_at IS NULL`).bind(hash).first<{
          id: string; tenant_id: string; user_id: string | null; name: string; created_at: number;
        }>();
      if (!row) return null;
      const record: ApiKeyRecord = {
        id: row.id, tenant_id: row.tenant_id,
        ...(row.user_id ? { user_id: row.user_id } : {}),
        name: row.name, created_at: new Date(row.created_at).toISOString(),
        role: await accessStore.getKeyRole(row.tenant_id, row.id),
      };
      return record;
    },
    async deleteById(tenantId, id) {
      const result = await sql.prepare(`UPDATE api_keys SET revoked_at = ?
        WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL`).bind(Date.now(), tenantId, id).run();
      return (result.meta?.changes ?? 0) > 0;
    },
    async updateRole(tenantId, id, role) {
      validateRole(role);
      const row = await sql.prepare(`SELECT id FROM api_keys WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL`)
        .bind(tenantId, id).first<{ id: string }>();
      if (!row) return false;
      await accessStore.setKeyRole(tenantId, id, role);
      return true;
    },
  };
}

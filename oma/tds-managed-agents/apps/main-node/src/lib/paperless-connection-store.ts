import { randomUUID } from "node:crypto";
import type { SqlClient } from "@open-managed-agents/sql-client";

export type PaperlessPrincipal = { type: "user" | "api_key"; id: string };
export type PaperlessHealth = {
  state: "configured" | "authorized" | "reachable" | "failed";
  api_version: number | null;
  server_version: string | null;
  documents: boolean;
  tasks: boolean;
  publication: "granted" | "denied" | "unknown";
  checked_at: number | null;
  message: string | null;
};
export interface PaperlessConnection {
  id: string;
  name: string;
  url: string;
  approved_scope: string;
  vault_id: string;
  credential_id: string;
  allowed_principals: PaperlessPrincipal[];
  enabled: boolean;
  health: PaperlessHealth;
}
type Row = Omit<PaperlessConnection, "allowed_principals" | "health" | "enabled"> & {
  allowed_principals_json: string;
  enabled: number;
  health_json: string;
};
const columns = "id, name, url, approved_scope, vault_id, credential_id, allowed_principals_json, enabled, health_json";
const decode = (row: Row): PaperlessConnection => ({
  id: row.id, name: row.name, url: row.url, approved_scope: row.approved_scope,
  vault_id: row.vault_id, credential_id: row.credential_id,
  allowed_principals: JSON.parse(row.allowed_principals_json), enabled: !!row.enabled,
  health: JSON.parse(row.health_json),
});
export const configuredHealth = (): PaperlessHealth => ({
  state: "configured", api_version: null, server_version: null, documents: false, tasks: false, publication: "unknown",
  checked_at: null, message: null,
});

export class PaperlessConnectionStore {
  constructor(private readonly sql: SqlClient) {}
  async ensureSchema(): Promise<void> {
    await this.sql.exec(`CREATE TABLE IF NOT EXISTS paperless_connections (
      tenant_id TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      approved_scope TEXT NOT NULL,
      vault_id TEXT NOT NULL,
      credential_id TEXT NOT NULL,
      allowed_principals_json TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      health_json TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (tenant_id, id),
      UNIQUE (tenant_id, url)
    );`);
  }
  async list(tenantId: string): Promise<PaperlessConnection[]> {
    const { results = [] } = await this.sql.prepare(`SELECT ${columns} FROM paperless_connections WHERE tenant_id = ? ORDER BY name, id`)
      .bind(tenantId).all<Row>();
    return results.map(decode);
  }
  async get(tenantId: string, id: string): Promise<PaperlessConnection | null> {
    const row = await this.sql.prepare(`SELECT ${columns} FROM paperless_connections WHERE tenant_id = ? AND id = ?`)
      .bind(tenantId, id).first<Row>();
    return row ? decode(row) : null;
  }
  async create(tenantId: string, input: Omit<PaperlessConnection, "id" | "health">): Promise<PaperlessConnection> {
    const entry = { ...input, id: `paperless_${randomUUID()}`, health: configuredHealth() };
    const now = Date.now();
    await this.sql.prepare(`INSERT INTO paperless_connections
      (tenant_id, id, name, url, approved_scope, vault_id, credential_id, allowed_principals_json, enabled, health_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(tenantId, entry.id, entry.name, entry.url, entry.approved_scope, entry.vault_id,
        entry.credential_id, JSON.stringify(entry.allowed_principals), entry.enabled ? 1 : 0,
        JSON.stringify(entry.health), now, now).run();
    return entry;
  }
  async update(tenantId: string, id: string, input: Omit<PaperlessConnection, "id" | "health">): Promise<PaperlessConnection | null> {
    const health = configuredHealth();
    await this.sql.prepare(`UPDATE paperless_connections SET name = ?, url = ?, approved_scope = ?, vault_id = ?,
      credential_id = ?, allowed_principals_json = ?, enabled = ?, health_json = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`)
      .bind(input.name, input.url, input.approved_scope, input.vault_id, input.credential_id,
        JSON.stringify(input.allowed_principals), input.enabled ? 1 : 0, JSON.stringify(health), Date.now(), tenantId, id).run();
    return this.get(tenantId, id);
  }
  async setHealth(tenantId: string, expected: PaperlessConnection, health: PaperlessHealth): Promise<PaperlessConnection | null> {
    await this.sql.prepare(`UPDATE paperless_connections SET health_json = ?, updated_at = ?
      WHERE tenant_id = ? AND id = ? AND url = ? AND vault_id = ? AND credential_id = ? AND enabled = 1`)
      .bind(JSON.stringify(health), Date.now(), tenantId, expected.id, expected.url,
        expected.vault_id, expected.credential_id).run();
    return this.get(tenantId, expected.id);
  }
}

export function paperlessConnectionUsable(connection: PaperlessConnection, principal: PaperlessPrincipal): boolean {
  return connection.enabled && (connection.health.state === "reachable" || connection.health.state === "authorized") && connection.health.documents &&
    connection.allowed_principals.some((allowed) => allowed.type === principal.type && allowed.id === principal.id);
}

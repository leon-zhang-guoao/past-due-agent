import { randomUUID } from "node:crypto";
import type { SqlClient } from "@open-managed-agents/sql-client";

export type McpRegistryVisibility = "workspace" | "private";
export interface RegisteredMcpServer {
  id: string;
  name: string;
  url: string;
  type: "http" | "sse";
  description: string;
  systems: string[];
  data: string[];
  visibility: McpRegistryVisibility;
  owner_type: "user" | "api_key";
  owner_id: string;
}

type Row = Omit<RegisteredMcpServer, "systems" | "data"> & { systems_json: string; data_json: string };
const columns = "id, name, url, type, description, systems_json, data_json, visibility, owner_type, owner_id";
const fromRow = (row: Row): RegisteredMcpServer => {
  const { systems_json, data_json, ...entry } = row;
  return { ...entry, systems: JSON.parse(systems_json), data: JSON.parse(data_json) };
};

export class McpRegistryStore {
  constructor(private readonly sql: SqlClient) {}

  async ensureSchema(): Promise<void> {
    await this.sql.exec(`CREATE TABLE IF NOT EXISTS mcp_registry (
      tenant_id TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('http', 'sse')),
      description TEXT NOT NULL DEFAULT '',
      systems_json TEXT NOT NULL DEFAULT '[]',
      data_json TEXT NOT NULL DEFAULT '[]',
      visibility TEXT NOT NULL DEFAULT 'workspace' CHECK (visibility IN ('workspace', 'private')),
      owner_type TEXT NOT NULL CHECK (owner_type IN ('user', 'api_key')),
      owner_id TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (tenant_id, id),
      UNIQUE (tenant_id, url)
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_registry_tenant_visibility ON mcp_registry (tenant_id, visibility);`);
  }

  async list(tenantId: string, actor: { type: "user" | "api_key"; id: string }, admin = false): Promise<RegisteredMcpServer[]> {
    const { results = [] } = await this.sql.prepare(`SELECT ${columns} FROM mcp_registry
      WHERE tenant_id = ? AND (visibility = 'workspace' OR owner_type = ? AND owner_id = ? OR ? = 1)
      ORDER BY name, id`)
      .bind(tenantId, actor.type, actor.id, admin ? 1 : 0).all<Row>();
    return results.map(fromRow);
  }

  async get(tenantId: string, id: string): Promise<RegisteredMcpServer | null> {
    const row = await this.sql.prepare(`SELECT ${columns} FROM mcp_registry WHERE tenant_id = ? AND id = ?`)
      .bind(tenantId, id).first<Row>();
    return row ? fromRow(row) : null;
  }

  async getByUrl(tenantId: string, url: string): Promise<RegisteredMcpServer | null> {
    const row = await this.sql.prepare(`SELECT ${columns} FROM mcp_registry WHERE tenant_id = ? AND url = ?`)
      .bind(tenantId, url).first<Row>();
    return row ? fromRow(row) : null;
  }

  async create(tenantId: string, input: Omit<RegisteredMcpServer, "id">): Promise<RegisteredMcpServer> {
    const id = `mcp_${randomUUID()}`;
    const now = Date.now();
    await this.sql.prepare(`INSERT INTO mcp_registry
      (tenant_id, id, name, url, type, description, systems_json, data_json, visibility, owner_type, owner_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(tenantId, id, input.name, input.url, input.type, input.description,
        JSON.stringify(input.systems), JSON.stringify(input.data), input.visibility,
        input.owner_type, input.owner_id, now, now).run();
    return { id, ...input };
  }

  async update(tenantId: string, id: string, input: Pick<RegisteredMcpServer, "name" | "type" | "description" | "systems" | "data" | "visibility">): Promise<void> {
    await this.sql.prepare(`UPDATE mcp_registry SET name = ?, type = ?, description = ?, systems_json = ?, data_json = ?, visibility = ?, updated_at = ?
      WHERE tenant_id = ? AND id = ?`)
      .bind(input.name, input.type, input.description, JSON.stringify(input.systems),
        JSON.stringify(input.data), input.visibility, Date.now(), tenantId, id).run();
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.sql.prepare("DELETE FROM mcp_registry WHERE tenant_id = ? AND id = ?").bind(tenantId, id).run();
  }
}

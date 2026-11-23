import { nanoid } from "nanoid";
import type { SqlClient } from "@open-managed-agents/sql-client";

export type AppStatus = "active" | "archived";

export interface AppRecord {
  id: string;
  tenant_id: string;
  name: string;
  external_id: string;
  description: string | null;
  owner: string | null;
  category: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  status: AppStatus;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface AppUsageSummary {
  session_count: number;
  agent_count: number;
  environment_count: number;
  last_active_at: string | null;
}

export type AppListItem = AppRecord & { usage: AppUsageSummary };

type AppSqlRow = Omit<AppRecord, "tags" | "metadata" | "status" | "created_at" | "updated_at" | "archived_at"> & {
  tags: string;
  metadata: string;
  archived_at: number | null;
  created_at: number;
  updated_at: number;
};

type AppSessionRow = {
  id: string;
  title: string;
  status: string;
  agent_id: string;
  environment_id: string;
  created_at: number;
};

type AppSummarySqlRow = AppSqlRow & {
  session_count: number | string;
  agent_count: number | string;
  environment_count: number | string;
  last_active_at: number | null;
};

export class AppCatalogService {
  constructor(private readonly sql: SqlClient, private readonly now = () => Date.now()) {}

  async create(input: {
    tenantId: string; name: string; externalId: string; description?: string | null;
    owner?: string | null; category?: string | null; tags?: string[]; metadata?: Record<string, unknown>;
  }): Promise<AppRecord> {
    const now = this.now();
    const id = `app_${nanoid()}`;
    await this.sql.prepare(
      `INSERT INTO apps (id, tenant_id, name, external_id, description, owner, category, tags, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, input.tenantId, input.name, input.externalId, input.description ?? null,
      input.owner ?? null, input.category ?? null, JSON.stringify(input.tags ?? []),
      JSON.stringify(input.metadata ?? {}), now, now).run();
    return this.require(input.tenantId, id);
  }

  async get(input: { tenantId: string; appId: string }): Promise<AppRecord | null> {
    const row = await this.sql.prepare(
      `SELECT * FROM apps WHERE id = ? AND tenant_id = ? LIMIT 1`,
    ).bind(input.appId, input.tenantId).first<AppSqlRow>();
    return row ? toApp(row) : null;
  }

  async list(input: { tenantId: string; includeArchived?: boolean }): Promise<AppListItem[]> {
    const suffix = input.includeArchived ? "" : " AND a.archived_at IS NULL";
    const result = await this.sql.prepare(
      `SELECT a.*, COUNT(DISTINCT s.id) AS session_count,
              COUNT(DISTINCT s.agent_id) AS agent_count,
              COUNT(DISTINCT s.environment_id) AS environment_count,
              MAX(s.created_at) AS last_active_at
         FROM apps a
         LEFT JOIN app_sessions association
           ON association.tenant_id = a.tenant_id AND association.app_id = a.id
         LEFT JOIN sessions s
           ON s.tenant_id = association.tenant_id AND s.id = association.session_id
        WHERE a.tenant_id = ?${suffix}
        GROUP BY a.id
        ORDER BY a.updated_at DESC, a.id DESC`,
    ).bind(input.tenantId).all<AppSummarySqlRow>();
    return (result.results ?? []).map((row) => ({
      ...toApp(row),
      usage: {
        session_count: Number(row.session_count ?? 0),
        agent_count: Number(row.agent_count ?? 0),
        environment_count: Number(row.environment_count ?? 0),
        last_active_at: row.last_active_at === null ? null : new Date(Number(row.last_active_at)).toISOString(),
      },
    }));
  }

  async overview(input: { tenantId: string; appId: string }) {
    const app = await this.get(input);
    if (!app) return null;
    // The total is deliberately independent of the capped recent-session feed.
    const total = await this.sql.prepare(
      `SELECT COUNT(*) AS count FROM app_sessions WHERE tenant_id = ? AND app_id = ?`,
    ).bind(input.tenantId, input.appId).first<{ count: number | string }>();
    const associations = await this.sql.prepare(
      `SELECT s.agent_id, s.environment_id FROM app_sessions a JOIN sessions s ON s.id = a.session_id
       WHERE a.tenant_id = ? AND a.app_id = ?`,
    ).bind(input.tenantId, input.appId).all<Pick<AppSessionRow, "agent_id" | "environment_id">>();
    const sessions = await this.sql.prepare(
      `SELECT s.id, s.title, s.status, s.agent_id, s.environment_id, s.created_at
       FROM app_sessions a JOIN sessions s ON s.id = a.session_id
       WHERE a.tenant_id = ? AND a.app_id = ? ORDER BY s.created_at DESC LIMIT 50`,
    ).bind(input.tenantId, input.appId).all<AppSessionRow>();
    const items = sessions.results ?? [];
    return {
      app,
      summary: { session_count: Number(total?.count ?? 0), last_active_at: items[0] ? new Date(items[0].created_at).toISOString() : null },
      agents: [...new Set((associations.results ?? []).map((session) => session.agent_id).filter(Boolean))],
      environments: [...new Set((associations.results ?? []).map((session) => session.environment_id).filter(Boolean))],
      recent_sessions: items.map(toSessionSummary),
    };
  }

  async unattributedSessions(tenantId: string) {
    const result = await this.sql.prepare(`SELECT s.id, s.title, s.status, s.agent_id, s.environment_id, s.created_at FROM sessions s WHERE s.tenant_id=? AND NOT EXISTS (SELECT 1 FROM app_sessions a WHERE a.tenant_id=s.tenant_id AND a.session_id=s.id) ORDER BY s.created_at DESC LIMIT 50`).bind(tenantId).all<{id:string;title:string;status:string;agent_id:string;environment_id:string;created_at:number}>();
    return (result.results ?? []).map(s => ({ ...s, created_at: new Date(s.created_at).toISOString() }));
  }

  async archive(input: { tenantId: string; appId: string }): Promise<AppRecord | null> {
    const now = this.now();
    await this.sql.prepare(
      `UPDATE apps SET archived_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND archived_at IS NULL`,
    ).bind(now, now, input.appId, input.tenantId).run();
    return this.get(input);
  }

  async update(input: { tenantId: string; appId: string; name?: string; description?: string | null; owner?: string | null; category?: string | null; tags?: string[]; metadata?: Record<string, unknown> }): Promise<AppRecord | null> {
    const current = await this.get(input);
    if (!current) return null;
    const now = this.now();
    await this.sql.prepare(
      `UPDATE apps SET name = ?, description = ?, owner = ?, category = ?, tags = ?, metadata = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`,
    ).bind(input.name ?? current.name, input.description === undefined ? current.description : input.description, input.owner === undefined ? current.owner : input.owner, input.category === undefined ? current.category : input.category, JSON.stringify(input.tags ?? current.tags), JSON.stringify(input.metadata ?? current.metadata), now, input.appId, input.tenantId).run();
    return this.get(input);
  }

  async isActive(input: { tenantId: string; appId: string }): Promise<boolean> {
    const row = await this.sql.prepare(
      `SELECT 1 AS one FROM apps WHERE id = ? AND tenant_id = ? AND archived_at IS NULL LIMIT 1`,
    ).bind(input.appId, input.tenantId).first<{ one: number }>();
    return row !== null;
  }

  async bindSession(input: { tenantId: string; appId: string; sessionId: string }): Promise<void> {
    const result = await this.sql.prepare(
      `INSERT INTO app_sessions (tenant_id, app_id, session_id, created_at)
       SELECT ?, ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM apps WHERE id = ? AND tenant_id = ? AND archived_at IS NULL
       )`,
    ).bind(input.tenantId, input.appId, input.sessionId, this.now(), input.appId, input.tenantId).run();
    if (result.meta.changes !== 1) throw new Error("App is no longer active");
  }

  private async require(tenantId: string, appId: string): Promise<AppRecord> {
    const app = await this.get({ tenantId, appId });
    if (!app) throw new Error("App vanished after write");
    return app;
  }
}

function toApp(row: AppSqlRow): AppRecord {
  return {
    ...row,
    tags: parseJson<string[]>(row.tags, []),
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
    status: row.archived_at === null ? "active" : "archived",
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    archived_at: row.archived_at === null ? null : new Date(row.archived_at).toISOString(),
  };
}

function parseJson<T>(value: string, fallback: T): T { try { return JSON.parse(value) as T; } catch { return fallback; } }
function toSessionSummary(session: AppSessionRow) { return { ...session, created_at: new Date(session.created_at).toISOString() }; }

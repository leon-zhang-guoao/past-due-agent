import type { SqlClient } from "@open-managed-agents/sql-client";

export type OnPremRuntimeStatus = "online" | "offline" | "stale";

export interface OnPremRuntimeRecord {
  tenant_id: string;
  id: string;
  machine_id: string;
  hostname: string;
  os: string;
  connector_version: string;
  status: OnPremRuntimeStatus;
  first_seen_at: string;
  last_heartbeat: string | null;
  last_error: string | null;
  metadata: Record<string, unknown>;
}

export interface OnPremRuntimeAgentRecord {
  tenant_id: string;
  runtime_id: string;
  agent_id: string;
  label: string | null;
  command: string;
  args: string[];
  cwd: string | null;
  version: string | null;
  path: string | null;
  available: boolean;
  last_seen_at: string;
  metadata: Record<string, unknown>;
}

export type OnPremRuntimeWorkState = "queued" | "claimed" | "completed" | "failed";

export interface OnPremRuntimeWorkRecord {
  tenant_id: string;
  runtime_id: string;
  id: string;
  state: OnPremRuntimeWorkState;
  message: Record<string, unknown>;
  result_events: unknown[];
  created_at: string;
  claimed_at: string | null;
  completed_at: string | null;
  error: string | null;
}

export async function ensureOnPremRuntimeRegistrySchema(
  sql: SqlClient,
): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS onprem_runtimes (
      tenant_id TEXT NOT NULL,
      id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      hostname TEXT NOT NULL,
      os TEXT NOT NULL,
      connector_version TEXT NOT NULL,
      status TEXT NOT NULL,
      first_seen_at BIGINT NOT NULL,
      last_heartbeat BIGINT,
      last_error TEXT,
      metadata_json TEXT NOT NULL,
      PRIMARY KEY (tenant_id, id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_onprem_runtimes_machine
      ON onprem_runtimes (tenant_id, machine_id);
    CREATE INDEX IF NOT EXISTS idx_onprem_runtimes_tenant_seen
      ON onprem_runtimes (tenant_id, last_heartbeat);

    CREATE TABLE IF NOT EXISTS onprem_runtime_agents (
      tenant_id TEXT NOT NULL,
      runtime_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      label TEXT,
      command TEXT NOT NULL,
      args_json TEXT NOT NULL,
      cwd TEXT,
      version TEXT,
      path TEXT,
      available BIGINT NOT NULL,
      last_seen_at BIGINT NOT NULL,
      metadata_json TEXT NOT NULL,
      PRIMARY KEY (tenant_id, runtime_id, agent_id)
    );
    CREATE INDEX IF NOT EXISTS idx_onprem_runtime_agents_runtime
      ON onprem_runtime_agents (tenant_id, runtime_id, last_seen_at);

    CREATE TABLE IF NOT EXISTS onprem_runtime_work (
      tenant_id TEXT NOT NULL,
      runtime_id TEXT NOT NULL,
      id TEXT NOT NULL,
      state TEXT NOT NULL,
      message_json TEXT NOT NULL,
      result_events_json TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      claimed_at BIGINT,
      completed_at BIGINT,
      error TEXT,
      PRIMARY KEY (tenant_id, runtime_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_onprem_runtime_work_poll
      ON onprem_runtime_work (tenant_id, runtime_id, state, created_at);
  `);
}

export class SqlOnPremRuntimeRegistry {
  constructor(private readonly sql: SqlClient) {}

  async enroll(input: {
    tenantId: string;
    runtimeId: string;
    machineId: string;
    hostname: string;
    os: string;
    connectorVersion: string;
    metadata?: Record<string, unknown>;
  }): Promise<OnPremRuntimeRecord> {
    const now = Date.now();
    const metadataJson = JSON.stringify(input.metadata ?? {});
    await this.sql
      .prepare(
        `INSERT INTO onprem_runtimes
          (tenant_id, id, machine_id, hostname, os, connector_version, status,
           first_seen_at, last_heartbeat, last_error, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, 'online', ?, ?, NULL, ?)
         ON CONFLICT(tenant_id, machine_id) DO UPDATE SET
           hostname = excluded.hostname,
           os = excluded.os,
           connector_version = excluded.connector_version,
           status = 'online',
           last_heartbeat = excluded.last_heartbeat,
           last_error = NULL,
           metadata_json = excluded.metadata_json`,
      )
      .bind(
        input.tenantId,
        input.runtimeId,
        input.machineId,
        input.hostname,
        input.os,
        input.connectorVersion,
        now,
        now,
        metadataJson,
      )
      .run();
    const row = await this.findByMachine({
      tenantId: input.tenantId,
      machineId: input.machineId,
    });
    if (!row) throw new Error("runtime enrollment did not persist");
    return row;
  }

  async heartbeat(input: {
    tenantId: string;
    runtimeId: string;
    hostname?: string;
    os?: string;
    connectorVersion?: string;
    status?: "online" | "offline";
    lastError?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<OnPremRuntimeRecord | null> {
    const current = await this.get({
      tenantId: input.tenantId,
      runtimeId: input.runtimeId,
      staleAfterMs: Number.MAX_SAFE_INTEGER,
    });
    if (!current) return null;
    await this.sql
      .prepare(
        `UPDATE onprem_runtimes
            SET hostname = ?,
                os = ?,
                connector_version = ?,
                status = ?,
                last_heartbeat = ?,
                last_error = ?,
                metadata_json = ?
          WHERE tenant_id = ? AND id = ?`,
      )
      .bind(
        input.hostname ?? current.hostname,
        input.os ?? current.os,
        input.connectorVersion ?? current.connector_version,
        input.status ?? "online",
        Date.now(),
        input.lastError ?? null,
        JSON.stringify(input.metadata ?? current.metadata),
        input.tenantId,
        input.runtimeId,
      )
      .run();
    return this.get({ tenantId: input.tenantId, runtimeId: input.runtimeId });
  }

  async replaceAgents(input: {
    tenantId: string;
    runtimeId: string;
    agents: Array<{
      id: string;
      label?: string | null;
      command: string;
      args?: string[];
      cwd?: string | null;
      version?: string | null;
      path?: string | null;
      available?: boolean;
      metadata?: Record<string, unknown>;
    }>;
  }): Promise<OnPremRuntimeAgentRecord[]> {
    const now = Date.now();
    await this.sql
      .prepare(`DELETE FROM onprem_runtime_agents WHERE tenant_id = ? AND runtime_id = ?`)
      .bind(input.tenantId, input.runtimeId)
      .run();
    for (const agent of input.agents) {
      await this.sql
        .prepare(
          `INSERT INTO onprem_runtime_agents
            (tenant_id, runtime_id, agent_id, label, command, args_json, cwd,
             version, path, available, last_seen_at, metadata_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          input.tenantId,
          input.runtimeId,
          agent.id,
          agent.label ?? null,
          agent.command,
          JSON.stringify(agent.args ?? []),
          agent.cwd ?? null,
          agent.version ?? null,
          agent.path ?? null,
          agent.available === false ? 0 : 1,
          now,
          JSON.stringify(agent.metadata ?? {}),
        )
        .run();
    }
    return this.listAgents({ tenantId: input.tenantId, runtimeId: input.runtimeId });
  }

  async list(input: {
    tenantId: string;
    staleAfterMs?: number;
  }): Promise<OnPremRuntimeRecord[]> {
    const staleAfterMs = input.staleAfterMs ?? 2 * 60_000;
    const rows = await this.sql
      .prepare(
        `SELECT tenant_id, id, machine_id, hostname, os, connector_version,
                status, first_seen_at, last_heartbeat, last_error, metadata_json
           FROM onprem_runtimes
          WHERE tenant_id = ?
          ORDER BY COALESCE(last_heartbeat, first_seen_at) DESC, id ASC`,
      )
      .bind(input.tenantId)
      .all<RuntimeRow>();
    return (rows.results ?? []).map((row) => toRuntimeRecord(row, staleAfterMs));
  }

  async get(input: {
    tenantId: string;
    runtimeId: string;
    staleAfterMs?: number;
  }): Promise<OnPremRuntimeRecord | null> {
    const row = await this.sql
      .prepare(
        `SELECT tenant_id, id, machine_id, hostname, os, connector_version,
                status, first_seen_at, last_heartbeat, last_error, metadata_json
           FROM onprem_runtimes
          WHERE tenant_id = ? AND id = ?`,
      )
      .bind(input.tenantId, input.runtimeId)
      .first<RuntimeRow>();
    return row ? toRuntimeRecord(row, input.staleAfterMs ?? 2 * 60_000) : null;
  }

  async listAgents(input: {
    tenantId: string;
    runtimeId: string;
  }): Promise<OnPremRuntimeAgentRecord[]> {
    const rows = await this.sql
      .prepare(
        `SELECT tenant_id, runtime_id, agent_id, label, command, args_json,
                cwd, version, path, available, last_seen_at, metadata_json
           FROM onprem_runtime_agents
          WHERE tenant_id = ? AND runtime_id = ?
          ORDER BY agent_id ASC`,
      )
      .bind(input.tenantId, input.runtimeId)
      .all<AgentRow>();
    return (rows.results ?? []).map(toAgentRecord);
  }

  async enqueueWork(input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    message: Record<string, unknown>;
  }): Promise<OnPremRuntimeWorkRecord> {
    const now = Date.now();
    await this.sql
      .prepare(
        `INSERT INTO onprem_runtime_work
          (tenant_id, runtime_id, id, state, message_json, result_events_json,
           created_at, claimed_at, completed_at, error)
         VALUES (?, ?, ?, 'queued', ?, '[]', ?, NULL, NULL, NULL)`,
      )
      .bind(
        input.tenantId,
        input.runtimeId,
        input.workId,
        JSON.stringify(input.message),
        now,
      )
      .run();
    const work = await this.getWork(input);
    if (!work) throw new Error("runtime work enqueue did not persist");
    return work;
  }

  async pollWork(input: {
    tenantId: string;
    runtimeId: string;
  }): Promise<OnPremRuntimeWorkRecord | null> {
    const row = await this.sql
      .prepare(
        `SELECT tenant_id, runtime_id, id, state, message_json, result_events_json,
                created_at, claimed_at, completed_at, error
           FROM onprem_runtime_work
          WHERE tenant_id = ? AND runtime_id = ? AND state = 'queued'
          ORDER BY created_at ASC, id ASC
          LIMIT 1`,
      )
      .bind(input.tenantId, input.runtimeId)
      .first<WorkRow>();
    if (!row) return null;
    await this.sql
      .prepare(
        `UPDATE onprem_runtime_work
            SET state = 'claimed', claimed_at = ?
          WHERE tenant_id = ? AND runtime_id = ? AND id = ? AND state = 'queued'`,
      )
      .bind(Date.now(), input.tenantId, input.runtimeId, row.id)
      .run();
    return this.getWork({ ...input, workId: row.id });
  }

  async appendWorkEvent(input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    event: unknown;
  }): Promise<OnPremRuntimeWorkRecord | null> {
    const work = await this.getWork(input);
    if (!work) return null;
    const events = [...work.result_events, input.event];
    await this.sql
      .prepare(
        `UPDATE onprem_runtime_work
            SET result_events_json = ?
          WHERE tenant_id = ? AND runtime_id = ? AND id = ?`,
      )
      .bind(JSON.stringify(events), input.tenantId, input.runtimeId, input.workId)
      .run();
    return this.getWork(input);
  }

  async completeWork(input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    ok: boolean;
    error?: string | null;
  }): Promise<OnPremRuntimeWorkRecord | null> {
    await this.sql
      .prepare(
        `UPDATE onprem_runtime_work
            SET state = ?, completed_at = ?, error = ?
          WHERE tenant_id = ? AND runtime_id = ? AND id = ?`,
      )
      .bind(
        input.ok ? "completed" : "failed",
        Date.now(),
        input.error ?? null,
        input.tenantId,
        input.runtimeId,
        input.workId,
      )
      .run();
    return this.getWork(input);
  }

  private async findByMachine(input: {
    tenantId: string;
    machineId: string;
  }): Promise<OnPremRuntimeRecord | null> {
    const row = await this.sql
      .prepare(
        `SELECT tenant_id, id, machine_id, hostname, os, connector_version,
                status, first_seen_at, last_heartbeat, last_error, metadata_json
           FROM onprem_runtimes
          WHERE tenant_id = ? AND machine_id = ?`,
      )
      .bind(input.tenantId, input.machineId)
      .first<RuntimeRow>();
    return row ? toRuntimeRecord(row, 2 * 60_000) : null;
  }

  private async getWork(input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
  }): Promise<OnPremRuntimeWorkRecord | null> {
    const row = await this.sql
      .prepare(
        `SELECT tenant_id, runtime_id, id, state, message_json, result_events_json,
                created_at, claimed_at, completed_at, error
           FROM onprem_runtime_work
          WHERE tenant_id = ? AND runtime_id = ? AND id = ?`,
      )
      .bind(input.tenantId, input.runtimeId, input.workId)
      .first<WorkRow>();
    return row ? toWorkRecord(row) : null;
  }
}

interface RuntimeRow {
  tenant_id: string;
  id: string;
  machine_id: string;
  hostname: string;
  os: string;
  connector_version: string;
  status: string;
  first_seen_at: number;
  last_heartbeat: number | null;
  last_error: string | null;
  metadata_json: string;
}

interface AgentRow {
  tenant_id: string;
  runtime_id: string;
  agent_id: string;
  label: string | null;
  command: string;
  args_json: string;
  cwd: string | null;
  version: string | null;
  path: string | null;
  available: number;
  last_seen_at: number;
  metadata_json: string;
}

interface WorkRow {
  tenant_id: string;
  runtime_id: string;
  id: string;
  state: string;
  message_json: string;
  result_events_json: string;
  created_at: number;
  claimed_at: number | null;
  completed_at: number | null;
  error: string | null;
}

function toRuntimeRecord(row: RuntimeRow, staleAfterMs: number): OnPremRuntimeRecord {
  const lastHeartbeat = row.last_heartbeat === null ? null : Number(row.last_heartbeat);
  const explicitStatus = row.status === "offline" ? "offline" : "online";
  const status: OnPremRuntimeStatus =
    explicitStatus === "offline" ? "offline"
    : lastHeartbeat !== null && Date.now() - lastHeartbeat > staleAfterMs ? "stale"
    : "online";
  return {
    tenant_id: row.tenant_id,
    id: row.id,
    machine_id: row.machine_id,
    hostname: row.hostname,
    os: row.os,
    connector_version: row.connector_version,
    status,
    first_seen_at: new Date(Number(row.first_seen_at)).toISOString(),
    last_heartbeat: lastHeartbeat === null ? null : new Date(lastHeartbeat).toISOString(),
    last_error: row.last_error,
    metadata: parseJsonObject(row.metadata_json),
  };
}

function toAgentRecord(row: AgentRow): OnPremRuntimeAgentRecord {
  return {
    tenant_id: row.tenant_id,
    runtime_id: row.runtime_id,
    agent_id: row.agent_id,
    label: row.label,
    command: row.command,
    args: parseJsonArray(row.args_json),
    cwd: row.cwd,
    version: row.version,
    path: row.path,
    available: Number(row.available) !== 0,
    last_seen_at: new Date(Number(row.last_seen_at)).toISOString(),
    metadata: parseJsonObject(row.metadata_json),
  };
}

function toWorkRecord(row: WorkRow): OnPremRuntimeWorkRecord {
  return {
    tenant_id: row.tenant_id,
    runtime_id: row.runtime_id,
    id: row.id,
    state: isWorkState(row.state) ? row.state : "failed",
    message: parseJsonObject(row.message_json),
    result_events: parseJsonUnknownArray(row.result_events_json),
    created_at: new Date(Number(row.created_at)).toISOString(),
    claimed_at: row.claimed_at === null ? null : new Date(Number(row.claimed_at)).toISOString(),
    completed_at: row.completed_at === null ? null : new Date(Number(row.completed_at)).toISOString(),
    error: row.error,
  };
}

function isWorkState(value: string): value is OnPremRuntimeWorkState {
  return value === "queued" || value === "claimed" || value === "completed" || value === "failed";
}

function parseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function parseJsonUnknownArray(raw: string): unknown[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

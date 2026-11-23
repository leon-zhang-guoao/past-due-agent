import type { SqlClient } from "@open-managed-agents/sql-client";
import type { AgentScheduleRepo } from "../ports";
import type { AgentSchedule } from "../types";

type Row = Omit<AgentSchedule, "agent_version" | "vault_ids" | "resources"> & { agent_version: number | string; vault_ids: string | null; resources: string | null };

/** SQLite adapter. The table is tenant-scoped and uses a conditional UPDATE
 * for leases so multiple Node replicas cannot start the same occurrence. */
export class SqlAgentScheduleRepo implements AgentScheduleRepo {
  constructor(private readonly sql: SqlClient) {}

  async get(input: { tenantId: string; scheduleId: string }): Promise<AgentSchedule | null> {
    const row = await this.sql.prepare(
      `SELECT * FROM agent_schedules WHERE id = ? AND tenant_id = ?`,
    ).bind(input.scheduleId, input.tenantId).first<Row>();
    return row ? toSchedule(row) : null;
  }

  async list(input: { tenantId: string; includeArchived?: boolean }): Promise<AgentSchedule[]> {
    const rows = await this.sql.prepare(
      `SELECT * FROM agent_schedules
        WHERE tenant_id = ? ${input.includeArchived ? "" : "AND archived_at IS NULL"}
        ORDER BY created_at DESC, id DESC`,
    ).bind(input.tenantId).all<Row>();
    return (rows.results ?? []).map(toSchedule);
  }

  async listDue(input: { nowMs: number; limit: number }): Promise<AgentSchedule[]> {
    const rows = await this.sql.prepare(
      `SELECT * FROM agent_schedules
       WHERE status = 'active'
         AND next_run_at IS NOT NULL AND next_run_at <= ?
         AND (lease_until IS NULL OR lease_until <= ?)
       ORDER BY next_run_at ASC, id ASC
       LIMIT ?`,
    ).bind(input.nowMs, input.nowMs, input.limit).all<Row>();
    return (rows.results ?? []).map(toSchedule);
  }

  async create(schedule: AgentSchedule): Promise<AgentSchedule> {
    await this.sql.prepare(
      `INSERT INTO agent_schedules
        (id, tenant_id, name, agent_id, agent_version, environment_id,
         initial_message, vault_ids, resources, cron_expression, timezone, status, history_retention_days, next_run_at,
         last_run_at, lease_owner, lease_until, created_at, updated_at, archived_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      schedule.id, schedule.tenant_id, schedule.name, schedule.agent_id,
      schedule.agent_version, schedule.environment_id, schedule.initial_message,
      JSON.stringify(schedule.vault_ids), JSON.stringify(schedule.resources), schedule.cron_expression, schedule.timezone, schedule.status, schedule.history_retention_days,
      ms(schedule.next_run_at), ms(schedule.last_run_at), schedule.lease_owner,
      ms(schedule.lease_until), ms(schedule.created_at), ms(schedule.updated_at),
      ms(schedule.archived_at),
    ).run();
    return schedule;
  }

  async update(schedule: AgentSchedule): Promise<AgentSchedule> {
    await this.sql.prepare(
      `UPDATE agent_schedules SET
        name = ?, agent_id = ?, agent_version = ?, environment_id = ?,
        initial_message = ?, vault_ids = ?, resources = ?, cron_expression = ?, timezone = ?, status = ?, history_retention_days = ?,
        next_run_at = ?, last_run_at = ?, lease_owner = ?, lease_until = ?,
        updated_at = ?, archived_at = ?
       WHERE id = ? AND tenant_id = ?`,
    ).bind(
      schedule.name, schedule.agent_id, schedule.agent_version, schedule.environment_id,
      schedule.initial_message, JSON.stringify(schedule.vault_ids), JSON.stringify(schedule.resources), schedule.cron_expression, schedule.timezone, schedule.status, schedule.history_retention_days,
      ms(schedule.next_run_at), ms(schedule.last_run_at), schedule.lease_owner,
      ms(schedule.lease_until), ms(schedule.updated_at), ms(schedule.archived_at),
      schedule.id, schedule.tenant_id,
    ).run();
    return schedule;
  }

  async claim(input: {
    tenantId: string;
    scheduleId: string;
    workerId: string;
    nowMs: number;
    leaseUntilMs: number;
  }): Promise<boolean> {
    const result = await this.sql.prepare(
      `UPDATE agent_schedules
          SET lease_owner = ?, lease_until = ?
        WHERE id = ? AND tenant_id = ? AND status = 'active'
          AND next_run_at IS NOT NULL AND next_run_at <= ?
          AND (lease_until IS NULL OR lease_until <= ?)`,
    ).bind(
      input.workerId, input.leaseUntilMs, input.scheduleId, input.tenantId,
      input.nowMs, input.nowMs,
    ).run();
    return (result.meta?.changes ?? 0) === 1;
  }
}

function ms(value: string | null): number | null {
  return value === null ? null : Date.parse(value);
}

function toSchedule(row: Row): AgentSchedule {
  return {
    ...row,
    agent_version: Number(row.agent_version),
    vault_ids: jsonArray<string>(row.vault_ids),
    resources: jsonArray<AgentSchedule["resources"][number]>(row.resources),
    next_run_at: iso(row.next_run_at),
    last_run_at: iso(row.last_run_at),
    lease_until: iso(row.lease_until),
    created_at: isoRequired(row.created_at),
    updated_at: isoRequired(row.updated_at),
    archived_at: iso(row.archived_at),
  };
}

function jsonArray<T>(value: string | null): T[] {
  if (!value) return [];
  try { const parsed: unknown = JSON.parse(value); return Array.isArray(parsed) ? parsed as T[] : []; } catch { return []; }
}

function iso(value: unknown): string | null {
  return value === null || value === undefined ? null : new Date(Number(value)).toISOString();
}

function isoRequired(value: unknown): string {
  return new Date(Number(value)).toISOString();
}

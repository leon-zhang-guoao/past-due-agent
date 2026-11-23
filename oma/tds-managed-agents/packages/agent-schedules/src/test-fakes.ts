import type { AgentScheduleRepo } from "./ports";
import type { AgentSchedule } from "./types";

export class InMemoryAgentScheduleRepo implements AgentScheduleRepo {
  private readonly rows = new Map<string, AgentSchedule>();

  async get(input: { tenantId: string; scheduleId: string }): Promise<AgentSchedule | null> {
    const row = this.rows.get(input.scheduleId);
    return row?.tenant_id === input.tenantId ? structuredClone(row) : null;
  }

  async list(input: { tenantId: string; includeArchived?: boolean }): Promise<AgentSchedule[]> {
    return [...this.rows.values()]
      .filter((row) => row.tenant_id === input.tenantId)
      .filter((row) => input.includeArchived || row.archived_at === null)
      .map((row) => structuredClone(row));
  }

  async listDue(input: { nowMs: number; limit: number }): Promise<AgentSchedule[]> {
    return [...this.rows.values()]
      .filter((row) => row.status === "active")
      .filter((row) => row.next_run_at !== null && Date.parse(row.next_run_at) <= input.nowMs)
      .filter((row) => row.lease_until === null || Date.parse(row.lease_until) <= input.nowMs)
      .slice(0, input.limit)
      .map((row) => structuredClone(row));
  }

  async create(schedule: AgentSchedule): Promise<AgentSchedule> {
    this.rows.set(schedule.id, structuredClone(schedule));
    return structuredClone(schedule);
  }

  async update(schedule: AgentSchedule): Promise<AgentSchedule> {
    this.rows.set(schedule.id, structuredClone(schedule));
    return structuredClone(schedule);
  }

  async claim(input: {
    tenantId: string;
    scheduleId: string;
    workerId: string;
    nowMs: number;
    leaseUntilMs: number;
  }): Promise<boolean> {
    const row = await this.get({ tenantId: input.tenantId, scheduleId: input.scheduleId });
    if (!row || row.status !== "active") return false;
    if (row.lease_until !== null && Date.parse(row.lease_until) > input.nowMs) return false;
    row.lease_owner = input.workerId;
    row.lease_until = new Date(input.leaseUntilMs).toISOString();
    await this.update(row);
    return true;
  }
}

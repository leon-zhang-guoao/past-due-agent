import type { Client } from "../client.js";

export type ScheduleStatus = "active" | "paused" | "archived";
export type ScheduleResource =
  | { type: "file"; file_id: string; mount_path?: string }
  | { type: "memory_store"; memory_store_id: string; mount_path?: string; access?: "read_write" | "read_only" };
export interface ScheduleNotification {
  notify_on: "always" | "failure" | "success" | "never";
  smtp_config_id?: string | null;
  email_recipients?: string[];
  endpoint_ids?: string[];
}
export interface AgentSchedule {
  id: string; name: string; agent_id: string; agent_version: number; environment_id: string;
  initial_message: string; vault_ids: string[]; resources: ScheduleResource[];
  cron_expression: string; timezone: string; status: ScheduleStatus;
  next_run_at: string | null; last_run_at: string | null; created_at: string; updated_at: string; archived_at: string | null;
  notification?: ScheduleNotification | null;
}
export interface CreateAgentScheduleInput {
  name: string; agent_id: string; agent_version: number; environment_id?: string; initial_message: string;
  vault_ids?: string[]; resources?: ScheduleResource[]; cron: { expression: string; timezone: string };
  notification?: ScheduleNotification | null;
}
export type UpdateAgentScheduleInput = CreateAgentScheduleInput;

/** Scheduled execution of version-pinned agents. */
export class AgentSchedulesResource {
  constructor(private readonly client: Client) {}
  async create(input: CreateAgentScheduleInput): Promise<AgentSchedule> { return this.client.request("POST", "/v1/agent-schedules", { body: input }); }
  async list(opts: { include_archived?: boolean } = {}): Promise<{ data: AgentSchedule[] }> { return this.client.request("GET", "/v1/agent-schedules", { query: opts }); }
  async retrieve(id: string): Promise<AgentSchedule> { return this.client.request("GET", `/v1/agent-schedules/${id}`); }
  async update(id: string, input: UpdateAgentScheduleInput): Promise<AgentSchedule> { return this.client.request("PUT", `/v1/agent-schedules/${id}`, { body: input }); }
  async run(id: string): Promise<{ type: "session"; id: string; schedule_id: string; trigger: "manual" }> { return this.client.request("POST", `/v1/agent-schedules/${id}/run`); }
  async pause(id: string): Promise<AgentSchedule> { return this.client.request("POST", `/v1/agent-schedules/${id}/pause`); }
  async resume(id: string): Promise<AgentSchedule> { return this.client.request("POST", `/v1/agent-schedules/${id}/resume`); }
  async archive(id: string): Promise<AgentSchedule> { return this.client.request("POST", `/v1/agent-schedules/${id}/archive`); }
  async runs(id: string): Promise<{ data: unknown[] }> { return this.client.request("GET", `/v1/agent-schedules/${id}/runs`); }
  async deliveries(id: string): Promise<{ data: unknown[] }> { return this.client.request("GET", `/v1/agent-schedules/${id}/deliveries`); }
}

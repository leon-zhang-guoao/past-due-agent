export type AgentScheduleStatus = "active" | "paused" | "archived";

export interface AgentSchedule {
  id: string;
  tenant_id: string;
  name: string;
  agent_id: string;
  agent_version: number;
  environment_id: string;
  initial_message: string;
  vault_ids: string[];
  resources: AgentScheduleResource[];
  cron_expression: string;
  timezone: string;
  status: AgentScheduleStatus;
  history_retention_days: 3 | 7 | null;
  next_run_at: string | null;
  last_run_at: string | null;
  lease_owner: string | null;
  lease_until: string | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

/** Safe, reusable session attachments. Secrets intentionally do not belong in
 * a schedule row; use vault_ids for credentials instead. */
export type AgentScheduleResource =
  | { type: "file"; file_id: string; mount_path?: string }
  | { type: "memory_store"; memory_store_id: string; mount_path?: string; access?: "read_write" | "read_only"; instructions?: string };

export interface AgentScheduleTrigger {
  type: "manual" | "cron";
  schedule_id: string;
  scheduled_at?: string;
}

export interface ScheduleSessionInput {
  tenantId: string;
  agentId: string;
  agentVersion: number;
  environmentId: string;
  initialMessage: string;
  vaultIds: string[];
  resources: AgentScheduleResource[];
  metadata: { schedule: AgentScheduleTrigger };
}

export interface ScheduleActor {
  type: "user" | "api_key" | "service" | "system";
  id: string;
  email?: string | null;
}

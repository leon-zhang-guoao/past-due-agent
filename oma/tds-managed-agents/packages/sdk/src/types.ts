/**
 * OMA wire types shared with the platform contract.
 *
 * The generated module is copied from packages/api-types at build time. Keep
 * resource-client convenience types below this line; do not redefine wire
 * events here. This is the seam that prevents SDK/API type drift.
 */
export * from "./generated/api-types.js";
export * from "./generated/skill-references.js";
export * from "./generated/evals.js";
export * from "./generated/deepagents.js";
export * from "./generated/model-pricing.js";
export * from "./generated/trajectory.js";

import type {
  AgentConfig,
  EnvironmentConfig,
  SessionMeta,
  SessionEvent,
  SessionResource,
} from "./generated/api-types.js";
import type { ResourceAccessMetadata } from "./resources/access.js";

export type ResourceVisibility = "private" | "workspace";

/** REST serializes extension configuration under `_oma`, not at the top level. */
export interface AgentExtensions {
  aux_model?: { id: string; speed: "standard" | "fast" };
  harness?: string;
  harness_config?: AgentConfig["harness_config"];
  runtime_binding?: AgentConfig["runtime_binding"];
  appendable_prompts?: string[];
}

export interface AgentDetail extends ResourceAccessMetadata, Omit<AgentConfig,
  "model" | "system" | "description" | "aux_model" | "harness" | "harness_config"
  | "runtime_binding" | "appendable_prompts" | "notification_destinations" | "archived_at"
> {
  type: "agent";
  model: { id: string; speed: "standard" | "fast" };
  system: string | null;
  description: string | null;
  skills: NonNullable<AgentConfig["skills"]>;
  mcp_servers: NonNullable<AgentConfig["mcp_servers"]>;
  callable_agents: NonNullable<AgentConfig["callable_agents"]>;
  multiagent: { type: "coordinator"; agents: Array<{ type: "agent"; id: string; version: number }> } | null;
  metadata: Record<string, unknown>;
  archived_at: string | null;
  _oma?: AgentExtensions;
}

export type AgentSummary = AgentDetail;

export type SessionStatus = SessionMeta["status"];

/** Session snapshots use a distinct serializer from standalone Agent details. */
export interface SessionAgent extends Pick<AgentDetail,
  "type" | "id" | "version" | "name" | "model" | "system" | "description"
  | "tools" | "skills" | "mcp_servers" | "multiagent"
> {
  harness?: string;
  harness_config?: AgentConfig["harness_config"];
  presentation?: AgentConfig["presentation"];
  enable_general_subagent?: boolean;
}

export interface SessionOutcomeEvaluation {
  outcome_id?: string;
  result: string;
  iteration: number;
  explanation?: string;
  feedback?: string;
  usage?: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  processed_at?: string;
}

export interface SessionSummary extends ResourceAccessMetadata, Omit<SessionMeta, "title" | "updated_at" | "archived_at" | "created_by"> {
  type: "session";
  read_only?: boolean;
  title: string | null;
  updated_at?: string | null;
  archived_at?: string | null;
  terminated_at?: string | null;
  created_by?: { type: string; id: string; name: string; email?: string };
  agent: SessionAgent;
  resources: SessionResource[];
  outcome_evaluations: SessionOutcomeEvaluation[];
  usage: { input_tokens?: number; output_tokens?: number };
  stats: { duration_seconds?: number };
}

export type EnvironmentSummary = EnvironmentConfig;

export interface PaginatedResponse<T> {
  data: T[];
  has_more?: boolean;
  next_page?: string | null;
  next_cursor?: string | null;
}

export interface StoredEvent {
  seq: number;
  type: string;
  data: SessionEvent;
  ts: number;
}

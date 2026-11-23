import type { Client } from "../client.js";
import type { AgentConfig, AgentDetail, AgentSummary, PaginatedResponse } from "../types.js";

export interface AgentPresentationInput {
  mode?: "auto" | "off";
  renderers?: Array<{ renderer: string; version: string }>;
}

export interface AgentExtensionsInput {
  aux_model?: AgentConfig["aux_model"];
  harness?: string;
  harness_config?: AgentConfig["harness_config"];
  runtime_binding?: AgentConfig["runtime_binding"];
  appendable_prompts?: string[];
}

interface AgentInput {
  visibility?: import("../types.js").ResourceVisibility;
  name: string;
  system?: string;
  tools?: AgentConfig["tools"];
  skills?: AgentConfig["skills"];
  mcp_servers?: AgentConfig["mcp_servers"];
  callable_agents?: AgentConfig["callable_agents"];
  multiagent?: { type: "coordinator"; agents: Array<string | { type: "agent"; id: string; version?: number }> } | null;
  harness?: string;
  enable_general_subagent?: boolean;
  notification_allowed_email_domains?: string[];
  /** @deprecated REST retains legacy bindings; delivery uses workspace transports. */
  notification_destinations?: AgentConfig["notification_destinations"];
  description?: string;
  metadata?: Record<string, unknown>;
  presentation?: AgentPresentationInput;
}

/** A local ACP Agent can omit the model when its runtime binding is supplied. */
export type CreateAgentInput = AgentInput & (
  | { model: AgentConfig["model"]; _oma?: AgentExtensionsInput }
  | { model?: AgentConfig["model"]; _oma: AgentExtensionsInput & { runtime_binding: NonNullable<AgentConfig["runtime_binding"]> } }
);

export interface UpdateAgentInput {
  name?: string;
  model?: AgentConfig["model"];
  system?: string | null;
  tools?: AgentConfig["tools"];
  skills?: AgentConfig["skills"] | null;
  mcp_servers?: AgentConfig["mcp_servers"] | null;
  callable_agents?: AgentConfig["callable_agents"] | null;
  multiagent?: AgentInput["multiagent"];
  harness?: string;
  enable_general_subagent?: boolean;
  notification_allowed_email_domains?: string[] | null;
  /** @deprecated REST retains legacy bindings; delivery uses workspace transports. */
  notification_destinations?: AgentConfig["notification_destinations"] | null;
  /** Current Agent version, used by REST to reject concurrent edits with 409. */
  version?: number;
  _oma?: {
    aux_model?: AgentConfig["aux_model"] | null;
    harness?: string;
    harness_config?: AgentConfig["harness_config"] | null;
    runtime_binding?: AgentConfig["runtime_binding"] | null;
    appendable_prompts?: string[] | null;
  };
  description?: string | null;
  metadata?: Record<string, unknown>;
  presentation?: AgentPresentationInput | null;
}

export interface ListAgentsOptions {
  /** @deprecated Use include_archived or status. Maps to include_archived. */
  archived?: boolean;
  include_archived?: boolean;
  status?: "active" | "archived" | "any";
  page?: string;
  q?: string;
  harness?: string;
  model?: string;
  order?: "asc" | "desc";
  created_after?: string;
  created_before?: string;
  limit?: number;
  cursor?: string;
}

export interface AgentMcpRequirementsOptions {
  version?: number;
  vault_ids?: string[];
}

export interface AgentMcpRequirement {
  host: string;
  sources: Array<{ agent_id: string; agent_name: string; server_name: string }>;
  requires_vault: boolean;
  covered: boolean;
}

export class AgentsResource {
  constructor(private readonly client: Client) {}

  async list(opts: ListAgentsOptions = {}): Promise<PaginatedResponse<AgentSummary>> {
    const { archived, ...query } = opts;
    return this.client.request<PaginatedResponse<AgentSummary>>(
      "GET",
      "/v1/agents",
      { query: { ...query, include_archived: query.include_archived ?? archived } },
    );
  }

  async get(agentId: string, opts: { version?: number } = {}): Promise<AgentDetail> {
    return this.client.request<AgentDetail>("GET", `/v1/agents/${encodeURIComponent(agentId)}`, { query: opts });
  }

  async mcpRequirements(agentId: string, opts: AgentMcpRequirementsOptions = {}): Promise<{ data: AgentMcpRequirement[] }> {
    const query = new URLSearchParams();
    if (opts.version !== undefined) query.set("version", String(opts.version));
    for (const id of opts.vault_ids ?? []) query.append("vault_id", id);
    const suffix = query.size ? `?${query}` : "";
    return this.client.request("GET", `/v1/agents/${encodeURIComponent(agentId)}/mcp-requirements${suffix}`);
  }

  async create(input: CreateAgentInput): Promise<AgentDetail> {
    return this.client.request<AgentDetail>("POST", "/v1/agents", { body: input });
  }

  async update(agentId: string, input: UpdateAgentInput): Promise<AgentDetail> {
    return this.client.request<AgentDetail>("PUT", `/v1/agents/${agentId}`, { body: input });
  }

  async archive(agentId: string): Promise<AgentDetail> {
    return this.client.request<AgentDetail>("POST", `/v1/agents/${agentId}/archive`);
  }

  async listVersions(agentId: string): Promise<{ data: AgentDetail[] }> {
    return this.client.request<{ data: AgentDetail[] }>("GET", `/v1/agents/${agentId}/versions`);
  }

  async retrieveVersion(agentId: string, version: number): Promise<AgentDetail> {
    return this.client.request<AgentDetail>("GET", `/v1/agents/${agentId}/versions/${version}`);
  }

  async delete(agentId: string): Promise<void> {
    await this.client.request("DELETE", `/v1/agents/${agentId}`);
  }
}

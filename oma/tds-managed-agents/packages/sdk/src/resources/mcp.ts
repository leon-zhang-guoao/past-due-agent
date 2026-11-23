import type { Client } from "../client.js";
import type { ResourceVisibility } from "../types.js";

/** Sanitized credential candidate; contains no token or outbound headers. */
export interface McpCredentialCandidate {
  vault_id: string;
  credential_id: string;
  display_name: string;
  auth_type: string;
  mcp_server_url: string | null;
  created_at: string | number | null;
  updated_at: string | number | null;
}

export interface ProbeMcpInput {
  url: string;
  type?: "http" | "sse";
  /** Optional caller-supplied token. Never returned by discovery. */
  token?: string;
  vault_id?: string;
  credential_id?: string;
}

export interface McpProbeResult {
  ok: boolean;
  message?: string;
  tools?: Array<{ name: string; description?: string; inputSchema?: unknown }>;
  suggested_transport?: "http" | "sse";
  auth?: {
    source: "none" | "direct_token" | "explicit_credential" | "auto_discovery";
    selected_credential?: McpCredentialCandidate;
    candidate_credentials?: McpCredentialCandidate[];
  };
}

export interface MatchMcpCredentialsResult {
  data: McpCredentialCandidate[];
  selected_credential: McpCredentialCandidate | null;
  message?: string;
}

/** Preflight uses the current principal's Vault permissions. */
export class McpResource {
  constructor(private readonly client: Client) {}

  /** Connectivity failures may return {ok:false} with HTTP 200. */
  async probe(input: ProbeMcpInput): Promise<McpProbeResult> {
    return this.client.request("POST", "/v1/mcp/probe", { body: input });
  }

  async matchCredentials(url: string): Promise<MatchMcpCredentialsResult> {
    return this.client.request("GET", "/v1/mcp/credentials/match", { query: { url } });
  }
}

export interface RegisteredMcpServer {
  id: string;
  name: string;
  url: string;
  type: "http" | "sse";
  description: string;
  systems: string[];
  data: string[];
  visibility: ResourceVisibility;
  owner_type: "user" | "api_key";
  owner_id: string;
}

export interface RegisterMcpServerInput {
  name: string;
  url: string;
  type: "http" | "sse";
  description?: string;
  systems?: string[];
  data?: string[];
  /** The registry defaults to workspace, unlike most resource create APIs. */
  visibility?: ResourceVisibility;
}

/** Workspace catalog; registration updates an existing URL owned by this principal
 * or managed by an admin. It does not connect an MCP server to an Agent. */
export class McpRegistryResource {
  constructor(private readonly client: Client) {}

  async list(): Promise<{ data: RegisteredMcpServer[] }> {
    return this.client.request("GET", "/v1/mcp-registry");
  }

  async register(input: RegisterMcpServerInput): Promise<RegisteredMcpServer> {
    return this.client.request("POST", "/v1/mcp-registry", { body: input });
  }

  async delete(registryId: string): Promise<{ ok: true }> {
    return this.client.request("DELETE", `/v1/mcp-registry/${encodeURIComponent(registryId)}`);
  }
}

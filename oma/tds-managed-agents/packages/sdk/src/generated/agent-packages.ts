// @generated — do not edit directly.
// Source: packages/agent-packages/src/types.ts

export type AgentModel = string | { id: string; speed?: string };

/**
 * A package is an authored, portable description. It intentionally contains
 * neither a Session environment nor a Vault/credential binding: those are
 * operational bindings made when work is started or scheduled.
 */
export interface AgentPackageInput {
  name: string;
  display_name: string;
  description?: string;
  /** Publication visibility selected by the package author; never a credential binding. */
  visibility?: "private" | "workspace";
  agents: AgentDefinition[];
  credential_requirements?: CredentialRequirement[];
}

export interface AgentDefinition {
  /** Stable, package-local key used by callable-agent edges. */
  key: string;
  name: string;
  model: AgentModel;
  system: string;
  harness?: string;
  /** Package-local references; resolved only when the package is published. */
  callable_agents?: string[];
  /** Workspace-bound references. An explicit empty list removes these bindings on edit. */
  callable_agent_versions?: CallableAgentHandoff[];
  /** OMA Skill references; the package carries references, never Skill files. */
  skills?: SkillReference[];
  mcp_servers?: McpServerBinding[];
  /** Portable tool and approval policy. Credentials remain deployment bindings. */
  tools?: unknown[];
  /** Portable response-presentation capability selection. */
  presentation?: {
    mode?: "auto" | "off";
    renderers?: Array<{ renderer: string; version: string }>;
  };
  /** A controlled, version-checked edit target for a single-Agent package. */
  update_target?: {
    agent_id: string;
    base_version: number;
  };
}

/** One handoff from a coordinator to a concrete published Agent version. */
export interface CallableAgentHandoff {
  agent_id: string;
  version: number;
  role: string;
  trigger: string;
  input: string;
  expected_output: string;
  on_failure: string;
}

/** A reference to an existing OMA Skill and, optionally, an immutable version. */
export interface SkillReference {
  skill_id: string;
  type?: string;
  version?: string;
}

export interface McpServerBinding {
  name: string;
  /** Remote transport type. Omit only for legacy packages, which default to HTTP. */
  type?: string;
  url: string;
  allowed_tools?: string[];
  denied_tools?: string[];
}

/** A capability request only; never a Vault id, credential id, or secret. */
export interface CredentialRequirement {
  key: string;
  description: string;
  required_scopes: string[];
}

export interface AgentPackageDraft extends AgentPackageInput {
  id: string;
  revision: number;
  status: "draft";
  created_at: string;
  updated_at: string;
}

/** Immutable record of a package revision installed as formal OMA Agents. */
export interface AgentPackagePublication {
  id: string;
  package_id: string;
  revision: number;
  status: "published";
  created_at: string;
  created_by?: { type: "user" | "api_key" | "app"; id: string };
  agents: Array<{
    key: string;
    agent_id: string;
    name: string;
    version: number;
  }>;
}

export interface CreatePackageDraftOptions {
  idFactory?: () => string;
  now?: () => string;
}

export interface PackageValidationIssue {
  code: "unknown_agent_key" | "invalid_skill_reference" | "secret_field" | "unsupported_field";
  path: string;
  message: string;
}

export type PackageValidationResult =
  | { valid: true; issues: [] }
  | { valid: false; issues: PackageValidationIssue[] };

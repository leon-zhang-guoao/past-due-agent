/**
 * Console-side Agent record. Wider than `@open-managed-agents/api-types`'
 * `AgentConfig` (the wire-format) — adds the runtime metadata the list
 * and detail endpoints return on top of the config (`version`,
 * `created_at`, `archived_at`) plus the `_oma` console extension.
 *
 * Lifted out of AgentDetail.tsx + AgentsList.tsx where two copies had
 * drifted (AgentDetail had `tools`, AgentsList had `_oma`; both had the
 * common metadata fields).
 */
import type { ResourceAccessFields } from "../hooks/useResourcePermissions";
export interface AgentRecord extends ResourceAccessFields {
  id: string;
  name: string;
  model: string | { id: string; speed?: string };
  /** Present in the canonical API shape; Console responses also expose this
   * through `_oma.harness` for backwards compatibility. */
  harness?: string;
  system?: string;
  version: number;
  description?: string;
  tools?: unknown[];
  notification_allowed_email_domains?: string[];
  skills?: unknown[];
  mcp_servers?: unknown[];
  /** Canonical roster returned by the API alongside the Console's legacy
   * multiagent projection. */
  callable_agents?: Array<{ type: "agent"; id: string; version?: number }>;
  /** Arbitrary, versioned Agent configuration metadata. */
  metadata?: Record<string, unknown>;
  /** Enables the OMA general-purpose subagent where the selected harness
   * supports it. */
  enable_general_subagent?: boolean;
  multiagent?: {
    type: "coordinator";
    agents: Array<{ type: "agent"; id: string; version: number }>;
  } | null;
  /** Optional Agent-side allowlist for independently published response renderers. */
  presentation?: {
    mode?: "auto" | "off";
    renderers?: Array<{ renderer: string; version: string }>;
    /** Legacy field retained when reading older Agent versions. */
    capabilities?: Array<{ renderer: string; version: string }>;
  };
  created_at: string;
  updated_at?: string;
  archived_at?: string;
  created_by?:
    | { type: "user"; id: string; name?: string | null; email?: string | null }
    | { type: "api_key"; id: string; name: string }
    | { type: "app"; id: string; name?: string | null };
  /** Console-only enrichment from the OMA control plane: scratch/aux model
   *  selection, harness binding, appendable prompt presets. Not on the
   *  wire-format AgentConfig (those fields live in OMA-private storage). */
  _oma?: {
    aux_model?: { id: string; speed?: string };
    harness?: string;
    harness_config?: Record<string, { tools?: Record<string, boolean> }>;
    runtime_binding?: { runtime_id: string; acp_agent_id: string };
    appendable_prompts?: string[];
  };
}

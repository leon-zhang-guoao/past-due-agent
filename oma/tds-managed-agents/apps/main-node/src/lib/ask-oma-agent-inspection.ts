import type { AgentConfig } from "@open-managed-agents/shared";

export interface AskOmaAgentInspectionEvidence {
  schema_version: "oma.ask_oma_agent_inspection.v1";
  agent: {
    id: string;
    name: string;
    version: number;
    description: string | null;
    model: string;
    harness: string | null;
    system: string | null;
    tools: Array<Record<string, unknown>>;
    skills: Array<Record<string, unknown>>;
    mcp_servers: Array<Record<string, unknown>>;
    callable_agents: Array<Record<string, unknown>>;
    presentation: Record<string, unknown> | null;
  };
  limitations: string[];
}

/**
 * Make the exact, intentionally small configuration view that an internal Ask
 * OMA inspection session may see.  Do not pass an AgentConfig through: it may
 * contain direct legacy MCP tokens, stdio environment values, or arbitrary
 * metadata supplied by the user.
 */
export function buildAskOmaAgentInspectionEvidence(agent: AgentConfig): AskOmaAgentInspectionEvidence {
  return {
    schema_version: "oma.ask_oma_agent_inspection.v1",
    agent: {
      id: agent.id,
      name: agent.name,
      version: agent.version,
      description: agent.description ?? null,
      model: modelId(agent.model),
      harness: agent.harness ?? null,
      // The instruction is part of the readable Agent configuration. Keep a
      // bounded copy so a malformed prompt cannot consume the whole context.
      system: bounded(agent.system ?? null, 20_000),
      tools: (agent.tools ?? []).map(summarizeTool),
      skills: (agent.skills ?? []).map(summarizeSkill),
      mcp_servers: (agent.mcp_servers ?? []).map(summarizeMcpServer),
      callable_agents: (agent.callable_agents ?? []).map((entry) => ({
        type: entry.type,
        id: entry.id,
        ...(entry.version !== undefined ? { version: entry.version } : {}),
      })),
      presentation: agent.presentation
        ? {
            mode: agent.presentation.mode ?? null,
            renderers: (agent.presentation.renderers ?? agent.presentation.capabilities ?? []).map((renderer) => ({
              renderer: renderer.renderer,
              version: renderer.version,
            })),
          }
        : null,
    },
    limitations: [
      "This is a sanitized, read-only Agent configuration summary.",
      "Vault credentials, authentication tokens, MCP authorization values, stdio environment variables, arbitrary metadata, and runtime secrets are excluded.",
      "This inspection does not establish whether external MCP servers, skills, models, or environments are currently reachable.",
    ],
  };
}

function modelId(model: AgentConfig["model"]): string {
  return typeof model === "string" ? model : model?.id ?? "";
}

function bounded(value: string | null, max: number): string | null {
  if (value === null || value.length <= max) return value;
  return `${value.slice(0, max)}\n\n[truncated ${value.length - max} characters]`;
}

function summarizeTool(tool: unknown): Record<string, unknown> {
  if (!tool || typeof tool !== "object" || Array.isArray(tool)) return { type: "unknown" };
  const value = tool as Record<string, unknown>;
  const result: Record<string, unknown> = {
    type: typeof value.type === "string" ? value.type : "unknown",
  };
  for (const key of ["name", "description", "enabled", "default_config", "configs", "permission_policy"] as const) {
    if (value[key] !== undefined) result[key] = value[key];
  }
  return result;
}

function summarizeSkill(skill: unknown): Record<string, unknown> {
  if (!skill || typeof skill !== "object" || Array.isArray(skill)) return { type: "unknown" };
  const value = skill as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of ["type", "skill_id", "version"] as const) {
    if (value[key] !== undefined) result[key] = value[key];
  }
  return result;
}

function summarizeMcpServer(server: unknown): Record<string, unknown> {
  if (!server || typeof server !== "object" || Array.isArray(server)) return { type: "unknown" };
  const value = server as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of ["name", "type", "url", "allowed_tools", "denied_tools"] as const) {
    if (value[key] !== undefined) result[key] = value[key];
  }
  if (value.authorization_token !== undefined) result.has_authorization_token = true;
  if (value.stdio && typeof value.stdio === "object") {
    const stdio = value.stdio as Record<string, unknown>;
    result.stdio = {
      ...(typeof stdio.command === "string" ? { command: stdio.command } : {}),
      ...(Array.isArray(stdio.args) ? { args: stdio.args } : {}),
      ...(stdio.env && typeof stdio.env === "object" ? { has_environment: true } : {}),
    };
  }
  return result;
}

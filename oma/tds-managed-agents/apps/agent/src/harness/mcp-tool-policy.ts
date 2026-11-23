import type { AgentConfig } from "@open-managed-agents/api-types";

export type McpRemoteToolPolicy = Pick<
  NonNullable<AgentConfig["mcp_servers"]>[number],
  "allowed_tools" | "denied_tools"
>;

/**
 * Select the remote tools an MCP server is allowed to register with the harness.
 * An absent policy preserves the historical register-everything behavior.
 */
export function selectMcpRemoteTools<T>(
  policy: McpRemoteToolPolicy,
  remoteTools: Record<string, T>,
): Record<string, T> {
  if (!policy.allowed_tools && !policy.denied_tools) return remoteTools;
  const allowed = policy.allowed_tools ? new Set(policy.allowed_tools) : null;
  const denied = new Set(policy.denied_tools ?? []);
  return Object.fromEntries(
    Object.entries(remoteTools).filter(([toolName]) =>
      (allowed === null || allowed.has(toolName)) && !denied.has(toolName)
    ),
  ) as Record<string, T>;
}

/**
 * Gemini validates the map key the AI SDK uses as the function declaration
 * name. MCP server names are user-controlled (for example "Pathom Dev"), so
 * expose a portable ASCII alias to the model while the tool closure retains
 * the original MCP server/tool names for transport and execution.
 */
export function toMcpModelToolName(serverName: string, toolName: string): string {
  const server = normalizeFunctionPart(serverName);
  const tool = normalizeFunctionPart(toolName);
  // `mcp__` guarantees an alphabetic first character. Bound each segment so
  // the complete function name stays inside Gemini's 128-character limit.
  return `mcp__${server.slice(0, 56)}__${tool.slice(0, 56)}`;
}

function normalizeFunctionPart(value: string): string {
  const normalized = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_.:-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized || "tool";
}

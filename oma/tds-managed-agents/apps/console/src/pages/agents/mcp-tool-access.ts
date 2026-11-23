import type { AgentConfig } from "@open-managed-agents/api-types";

export type McpServerConfig = NonNullable<AgentConfig["mcp_servers"]>[number];
export type McpToolAccessMode = "all" | "allow" | "deny";

function uniqueToolNames(names: readonly string[]): string[] {
  return Array.from(new Set(names.map((name) => name.trim()).filter(Boolean)));
}

export function getMcpToolAccessMode(server: McpServerConfig): McpToolAccessMode {
  if (server.allowed_tools !== undefined) return "allow";
  if (server.denied_tools !== undefined) return "deny";
  return "all";
}

export function getMcpToolNames(server: McpServerConfig): string[] {
  const mode = getMcpToolAccessMode(server);
  if (mode === "allow") {
    const denied = new Set(server.denied_tools ?? []);
    return uniqueToolNames(server.allowed_tools ?? []).filter((name) => !denied.has(name));
  }
  return mode === "deny" ? uniqueToolNames(server.denied_tools ?? []) : [];
}

export function setMcpToolAccessMode(
  server: McpServerConfig,
  mode: McpToolAccessMode,
): McpServerConfig {
  const { allowed_tools: _allowed, denied_tools: _denied, ...base } = server;
  if (mode === "allow") {
    return {
      ...base,
      allowed_tools: getMcpToolAccessMode(server) === "allow" ? getMcpToolNames(server) : [],
    };
  }
  if (mode === "deny") {
    return {
      ...base,
      denied_tools: getMcpToolAccessMode(server) === "deny" ? getMcpToolNames(server) : [],
    };
  }
  return base;
}

export function setMcpToolSelected(
  server: McpServerConfig,
  mode: Exclude<McpToolAccessMode, "all">,
  toolName: string,
  selected: boolean,
): McpServerConfig {
  const names = new Set(
    uniqueToolNames(mode === "allow" ? server.allowed_tools ?? [] : server.denied_tools ?? []),
  );
  if (selected) names.add(toolName);
  else names.delete(toolName);
  return mode === "allow"
    ? { ...server, allowed_tools: uniqueToolNames([...names]) }
    : { ...server, denied_tools: uniqueToolNames([...names]) };
}

export function setMcpAllowedToolSelected(
  server: McpServerConfig,
  toolName: string,
  selected: boolean,
): McpServerConfig {
  const withAllowSelection = setMcpToolSelected(server, "allow", toolName, selected);
  return selected
    ? setMcpToolSelected(withAllowSelection, "deny", toolName, false)
    : withAllowSelection;
}

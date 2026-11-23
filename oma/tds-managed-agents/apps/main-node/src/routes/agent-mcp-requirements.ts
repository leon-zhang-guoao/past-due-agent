import { Hono } from "hono";
import { nodeCallableAgentVersion, resolveNodeCallableAgent, type CallableAgentLookup } from "../lib/node-callable-agent.js";
import type { AgentConfig, CredentialConfig } from "@open-managed-agents/shared";
import { canonicalizeMcpServerUrl } from "../lib/mcp-credentials.js";
import { paperlessMcpConnectionId } from "../lib/paperless-mcp.js";

type CredentialLookup = {
  listByVaults(input: { tenantId: string; vaultIds: string[] }): Promise<Array<{
    vault_id: string;
    credentials: Array<{ archived_at?: string | null; auth?: CredentialConfig["auth"] }>;
  }>>;
};

type Variables = { tenant_id: string };

type McpSource = { agent_id: string; agent_name: string; server_name: string };
type McpRequirement = {
  key: string;
  host: string;
  sources: McpSource[];
  requires_vault: boolean;
};

const MAX_AGENT_GRAPH_SIZE = 100;

/**
 * Resolves the MCP topology that can be reached through callable agents. The
 * resolver uses the same concrete callable Agent versions as the Node executor.
 * Legacy references resolve to the current version, including old v1 placeholders.
 */
export async function resolveAgentMcpRequirements(
  root: AgentConfig,
  agents: CallableAgentLookup,
  tenantId: string,
): Promise<McpRequirement[]> {
  const byEndpoint = new Map<string, McpRequirement>();
  const seen = new Set<string>();
  const pending: AgentConfig[] = [root];
  while (pending.length > 0 && seen.size < MAX_AGENT_GRAPH_SIZE) {
    const agent = pending.shift()!;
    const agentVersion = JSON.stringify([agent.id, agent.version]);
    if (seen.has(agentVersion)) continue;
    seen.add(agentVersion);
    for (const server of agent.mcp_servers ?? []) {
      if (!server.url) continue;
      const key = canonicalizeMcpServerUrl(server.url);
      if (!key) continue;
      let host: string;
      try { host = new URL(key).hostname; } catch { continue; }
      const source = { agent_id: agent.id, agent_name: agent.name, server_name: server.name };
      const internalPaperless = !!paperlessMcpConnectionId(server.url);
      const existing = byEndpoint.get(key);
      if (existing) {
        existing.sources.push(source);
        // A direct token on one Agent does not authenticate another Agent's
        // server entry for the same endpoint. Prompt for a Vault whenever any
        // caller in the topology relies on Session credential injection.
        existing.requires_vault ||= !server.authorization_token && !internalPaperless;
      } else {
        byEndpoint.set(key, { key, host, sources: [source], requires_vault: !server.authorization_token && !internalPaperless });
      }
    }
    for (const callable of agent.callable_agents ?? []) {
      const version = nodeCallableAgentVersion(agent, callable.id);
      const child = await resolveNodeCallableAgent(agents, tenantId, callable.id, version);
      if (child) pending.push(child);
    }
  }
  return [...byEndpoint.values()];
}

async function coveredMcpEndpoints(
  tenantId: string,
  vaultIds: string[],
  credentials: CredentialLookup,
): Promise<Set<string>> {
  if (vaultIds.length === 0) return new Set();
  const groups = await credentials.listByVaults({ tenantId, vaultIds });
  const covered = new Set<string>();
  for (const group of groups) for (const credential of group.credentials) {
    if (credential.archived_at) continue;
    const url = credential.auth?.mcp_server_url;
    const key = typeof url === "string" ? canonicalizeMcpServerUrl(url) : null;
    if (key) covered.add(key);
  }
  return covered;
}

/** Safe Session-creation preflight: no credential ids, values, or Vault-to-
 * endpoint mapping are returned. Members learn only whether their selected
 * Vault set covers each declared MCP endpoint. */
export function buildAgentMcpRequirementsRoutes(deps: {
  agents: CallableAgentLookup;
  credentials: CredentialLookup;
}) {
  const app = new Hono<{ Variables: Variables }>();
  app.get("/:id/mcp-requirements", async (c) => {
    const tenantId = c.get("tenant_id");
    let root = await deps.agents.get({ tenantId, agentId: c.req.param("id") });
    const requested = c.req.query("version");
    if (requested !== undefined && root) {
      const version = Number(requested);
      if (!Number.isInteger(version) || version < 1) return c.json({ error: "Agent version not found" }, 404);
      if (version !== root.version) root = (await deps.agents.getVersion?.({ tenantId, agentId: root.id, version }))?.snapshot ?? null;
    }
    if (!root) return c.json({ error: "Agent not found" }, 404);
    const vaultIds = [...new Set((c.req.queries("vault_id") ?? []).filter((id) => id.length > 0))];
    const [requirements, covered] = await Promise.all([
      resolveAgentMcpRequirements(root, deps.agents, tenantId),
      coveredMcpEndpoints(tenantId, vaultIds, deps.credentials),
    ]);
    return c.json({ data: requirements.map((requirement) => ({
      host: requirement.host,
      sources: requirement.sources,
      requires_vault: requirement.requires_vault,
      covered: !requirement.requires_vault || covered.has(requirement.key),
    })) });
  });
  return app;
}

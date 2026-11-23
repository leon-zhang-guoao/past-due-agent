import { describe, expect, it } from "vitest";
import type { AgentConfig } from "@open-managed-agents/shared";
import { buildAgentMcpRequirementsRoutes, resolveAgentMcpRequirements } from "../../apps/main-node/src/routes/agent-mcp-requirements";

const child = (id: string, name: string, url: string): AgentConfig => ({
  id, name, model: "test", system: "", tools: [], version: 1,
  created_at: "2026-01-01T00:00:00.000Z",
  mcp_servers: [{ name: `${id}-mcp`, type: "http", url }],
});

describe("resolveAgentMcpRequirements", () => {
  it("collects and attributes MCP endpoints from callable agents", async () => {
    const order = child("agent-order", "Order tracking", "http://orders.test/mcp");
    const pastDue = child("agent-past-due", "Past Due analysis", "http://past-due.test/mcp");
    const root: AgentConfig = {
      id: "agent-root", name: "Supervisor", model: "test", system: "", tools: [], version: 1,
      created_at: "2026-01-01T00:00:00.000Z",
      callable_agents: [{ type: "agent", id: order.id }, { type: "agent", id: pastDue.id }],
    };
    const agents = new Map([[order.id, order], [pastDue.id, pastDue]]);

    const requirements = await resolveAgentMcpRequirements(root, {
      get: async ({ agentId }) => agents.get(agentId) ?? null,
    }, "tenant-test");

    expect(requirements).toMatchObject([
      { host: "orders.test", sources: [{ agent_id: order.id, agent_name: order.name }] },
      { host: "past-due.test", sources: [{ agent_id: pastDue.id, agent_name: pastDue.name }] },
    ]);
  });

  it("terminates cyclic callable-agent graphs", async () => {
    const root: AgentConfig = {
      ...child("agent-root", "Root", "http://root.test/mcp"),
      callable_agents: [{ type: "agent", id: "agent-child" }],
    };
    const nested: AgentConfig = {
      ...child("agent-child", "Child", "http://child.test/mcp"),
      callable_agents: [{ type: "agent", id: root.id }],
    };
    const agents = new Map([[root.id, root], [nested.id, nested]]);

    await expect(resolveAgentMcpRequirements(root, {
      get: async ({ agentId }) => agents.get(agentId) ?? null,
    }, "tenant-test")).resolves.toHaveLength(2);
  });

  it("returns coverage without disclosing Vault credential identity", async () => {
    const nested = child("agent-child", "Order tracking", "http://orders.test/mcp");
    const root: AgentConfig = {
      id: "agent-root", name: "Supervisor", model: "test", system: "", tools: [], version: 1,
      created_at: "2026-01-01T00:00:00.000Z",
      callable_agents: [{ type: "agent", id: nested.id }],
    };
    const agents = new Map([[root.id, root], [nested.id, nested]]);
    const app = buildAgentMcpRequirementsRoutes({
      agents: { get: async ({ agentId }) => agents.get(agentId) ?? null },
      credentials: { listByVaults: async () => [{ vault_id: "vault-secret", credentials: [{
        id: "credential-secret", auth: { type: "static_bearer", token: "secret", mcp_server_url: "http://orders.test/mcp" },
      }] }] },
    });
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-test"); await next(); });

    const response = await app.request("/agent-root/mcp-requirements?vault_id=vault-secret");
    expect(await response.json()).toEqual({ data: [{
      host: "orders.test", requires_vault: true, covered: true,
      sources: [{ agent_id: nested.id, agent_name: nested.name, server_name: "agent-child-mcp" }],
    }] });
  });
});

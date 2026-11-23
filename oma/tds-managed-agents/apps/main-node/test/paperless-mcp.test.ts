import { describe, expect, it, vi } from "vitest";
import { createInMemorySessionService } from "../../../packages/sessions-store/src/test-fakes.js";
import type { AgentConfig } from "@open-managed-agents/shared";
import { createNodeMcpBinding } from "../src/lib/node-mcp-binding.js";
import { PaperlessDocumentService } from "../src/lib/paperless-document.js";
import { Hono } from "hono";
import { buildMcpRegistryRoutes } from "../src/routes/mcp-registry.js";
import { MCP_REGISTRY } from "@open-managed-agents/integrations-core/mcp-registry";

const url = "https://paperless.oma.internal/connection-a/mcp";
const owner = { type: "user" as const, id: "alice" };
const agent = (policy?: { allowed_tools?: string[]; denied_tools?: string[] }): AgentConfig => ({
  id: "agent-a", name: "Paperless Agent", model: "claude-sonnet-4-6", system: "", tools: [],
  created_by: owner, mcp_servers: [{ name: "paperless", type: "http", url, ...policy }],
});

async function fixture(policy?: { allowed_tools?: string[]; denied_tools?: string[] }) {
  const { service: sessions } = createInMemorySessionService();
  const { session } = await sessions.create({ tenantId: "tenant-a", agentId: "agent-a", environmentId: "env-a",
    title: "Paperless", agentSnapshot: agent(policy), createdBy: owner });
  let enabled = true;
  let credential = "test-secret";
  let available = true;
  const paperlessFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(new Headers(init?.headers).get("authorization")).toBe("Token test-secret");
    if (!available) throw new Error("unavailable");
    const path = new URL(String(input)).pathname;
    const body = path === "/api/documents/" ? { results: [{ id: 7, title: "Budget", content: "PRIVATE DOCUMENT BODY", versions: [{ id: 12, checksum: "secret" }] }] }
      : { id: 7, title: "Budget", content: "PRIVATE DOCUMENT BODY", versions: [{ id: 12, checksum: "secret" }] };
    return Response.json(body, { headers: { "x-api-version": "10" } });
  });
  const paperlessService = new PaperlessDocumentService({
    connections: { get: async (tenant: string, id: string) => tenant === "tenant-a" && id === "connection-a" ? {
      id, url: "https://paperless.test", enabled, vault_id: "vault-a", credential_id: "cred-a",
      health: { api_version: 10, documents: true }, allowed_principals: [owner],
    } : null } as never,
    vaults: { list: async () => [{ id: "vault-a" }] } as never,
    credentials: { get: async () => credential ? { auth: { type: "static_bearer", token: credential } } : null } as never,
    allowedOrigins: ["https://paperless.test"], fetcher: paperlessFetch as typeof fetch,
  });
  const upstream = vi.fn();
  const binding = (executingAgent?: AgentConfig) => createNodeMcpBinding({ sessions, credentials: { listByVaults: async () => [] } as never,
    paperlessService, executingAgent, fetchImpl: upstream });
  const request = (method: string, params?: unknown, opts?: { tenant?: string; server?: string; executingAgent?: AgentConfig }) =>
    binding(opts?.executingAgent).fetch(new Request(url, { method: "POST", headers: { "content-type": "application/json",
      "x-oma-tenant": opts?.tenant ?? "tenant-a", "x-oma-session": session.id, "x-oma-mcp-server": opts?.server ?? "paperless" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }));
  return { request, binding, session, paperlessFetch, upstream, disable: () => { enabled = false; },
    revoke: () => { credential = ""; }, unavailable: () => { available = false; } };
}

describe("Paperless MCP through the Agent binding", () => {
  it("shows a wired Paperless connection alongside existing custom entries without changing built-in Airtable or Notion", async () => {
    const app = new Hono<{ Variables: { tenant_id: string; auth_actor: typeof owner } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-a"); c.set("auth_actor", owner); await next(); });
    app.route("/v1/mcp-registry", buildMcpRegistryRoutes({
      store: { list: async () => [{ id: "mcp-custom", name: "Custom", url: "https://custom.test/mcp" }], getByUrl: async () => null } as never,
      context: async () => ({ role: "member" }),
      managedEntries: async () => [{ id: "mcp_connection-a", name: "Paperless: Finance", url, type: "http", description: "Authorized metadata",
        systems: ["Paperless"], data: ["Document metadata"], visibility: "private", owner_type: owner.type, owner_id: owner.id }],
    }));
    const list = await app.request("/v1/mcp-registry");
    expect((await list.json() as any).data.map((entry: { name: string }) => entry.name)).toEqual(["Custom", "Paperless: Finance"]);
    const spoof = await app.request("/v1/mcp-registry", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Fake", url, type: "http" }) });
    expect(spoof.status).toBe(409);
    expect(MCP_REGISTRY.find((entry) => entry.id === "airtable")?.name).toBe("Airtable");
    expect(MCP_REGISTRY.find((entry) => entry.id === "notion")?.name).toBe("Notion");
  });

  it("supports MCP SDK discovery through the same binding the Agent runtime uses", async () => {
    const f = await fixture({ allowed_tools: ["search_documents"] });
    const { createMCPClient } = await import("@ai-sdk/mcp");
    const client = await createMCPClient({ transport: { type: "http", url, fetch: (input, init) => {
      const request = new Request(input, init);
      request.headers.set("x-oma-tenant", "tenant-a");
      request.headers.set("x-oma-session", f.session.id);
      request.headers.set("x-oma-mcp-server", "paperless");
      return f.binding().fetch(request);
    } } });
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["search_documents"]);
    } finally { await client.close(); }
  });

  it("discovers narrow tools and calls search and metadata without returning document body or credentials", async () => {
    const f = await fixture();
    const listed = await f.request("tools/list");
    expect((await listed.json() as any).result.tools.map((tool: { name: string }) => tool.name))
      .toEqual(["search_documents", "get_document_metadata"]);
    const search = await f.request("tools/call", { name: "search_documents", arguments: { query: "budget" } });
    const result = (await search.json() as any).result.content[0].text as string;
    expect(result).toContain("Budget");
    expect(result).toContain('"id":7');
    expect(result).not.toContain("PRIVATE DOCUMENT BODY");
    expect(result).not.toContain("test-secret");
    expect(result).not.toContain("checksum");
    const metadata = await f.request("tools/call", { name: "get_document_metadata", arguments: { document_id: 7 } });
    expect(await metadata.text()).toContain("Budget");
    expect(f.paperlessFetch).toHaveBeenCalledTimes(2);
    expect(f.upstream).not.toHaveBeenCalled();
  });

  it("enforces tool policy for the executing delegated Agent", async () => {
    const f = await fixture();
    const callable = { ...agent({ allowed_tools: ["search_documents"], denied_tools: ["get_document_metadata"] }), id: "callable" };
    const listed = await f.request("tools/list", undefined, { executingAgent: callable });
    expect((await listed.json() as any).result.tools.map((tool: { name: string }) => tool.name)).toEqual(["search_documents"]);
    const rejected = await f.request("tools/call", { name: "get_document_metadata", arguments: { document_id: 7 } }, { executingAgent: callable });
    expect((await rejected.json() as any).error.message).toContain("not allowed");
    const noBinding = await f.request("tools/list", undefined, { executingAgent: { ...callable, mcp_servers: [] } });
    expect(noBinding.status).toBe(403);
  });

  it("fails closed for wrong tenant, disabled connection, revoked credential, unavailable source and unknown tool", async () => {
    const f = await fixture();
    expect((await f.request("tools/list", undefined, { tenant: "tenant-b" })).status).toBe(403);
    const unknown = await f.request("tools/call", { name: "download_document", arguments: { document_id: 7 } });
    expect((await unknown.json() as any).error.message).toContain("Unknown MCP tool");
    f.disable();
    expect((await (await f.request("tools/list")).json() as any).error.message).toContain("not authorized");
    const g = await fixture();
    g.revoke();
    expect((await (await g.request("tools/list")).json() as any).error.message).toContain("credential unavailable");
    const h = await fixture();
    h.unavailable();
    expect((await (await h.request("tools/call", { name: "search_documents", arguments: { query: "budget" } })).json() as any).error.message).toContain("unavailable");
  });
});

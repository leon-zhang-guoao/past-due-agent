import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { createMCPClient } from "@ai-sdk/mcp";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createInMemorySessionService } from "../../../packages/sessions-store/src/test-fakes.js";
import { createNodeMcpBinding } from "../src/lib/node-mcp-binding.js";
import { PaperlessDocumentService } from "../src/lib/paperless-document.js";
import { buildNodeMcpProxyRoutes } from "../src/routes/mcp-proxy.js";

const tokenFile = process.env.OMA_PAPERLESS_TEST_TOKEN_FILE;

describe.skipIf(!tokenFile)("isolated Paperless MCP runtime", () => {
  it("discovers through real Node HTTP proxy and calls Paperless 3.4.1 without transporting bytes", async () => {
    // The fixture token is read only by this local test process. Never echo it.
    const token = readFileSync(tokenFile!, "utf8").trim();
    const actor = { type: "user" as const, id: "paperless-test-owner" };
    const { service: sessions } = createInMemorySessionService();
    const { session } = await sessions.create({ tenantId: "paperless-test", agentId: "paperless-agent", environmentId: "test-env",
      title: "MCP live", createdBy: actor, agentSnapshot: { id: "paperless-agent", name: "Paperless", model: "test", system: "", tools: [],
        created_by: actor, mcp_servers: [{ name: "paperless", type: "http", url: "https://paperless.oma.internal/live/mcp" }] } });
    const service = new PaperlessDocumentService({
      connections: { get: async (tenant: string, id: string) => tenant === "paperless-test" && id === "live" ? {
        id, url: "http://127.0.0.1:18000", enabled: true, vault_id: "test-vault", credential_id: "test-credential",
        health: { api_version: 10, documents: true }, allowed_principals: [actor],
      } : null } as never,
      credentials: { get: async () => ({ auth: { type: "static_bearer", token } }) } as never,
      vaults: { list: async () => [{ id: "test-vault" }] } as never,
      allowedOrigins: ["http://127.0.0.1:18000"],
    });
    const app = new Hono<{ Variables: { tenant_id: string; auth_actor: typeof actor } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "paperless-test"); c.set("auth_actor", actor); await next(); });
    app.route("/v1/mcp-proxy", buildNodeMcpProxyRoutes({
      binding: createNodeMcpBinding({ sessions, credentials: { listByVaults: async () => [] } as never, paperlessService: service }),
      authorizeSession: async ({ sessionId, actor: caller }) => sessionId === session.id && caller?.id === actor.id,
    }));
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    try {
      if (!server.listening) await new Promise<void>((resolve) => server.once("listening", () => resolve()));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Node HTTP server did not bind");
      const proxyUrl = `http://127.0.0.1:${address.port}/v1/mcp-proxy/${session.id}/paperless`;
      const client = await createMCPClient({ transport: { type: "http", url: proxyUrl } });
      try {
        expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["search_documents", "get_document_metadata"]);
      } finally { await client.close(); }
      const metadata = await fetch(proxyUrl, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_document_metadata", arguments: { document_id: 2 } } }) });
      const payload = await metadata.json() as { result: { content: Array<{ text: string }> } };
      const document = JSON.parse(payload.result.content[0]!.text) as Record<string, unknown>;
      expect(document.id).toBe(2);
      expect(document).not.toHaveProperty("content");
      expect(JSON.stringify(payload)).not.toContain(token);
      const search = await fetch(proxyUrl, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_documents", arguments: { query: "sample" } } }) });
      expect((await search.json() as any).result.content).toBeDefined();

      const delegated = createNodeMcpBinding({ sessions, credentials: { listByVaults: async () => [] } as never,
        paperlessService: service, executingAgent: { id: "delegated", name: "Delegated", model: "test", system: "", tools: [],
          created_by: actor, mcp_servers: [{ name: "paperless", type: "http", url: "https://paperless.oma.internal/live/mcp",
            allowed_tools: ["search_documents"], denied_tools: ["get_document_metadata"] }] } });
      const delegatedFetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        request.headers.set("x-oma-tenant", "paperless-test");
        request.headers.set("x-oma-session", session.id);
        request.headers.set("x-oma-mcp-server", "paperless");
        return delegated.fetch(request);
      };
      const delegatedClient = await createMCPClient({ transport: { type: "http", url: "https://paperless.oma.internal/live/mcp", fetch: delegatedFetch } });
      try { expect((await delegatedClient.listTools()).tools.map((tool) => tool.name)).toEqual(["search_documents"]); }
      finally { await delegatedClient.close(); }
      const denied = await delegatedFetch("https://paperless.oma.internal/live/mcp", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_document_metadata", arguments: { document_id: 2 } } }) });
      expect((await denied.json() as any).error.message).toContain("not allowed");
      const unapprovedDelegate = createNodeMcpBinding({ sessions, credentials: { listByVaults: async () => [] } as never,
        paperlessService: service, executingAgent: { id: "foreign-delegate", name: "Foreign", model: "test", system: "", tools: [],
          created_by: { type: "user", id: "other" }, mcp_servers: [{ name: "paperless", type: "http", url: "https://paperless.oma.internal/live/mcp" }] } });
      const unauthorized = await unapprovedDelegate.fetch(new Request("https://paperless.oma.internal/live/mcp", { method: "POST",
        headers: { "content-type": "application/json", "x-oma-tenant": "paperless-test", "x-oma-session": session.id, "x-oma-mcp-server": "paperless" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }) }));
      expect((await unauthorized.json() as any).error.message).toContain("not authorized");
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
});

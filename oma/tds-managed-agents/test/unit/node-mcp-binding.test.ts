import { describe, expect, it, vi } from "vitest";
import { createInMemorySessionService } from "../../packages/sessions-store/src/test-fakes";
import { createInMemoryCredentialService } from "../../packages/credentials-store/src/test-fakes";
import type { AgentConfig } from "@open-managed-agents/shared";
import { createNodeMcpBinding } from "../../apps/main-node/src/lib/node-mcp-binding";

const TENANT = "tn_node_mcp";

const AGENT_SNAPSHOT: AgentConfig = {
  id: "agent-mcp",
  name: "MCP Agent",
  model: "claude-sonnet-4-5",
  system: "helpful",
  tools: [],
  version: 1,
  created_at: "2026-01-01T00:00:00.000Z",
  mcp_servers: [{ name: "open-atlas", type: "url", url: "http://atlas.test/mcp/" }],
};

describe("createNodeMcpBinding", () => {
  it("injects the selected session vault bearer into MCP requests", async () => {
    const { service: sessions } = createInMemorySessionService();
    const { service: credentials } = createInMemoryCredentialService();
    const vaultId = "vault-open-atlas";

    const { session } = await sessions.create({
      tenantId: TENANT,
      agentId: AGENT_SNAPSHOT.id,
      environmentId: "env-test",
      title: "mcp test",
      vaultIds: [vaultId],
      agentSnapshot: AGENT_SNAPSHOT,
    });
    await credentials.create({
      tenantId: TENANT,
      vaultId,
      displayName: "Open Atlas Token",
      auth: {
        type: "static_bearer",
        token: "open-atlas-token",
        mcp_server_url: "http://atlas.test/mcp",
      },
    });

    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(_url).toBe("http://atlas.test/mcp/messages?session=abc");
      expect(init?.headers).toBeInstanceOf(Headers);
      const headers = init?.headers as Headers;
      expect(headers.get("authorization")).toBe("Bearer open-atlas-token");
      expect(headers.get("x-oma-tenant")).toBeNull();
      expect(headers.get("x-oma-session")).toBeNull();
      expect(headers.get("x-oma-mcp-server")).toBeNull();
      return new Response("ok", { status: 200 });
    });

    const binding = createNodeMcpBinding({ sessions, credentials, fetchImpl });
    const res = await binding.fetch(
      new Request("http://atlas.test/mcp/messages?session=abc", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oma-tenant": TENANT,
          "x-oma-session": session.id,
          "x-oma-mcp-server": "open-atlas",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );

    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(res.status).toBe(200);
  });

  it("uses a callable agent's MCP policy with the parent session's vaults", async () => {
    const { service: sessions } = createInMemorySessionService();
    const { service: credentials } = createInMemoryCredentialService();
    const vaultId = "vault-open-atlas";
    const supervisor: AgentConfig = { ...AGENT_SNAPSHOT, id: "agent-supervisor", mcp_servers: [] };
    const callable: AgentConfig = { ...AGENT_SNAPSHOT, id: "agent-callable" };
    const { session } = await sessions.create({
      tenantId: TENANT,
      agentId: supervisor.id,
      environmentId: "env-test",
      title: "delegation mcp test",
      vaultIds: [vaultId],
      agentSnapshot: supervisor,
    });
    await credentials.create({
      tenantId: TENANT,
      vaultId,
      displayName: "Open Atlas Token",
      auth: { type: "static_bearer", token: "open-atlas-token", mcp_server_url: "http://atlas.test/mcp" },
    });
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Headers).get("authorization")).toBe("Bearer open-atlas-token");
      return new Response("ok", { status: 200 });
    });
    const binding = createNodeMcpBinding({ sessions, credentials, fetchImpl, executingAgent: callable });
    const res = await binding.fetch(new Request(callable.mcp_servers![0].url!, {
      method: "POST",
      headers: {
        "x-oma-tenant": TENANT,
        "x-oma-session": session.id,
        "x-oma-mcp-server": "open-atlas",
      },
    }));

    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("matches separate callable-agent MCPs to separate selected vaults", async () => {
    const { service: sessions } = createInMemorySessionService();
    const { service: credentials } = createInMemoryCredentialService();
    const callable: AgentConfig = {
      ...AGENT_SNAPSHOT,
      id: "agent-callable-two-mcps",
      mcp_servers: [
        { name: "open-atlas", type: "http", url: "http://atlas.test/mcp" },
        { name: "mycis", type: "http", url: "http://mycis.test/mcp" },
      ],
    };
    const { session } = await sessions.create({
      tenantId: TENANT,
      agentId: "agent-supervisor",
      environmentId: "env-test",
      title: "two vault test",
      vaultIds: ["vault-atlas", "vault-mycis"],
      agentSnapshot: { ...AGENT_SNAPSHOT, id: "agent-supervisor", mcp_servers: [] },
    });
    await credentials.create({ tenantId: TENANT, vaultId: "vault-atlas", displayName: "Atlas", auth: {
      type: "static_bearer", token: "atlas-token", mcp_server_url: "http://atlas.test/mcp",
    } });
    await credentials.create({ tenantId: TENANT, vaultId: "vault-mycis", displayName: "MyCIS", auth: {
      type: "static_bearer", token: "mycis-token", mcp_server_url: "http://mycis.test/mcp",
    } });
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => new Response(
      (init?.headers as Headers).get("authorization") ?? "", { status: 200 },
    ));
    const binding = createNodeMcpBinding({ sessions, credentials, fetchImpl, executingAgent: callable });
    const request = (serverName: string, url: string) => binding.fetch(new Request(url, { method: "POST", headers: {
      "x-oma-tenant": TENANT, "x-oma-session": session.id, "x-oma-mcp-server": serverName,
    } }));

    expect(await (await request("open-atlas", "http://atlas.test/mcp")).text()).toBe("Bearer atlas-token");
    expect(await (await request("mycis", "http://mycis.test/mcp")).text()).toBe("Bearer mycis-token");
  });

  it("forbids requests when no matching session credential exists", async () => {
    const { service: sessions } = createInMemorySessionService();
    const { service: credentials } = createInMemoryCredentialService();
    const { session } = await sessions.create({
      tenantId: TENANT,
      agentId: AGENT_SNAPSHOT.id,
      environmentId: "env-test",
      title: "mcp test",
      vaultIds: ["vault-open-atlas"],
      agentSnapshot: AGENT_SNAPSHOT,
    });

    const binding = createNodeMcpBinding({ sessions, credentials, fetchImpl: vi.fn() });
    const res = await binding.fetch(
      new Request("http://atlas.test/mcp", {
        method: "POST",
        headers: {
          "x-oma-tenant": TENANT,
          "x-oma-session": session.id,
          "x-oma-mcp-server": "open-atlas",
        },
      }),
    );

    expect(res.status).toBe(403);
  });

  it("injects all static_headers for a matching MCP credential", async () => {
    const { service: sessions } = createInMemorySessionService();
    const { service: credentials } = createInMemoryCredentialService();
    const vaultId = "vault-xidea";
    const { session } = await sessions.create({
      tenantId: TENANT,
      agentId: AGENT_SNAPSHOT.id,
      environmentId: "env-test",
      title: "custom header mcp test",
      vaultIds: [vaultId],
      agentSnapshot: AGENT_SNAPSHOT,
    });
    await credentials.create({
      tenantId: TENANT,
      vaultId,
      displayName: "Xidea gateway",
      auth: {
        type: "static_headers",
        mcp_server_url: "http://atlas.test/mcp",
        headers: [
          { name: "x-api-key", value: "gateway-key" },
          { name: "x-xidea-token", value: "xidea-secret-value" },
        ],
      },
    });
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Headers;
      expect(headers.get("x-api-key")).toBe("gateway-key");
      expect(headers.get("x-xidea-token")).toBe("xidea-secret-value");
      expect(headers.get("authorization")).toBeNull();
      return new Response("ok", { status: 200 });
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const binding = createNodeMcpBinding({ sessions, credentials, fetchImpl });
      const res = await binding.fetch(new Request("http://atlas.test/mcp", {
        method: "POST",
        headers: {
          "x-oma-tenant": TENANT,
          "x-oma-session": session.id,
          "x-oma-mcp-server": "open-atlas",
        },
      }));
      expect(res.status).toBe(200);
      expect(fetchImpl).toHaveBeenCalledOnce();
      const entries = logSpy.mock.calls.map(([line]) => String(line)).join("\n");
      expect(entries).toContain('"op":"mcp.proxy.upstream_request"');
      expect(entries).toContain('"x-api-key"');
      expect(entries).toContain('"x-xidea-token"');
      expect(entries).not.toContain("gateway-key");
      expect(entries).not.toContain("xidea-secret-value");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("filters tools/list and rejects a disallowed direct tools/call", async () => {
    const { service: sessions } = createInMemorySessionService();
    const { service: credentials } = createInMemoryCredentialService();
    const policyAgent: AgentConfig = {
      ...AGENT_SNAPSHOT,
      mcp_servers: [{
        name: "open-atlas",
        type: "http",
        url: "http://atlas.test/mcp",
        authorization_token: "token",
        allowed_tools: ["execute_eql"],
      }],
    };
    const { session } = await sessions.create({
      tenantId: TENANT,
      agentId: policyAgent.id,
      environmentId: "env-test",
      title: "mcp policy test",
      vaultIds: [],
      agentSnapshot: policyAgent,
    });
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: {
        tools: [
          { name: "execute_eql", description: "query" },
          { name: "execute_mutation", description: "write" },
        ],
      },
    }), { headers: { "content-type": "application/json" } }));
    const binding = createNodeMcpBinding({ sessions, credentials, fetchImpl });
    const headers = {
      "content-type": "application/json",
      "x-oma-tenant": TENANT,
      "x-oma-session": session.id,
      "x-oma-mcp-server": "open-atlas",
    };

    const listed = await binding.fetch(new Request("http://oma.internal/mcp-proxy", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }));
    expect((await listed.json() as any).result.tools.map((tool: any) => tool.name))
      .toEqual(["execute_eql"]);

    const openSse = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(
          "event: message\n"
          + 'data: {"jsonrpc":"2.0","id":3,\n'
          + 'data: "result":{"tools":[{"name":"execute_eql"},{"name":"execute_mutation"}]}}\n\n',
        ));
        // Deliberately do not close: filtering must release complete events
        // without buffering the lifetime of a long-lived SSE connection.
      },
    });
    fetchImpl.mockResolvedValueOnce(new Response(openSse, {
      headers: { "content-type": "text/event-stream" },
    }));
    const streamed = await binding.fetch(new Request("http://oma.internal/mcp-proxy", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    }));
    const reader = streamed.body!.getReader();
    const firstEvent = await reader.read();
    expect(new TextDecoder().decode(firstEvent.value)).toContain(
      '"tools":[{"name":"execute_eql"}]',
    );
    await reader.cancel();

    fetchImpl.mockResolvedValueOnce(new Response(
      `${"x".repeat(1_048_577)}\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    ));
    const oversized = await binding.fetch(new Request("http://oma.internal/mcp-proxy", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }),
    }));
    await expect(oversized.body!.getReader().read()).rejects.toThrow("exceeded 1 MiB");

    const denied = await binding.fetch(new Request("http://oma.internal/mcp-proxy", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "execute_mutation", arguments: {} },
      }),
    }));
    expect(denied.status).toBe(200);
    expect((await denied.json() as any).error.message).toContain("not allowed");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});

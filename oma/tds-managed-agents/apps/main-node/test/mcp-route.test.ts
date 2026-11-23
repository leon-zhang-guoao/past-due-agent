import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createInMemoryCredentialService } from "@open-managed-agents/credentials-store/test-fakes";
import { ManualClock } from "@open-managed-agents/credentials-store/test-fakes";
import { createInMemoryVaultService } from "@open-managed-agents/vaults-store/test-fakes";
import { buildMcpRoutes } from "../src/routes/mcp.js";

const mcpMocks = vi.hoisted(() => {
  const listToolsMock = vi.fn();
  const closeMock = vi.fn(async () => undefined);
  const createMCPClientMock = vi.fn(async (config: unknown) => ({
    listTools: () => listToolsMock(config),
    close: closeMock,
  }));
  return { listToolsMock, closeMock, createMCPClientMock };
});

vi.mock("@ai-sdk/mcp", () => ({
  createMCPClient: mcpMocks.createMCPClientMock,
}));

describe("buildMcpRoutes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mcpMocks.listToolsMock.mockReset();
    mcpMocks.closeMock.mockClear();
    mcpMocks.createMCPClientMock.mockClear();
  });

  it("auto-discovers a matching Vault credential when probing an MCP server", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP Tokens" });
    const cred = await credentialService.create({
      tenantId,
      vaultId: vault.id,
      displayName: "GitHub MCP",
      auth: {
        type: "static_bearer",
        token: "secret-token",
        mcp_server_url: "https://mcp.github.com/sse",
      },
    });

    mcpMocks.listToolsMock.mockImplementationOnce(async (config: unknown) => {
      expect(config).toMatchObject({
        transport: {
          type: "http",
          url: "https://mcp.github.com/sse",
        },
      });
      return {
        tools: [{ name: "search_repos", description: "Search repos" }],
      };
    });

    const app = new Hono<{ Variables: { tenantId: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenantId", tenantId);
      await next();
    });
    app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));

    const res = await app.request("http://test/v1/mcp/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://mcp.github.com/sse" }),
    });
    const json = await res.json();

    expect(mcpMocks.createMCPClientMock).toHaveBeenCalledOnce();
    expect(res.status).toBe(200);
    expect(json).toMatchObject({
      ok: true,
      tools: [{ name: "search_repos" }],
      auth: {
        source: "auto_discovery",
        selected_credential: {
          vault_id: vault.id,
          credential_id: cred.id,
          display_name: "GitHub MCP",
        },
      },
    });
  });

  it("matches probe URLs and credential URLs even when trailing slashes differ", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP Tokens" });
    await credentialService.create({
      tenantId,
      vaultId: vault.id,
      displayName: "Linear MCP",
      auth: {
        type: "static_bearer",
        token: "linear-token",
        mcp_server_url: "https://mcp.linear.app/mcp/",
      },
    });

    mcpMocks.listToolsMock.mockResolvedValueOnce({ tools: [] });

    const app = new Hono<{ Variables: { tenantId: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenantId", tenantId);
      await next();
    });
    app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));

    const res = await app.request("http://test/v1/mcp/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://mcp.linear.app/mcp" }),
    });
    const json = await res.json();

    expect(mcpMocks.createMCPClientMock).toHaveBeenCalledOnce();
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ ok: true });
  });

  it("auto-discovers credentials with the real node auth var name tenant_id", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP Tokens" });
    await credentialService.create({
      tenantId,
      vaultId: vault.id,
      displayName: "Open Atlas MCP",
      auth: {
        type: "static_bearer",
        token: "open-atlas-token",
        mcp_server_url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
      },
    });

    mcpMocks.listToolsMock.mockImplementationOnce(async (config: unknown) => {
      expect(config).toMatchObject({
        transport: {
          type: "http",
          url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
        },
      });
      return { tools: [] };
    });

    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", tenantId);
      await next();
    });
    app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));

    const res = await app.request("http://test/v1/mcp/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp" }),
    });
    const json = await res.json();

    expect(mcpMocks.createMCPClientMock).toHaveBeenCalledOnce();
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ ok: true });
  });

  it("passes an explicit Vault credential as an Authorization header to HTTP MCP probes", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP Tokens" });
    const cred = await credentialService.create({
      tenantId,
      vaultId: vault.id,
      displayName: "Open Atlas MCP",
      auth: {
        type: "static_bearer",
        token: "open-atlas-token",
        mcp_server_url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
      },
    });

    mcpMocks.listToolsMock.mockImplementationOnce(async (config: {
      transport: { fetch: typeof fetch; url: string };
    }) => {
      const res = await config.transport.fetch(config.transport.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(res.status).toBe(200);
      return { tools: [{ name: "query" }] };
    });
    const originalFetch = globalThis.fetch;
    const fetchSpy = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer open-atlas-token");
      return Response.json({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    try {
      const app = new Hono<{ Variables: { tenant_id: string } }>();
      app.use("*", async (c, next) => {
        c.set("tenant_id", tenantId);
        await next();
      });
      app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));

      const res = await app.request("http://test/v1/mcp/probe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
          type: "http",
          vault_id: vault.id,
          credential_id: cred.id,
        }),
      });
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json).toMatchObject({
        ok: true,
        tools: [{ name: "query" }],
        auth: { source: "explicit_credential" },
      });
      expect(fetchSpy).toHaveBeenCalledOnce();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("logs static-header probe diagnostics without secret header values", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "Gateway credentials" });
    await credentialService.create({
      tenantId,
      vaultId: vault.id,
      displayName: "Xidea gateway",
      auth: {
        type: "static_headers",
        mcp_server_url: "https://gateway.test/mcp/xidea",
        headers: [
          { name: "x-api-key", value: "gateway-secret" },
          { name: "x-xidea-token", value: "xidea-secret" },
        ],
        public_headers: [
          { name: "X-Atlassian-Jira-Url", value: "https://jira.company.com" },
        ],
      },
    });
    const originalFetch = globalThis.fetch;
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("x-api-key")).toBe("gateway-secret");
      expect(headers.get("x-xidea-token")).toBe("xidea-secret");
      expect(headers.get("x-atlassian-jira-url")).toBe("https://jira.company.com");
      return Response.json({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
    }) as unknown as typeof fetch;
    mcpMocks.listToolsMock.mockImplementationOnce(async (config: {
      transport: { fetch: typeof fetch; url: string };
    }) => {
      await config.transport.fetch(config.transport.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      return { tools: [] };
    });

    try {
      const app = new Hono<{ Variables: { tenant_id: string } }>();
      app.use("*", async (c, next) => {
        c.set("tenant_id", tenantId);
        await next();
      });
      app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));
      const response = await app.request("http://test/v1/mcp/probe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://gateway.test/mcp/xidea", type: "http" }),
      });

      expect((await response.json() as { ok: boolean }).ok).toBe(true);
      const entries = logSpy.mock.calls.map(([line]) => String(line)).join("\n");
      expect(entries).toContain('"op":"mcp.probe.credential_resolved"');
      expect(entries).toContain('"op":"mcp.probe.upstream_request"');
      expect(entries).toContain('"x-api-key"');
      expect(entries).toContain('"x-xidea-token"');
      expect(entries).not.toContain("gateway-secret");
      expect(entries).not.toContain("xidea-secret");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("uses SSE transport when the agent form probes an SSE MCP server", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP Tokens" });
    await credentialService.create({
      tenantId,
      vaultId: vault.id,
      displayName: "Open Atlas MCP",
      auth: {
        type: "static_bearer",
        token: "open-atlas-token",
        mcp_server_url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
      },
    });

    mcpMocks.listToolsMock.mockImplementationOnce(async (config: unknown) => {
      expect(config).toMatchObject({
        transport: {
          type: "sse",
          url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
        },
      });
      return { tools: [{ name: "list_vendors" }] };
    });

    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", tenantId);
      await next();
    });
    app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));

    const res = await app.request("http://test/v1/mcp/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
        type: "sse",
      }),
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toMatchObject({
      ok: true,
      tools: [{ name: "list_vendors" }],
      auth: { source: "auto_discovery" },
    });
  });

  it("suggests streamable HTTP when an SSE probe hits /mcp and upstream returns 404", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP Tokens" });
    await credentialService.create({
      tenantId,
      vaultId: vault.id,
      displayName: "Open Atlas MCP",
      auth: {
        type: "static_bearer",
        token: "open-atlas-token",
        mcp_server_url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
      },
    });

    mcpMocks.listToolsMock.mockRejectedValueOnce(new Error("MCP SSE Transport Error: 404 Not Found"));

    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", tenantId);
      await next();
    });
    app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));

    const res = await app.request("http://test/v1/mcp/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
        type: "sse",
      }),
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toMatchObject({
      ok: false,
      suggested_transport: "http",
    });
    expect(json.message).toContain("Try transport type 'http'");
  });

  it("reports credential rejection when an explicit credential is sent but upstream returns 401", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP Tokens" });
    const cred = await credentialService.create({
      tenantId,
      vaultId: vault.id,
      displayName: "Open Atlas MCP",
      auth: {
        type: "static_bearer",
        token: "stale-token",
        mcp_server_url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
      },
    });

    mcpMocks.listToolsMock.mockRejectedValueOnce(
      new Error("MCP HTTP Transport Error: POSTing to endpoint (HTTP 401): Unauthorized"),
    );

    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", tenantId);
      await next();
    });
    app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));

    const res = await app.request("http://test/v1/mcp/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
        type: "http",
        vault_id: vault.id,
        credential_id: cred.id,
      }),
    });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json).toMatchObject({
      ok: false,
      auth: { source: "explicit_credential" },
    });
    expect(json.message).toContain("selected credential was sent");
    expect(json.message).toContain("rejected");
  });

  it("lists matching credentials so the client can choose one explicitly", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const clock = new ManualClock(1_000);
    const { service: credentialService } = createInMemoryCredentialService({ clock });
    const tenantId = "tenant-test";
    const v1 = await vaultService.create({ tenantId, name: "MCP Tokens A" });
    const v2 = await vaultService.create({ tenantId, name: "MCP Tokens B" });
    const older = await credentialService.create({
      tenantId,
      vaultId: v1.id,
      displayName: "Older token",
      auth: {
        type: "static_bearer",
        token: "older-token",
        mcp_server_url: "https://mcp.github.com/sse",
      },
    });
    const newer = await credentialService.create({
      tenantId,
      vaultId: v2.id,
      displayName: "Newer token",
      auth: {
        type: "static_bearer",
        token: "newer-token",
        mcp_server_url: "https://mcp.github.com/sse/",
      },
    });
    clock.advance(1_000);
    await credentialService.update({
      tenantId,
      vaultId: v2.id,
      credentialId: newer.id,
      displayName: "Newer token (rotated)",
    });

    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", tenantId);
      await next();
    });
    app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));

    const res = await app.request("http://test/v1/mcp/credentials/match?url=https://mcp.github.com/sse");
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.data).toHaveLength(2);
    expect(json.data.map((row: { credential_id: string }) => row.credential_id)).toContain(older.id);
    expect(json.data.map((row: { credential_id: string }) => row.credential_id)).toContain(newer.id);
    expect(json.selected_credential.credential_id).toBe(newer.id);
  });
});

import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createInMemoryCredentialService } from "@open-managed-agents/credentials-store/test-fakes";
import { InMemoryKvStore } from "@open-managed-agents/kv-store";
import { createInMemoryVaultService } from "@open-managed-agents/vaults-store/test-fakes";
import { buildNodeOAuthRoutes } from "../src/routes/oauth.js";

describe("buildNodeOAuthRoutes", () => {
  it("uses PUBLIC_BASE_URL including its HTTPS scheme and external port for DCR callback", async () => {
    const { service: vaults } = createInMemoryVaultService();
    const { service: credentials } = createInMemoryCredentialService();
    const kv = new InMemoryKvStore();
    const tenantId = "tenant-test";
    const vault = await vaults.create({ tenantId, name: "Metabase" });
    let registrationBody: Record<string, unknown> | undefined;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://metabase.synnex.org/.well-known/oauth-protected-resource/api/metabase-mcp") {
        return Response.json({
          resource: "https://metabase.synnex.org/api/metabase-mcp",
          authorization_servers: ["https://metabase.synnex.org"],
        });
      }
      if (url === "https://metabase.synnex.org/.well-known/oauth-authorization-server") {
        return Response.json({
          issuer: "https://metabase.synnex.org",
          authorization_endpoint: "https://metabase.synnex.org/oauth/authorize",
          token_endpoint: "https://metabase.synnex.org/oauth/token",
          registration_endpoint: "https://metabase.synnex.org/oauth/register",
        });
      }
      if (url === "https://metabase.synnex.org/oauth/register") {
        registrationBody = JSON.parse(String(init?.body));
        return Response.json({ client_id: "registered-client" }, { status: 201 });
      }
      return new Response("not found", { status: 404 });
    });

    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", tenantId);
      await next();
    });
    app.route("/v1/oauth", buildNodeOAuthRoutes({
      vaults,
      credentials,
      kv,
      env: { PUBLIC_BASE_URL: "https://fca-vm-uat-nifi-edge1.synnex.org:8787" },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }));

    const params = new URLSearchParams({
      mcp_server_url: "https://metabase.synnex.org/api/metabase-mcp",
      vault_id: vault.id,
    });
    const res = await app.request(`http://oma-internal:18787/v1/oauth/authorize?${params}`);

    expect(res.status).toBe(302);
    expect(registrationBody?.redirect_uris).toEqual([
      "https://fca-vm-uat-nifi-edge1.synnex.org:8787/v1/oauth/callback",
    ]);
  });

  it("discovers MCP OAuth metadata from the requested MCP URL and redirects to the auth server", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const kv = new InMemoryKvStore();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP OAuth" });

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "http://fca-vm-dev-edge-2.synnex.org:3133/.well-known/oauth-protected-resource/api/metabase-mcp") {
        return Response.json({
          resource: "http://fca-vm-dev-edge-2.synnex.org:3133/api/metabase-mcp",
          authorization_servers: ["http://auth.example.test/oauth"],
          scopes_supported: ["metabase:read"],
        });
      }
      if (url === "http://auth.example.test/.well-known/oauth-authorization-server/oauth") {
        return Response.json({
          issuer: "http://auth.example.test/oauth",
          authorization_endpoint: "http://auth.example.test/oauth/authorize",
          token_endpoint: "http://auth.example.test/oauth/token",
        });
      }
      return new Response("not found", { status: 404 });
    });

    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", tenantId);
      await next();
    });
    app.route("/v1/oauth", buildNodeOAuthRoutes({
      vaults: vaultService,
      credentials: credentialService,
      kv,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }));

    const params = new URLSearchParams({
      mcp_server_url: "http://fca-vm-dev-edge-2.synnex.org:3133/api/metabase-mcp",
      vault_id: vault.id,
      redirect_uri: "http://console.local/vaults/" + vault.id,
      client_id: "metabase-client",
      client_secret: "metabase-secret",
    });
    const res = await app.request(`http://oma.local/v1/oauth/authorize?${params.toString()}`);

    expect(res.status).toBe(302);
    const location = res.headers.get("location");
    expect(location).toBeTruthy();
    const authUrl = new URL(location!);
    expect(authUrl.origin + authUrl.pathname).toBe("http://auth.example.test/oauth/authorize");
    expect(authUrl.searchParams.get("client_id")).toBe("metabase-client");
    expect(authUrl.searchParams.get("redirect_uri")).toBe("http://oma.local/v1/oauth/callback");
    expect(authUrl.searchParams.get("resource")).toBe("http://fca-vm-dev-edge-2.synnex.org:3133/api/metabase-mcp");
    expect(authUrl.searchParams.get("scope")).toBe("metabase:read");
    expect(authUrl.searchParams.get("state")).toMatch(/^[0-9a-f]{32}$/);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://fca-vm-dev-edge-2.synnex.org:3133/.well-known/oauth-protected-resource/api/metabase-mcp",
    );
  });

  it.each([
    { errorMessage: null, expected: "probe_ok: true" },
    { errorMessage: "</script><script>unexpected()</script>", expected: "probe_ok: false" },
  ])("probes a stateful MCP session with result $expected", async ({ errorMessage, expected }) => {
    const { service: vaults } = createInMemoryVaultService();
    const { service: credentials } = createInMemoryCredentialService();
    const kv = new InMemoryKvStore();
    const tenantId = "tenant-test";
    const vault = await vaults.create({ tenantId, name: "Metabase" });
    const endpoint = "http://metabase.local/api/metabase-mcp";
    await kv.put("oauth_state:test", JSON.stringify({
      tenant_id: tenantId,
      vault_id: vault.id,
      mcp_server_url: endpoint,
      code_verifier: "verifier",
      client_id: "client",
      token_endpoint: "http://metabase.local/oauth/token",
      authorization_server: "http://metabase.local",
      redirect_uri: "http://oma.local/",
      resource_uri: endpoint,
    }));

    const fetchImpl: typeof fetch = async (input, init) => {
      if (String(input) === "http://metabase.local/oauth/token") {
        return Response.json({ access_token: "test-access-token" });
      }
      expect(String(input)).toBe(endpoint);
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer test-access-token");
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      const request = JSON.parse(String(init?.body));
      if (request.method === "initialize") {
        return Response.json({
          jsonrpc: "2.0", id: request.id,
          result: { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "Metabase", version: "0.64" } },
        }, { headers: { "Mcp-Session-Id": "test-mcp-session" } });
      }
      if (headers.get("mcp-session-id") !== "test-mcp-session") {
        return new Response("MCP session required", { status: 400 });
      }
      if (request.method === "notifications/initialized") return new Response(null, { status: 202 });
      expect(request.method).toBe("tools/list");
      return Response.json({
        jsonrpc: "2.0", id: request.id,
        ...(errorMessage ? { error: { code: -32603, message: errorMessage } } : { result: { tools: [] } }),
      });
    };

    const app = buildNodeOAuthRoutes({ vaults, credentials, kv, fetchImpl });
    const response = await app.request("http://oma.local/callback?code=code&state=test");

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(expected);
    if (errorMessage) expect(html).not.toContain(errorMessage);
  });

  it("returns an explicit discovery error instead of falling through to the console SPA", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const kv = new InMemoryKvStore();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP OAuth" });
    const fetchImpl = vi.fn(async () => new Response("not found", { status: 404 }));

    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", tenantId);
      await next();
    });
    app.route("/v1/oauth", buildNodeOAuthRoutes({
      vaults: vaultService,
      credentials: credentialService,
      kv,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }));

    const params = new URLSearchParams({
      mcp_server_url: "http://fca-vm-dev-edge-2.synnex.org:3133/api/metabase-mcp",
      vault_id: vault.id,
    });
    const res = await app.request(`http://oma.local/v1/oauth/authorize?${params.toString()}`);
    const json = await res.json();

    expect(res.status).toBe(502);
    expect(json.error).toContain("OAuth discovery failed");
  });

  it("surfaces DCR redirect URI failures with the Codex loopback distinction", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const kv = new InMemoryKvStore();
    const tenantId = "tenant-test";
    const vault = await vaultService.create({ tenantId, name: "MCP OAuth" });

    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "http://metabase.local/.well-known/oauth-protected-resource/api/metabase-mcp") {
        return Response.json({
          resource: "http://metabase.local/api/metabase-mcp",
          authorization_servers: ["http://metabase.local"],
        });
      }
      if (url === "http://metabase.local/.well-known/oauth-authorization-server") {
        return Response.json({
          issuer: "http://metabase.local",
          authorization_endpoint: "http://metabase.local/oauth/authorize",
          token_endpoint: "http://metabase.local/oauth/token",
          registration_endpoint: "http://metabase.local/oauth/register",
        });
      }
      if (url === "http://metabase.local/oauth/register") {
        return Response.json(
          {
            error: "invalid_client_metadata",
            error_description: "Invalid redirect URI: http://oma.local/v1/oauth/callback",
          },
          { status: 400 },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", tenantId);
      await next();
    });
    app.route("/v1/oauth", buildNodeOAuthRoutes({
      vaults: vaultService,
      credentials: credentialService,
      kv,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }));

    const params = new URLSearchParams({
      mcp_server_url: "http://metabase.local/api/metabase-mcp",
      vault_id: vault.id,
    });
    const res = await app.request(`http://oma.local/v1/oauth/authorize?${params.toString()}`);
    const json = await res.json();

    expect(res.status).toBe(501);
    expect(json.error).toContain("advertises Dynamic Client Registration");
    expect(json.error).toContain("Invalid redirect URI");
    expect(json.error).toContain("Codex Desktop");
    expect(json.error).toContain("127.0.0.1");
  });
});

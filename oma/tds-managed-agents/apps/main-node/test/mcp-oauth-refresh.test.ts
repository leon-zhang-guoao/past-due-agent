import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createSqliteCredentialService } from "@open-managed-agents/credentials-store";
import { createInMemoryVaultService } from "@open-managed-agents/vaults-store/test-fakes";
import { buildVaultRoutes, type RouteServices } from "@open-managed-agents/http-routes";
import type { SessionRow } from "@open-managed-agents/sessions-store";
import { Client } from "../../../packages/sdk/src/client.js";
import { McpResource } from "../../../packages/sdk/src/resources/mcp.js";
import { VaultCredentialsResource } from "../../../packages/sdk/src/resources/vaults.js";
import { bootstrapTestDb } from "./_helpers/bootstrap-test-db.js";
import { createNodeMcpBinding } from "../src/lib/node-mcp-binding.js";
import { buildNodeMcpProxyRoutes } from "../src/routes/mcp-proxy.js";
import { buildMcpRoutes } from "../src/routes/mcp.js";

const mcpUrl = "https://metabase.test/api/metabase-mcp";
const tokenUrl = "https://metabase.test/oauth/token";
const tenantId = "tenant-test";
const cleanups: Array<() => void> = [];

async function setup(refreshToken: string | null = "old-refresh") {
  const db = await bootstrapTestDb();
  cleanups.push(db.cleanup);
  const credentialService = createSqliteCredentialService({ db: db.db });
  const { service: vaultService } = createInMemoryVaultService();
  const vault = await vaultService.create({ tenantId, name: "Metabase" });
  const credential = await credentialService.create({
    tenantId, vaultId: vault.id, displayName: "Metabase",
    auth: {
      type: "mcp_oauth", mcp_server_url: mcpUrl, access_token: "old-access",
      refresh_token: refreshToken ?? undefined, token_endpoint: tokenUrl, client_id: "metabase-client",
      expires_at: "2000-01-01T00:00:00.000Z",
    },
  });
  const app = new Hono<{ Variables: { tenant_id: string } }>();
  app.use("*", async (c, next) => { c.set("tenant_id", tenantId); await next(); });
  app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService }));
  app.route("/v1/vaults", buildVaultRoutes({
    services: { vaults: vaultService, credentials: credentialService } as RouteServices,
  }));
  const session = {
    vault_ids: [vault.id],
    agent_snapshot: { mcp_servers: [{ name: "metabase", type: "http", url: mcpUrl }] },
  } as SessionRow;
  app.route("/v1/mcp-proxy", buildNodeMcpProxyRoutes({
    binding: createNodeMcpBinding({
      credentials: credentialService, sessions: { get: async () => session },
      fetchImpl: (input, init) => globalThis.fetch(input, init),
    }),
  }));
  const sdk = new Client({
    apiKey: "test", baseUrl: "http://oma.test", maxRetries: 0,
    fetch: (input, init) => app.request(new Request(input, init)),
  });
  const key = { tenantId, vaultId: vault.id, credentialId: credential.id };
  return {
    probe: (explicit: boolean, url = mcpUrl) => new McpResource(sdk).probe({
      url, type: "http", ...(explicit ? {
        vault_id: vault.id, credential_id: credential.id,
      } : {}),
    }),
    call: () => app.request("http://oma.test/v1/mcp-proxy/session-test/metabase", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search" } }),
    }),
    stored: () => credentialService.get(key),
    listed: () => new VaultCredentialsResource(sdk).list(vault.id),
    validate: () => new VaultCredentialsResource(sdk).validateMcpOAuth(vault.id, credential.id),
    archive: () => credentialService.archive(key),
  };
}

function mockMetabase({
  status = 401, challenge = "", refuseRefresh = false, rejectNewToken = false, beforeRefresh,
}: {
  status?: number; challenge?: string; refuseRefresh?: boolean; rejectNewToken?: boolean;
  beforeRefresh?: () => Promise<unknown>;
} = {}) {
  const calls: Array<{ method: string; authorization: string | null }> = [];
  const refresh = vi.fn(async (body: URLSearchParams) => {
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "refresh_token", refresh_token: "old-refresh", client_id: "metabase-client",
    });
    await beforeRefresh?.();
    return refuseRefresh ? new Response(null, { status: 400 }) : Response.json({
      access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600,
    });
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === tokenUrl) return refresh(new URLSearchParams(String(init?.body)));
    expect(String(input)).toBe(mcpUrl);
    const authorization = new Headers(init?.headers).get("authorization");
    const message = init?.body ? JSON.parse(String(init.body instanceof ArrayBuffer
      ? new TextDecoder().decode(init.body) : init.body)) : null;
    calls.push({ method: message?.method ?? init?.method, authorization });
    if (authorization !== "Bearer new-access" || rejectNewToken) {
      return new Response(null, { status, headers: { "www-authenticate": challenge } });
    }
    if (!message?.id && message?.id !== 0) return new Response(null, { status: 202 });
    const result = message.method === "initialize"
      ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "Metabase", version: "64" } }
      : { tools: [{ name: "search", inputSchema: { type: "object" } }] };
    return Response.json({ jsonrpc: "2.0", id: message.id, result });
  });
  return { calls, refresh };
}

describe("Main-node MCP OAuth refresh", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  it.each([true, false])("refreshes and persists through the real MCP probe (explicit=%s)", async (explicit) => {
    const { calls, refresh } = mockMetabase();
    const fixture = await setup();
    expect(await fixture.probe(explicit)).toMatchObject({ ok: true, tools: [{ name: "search" }] });
    expect(refresh).toHaveBeenCalledOnce();
    expect(calls).toContainEqual({ method: "initialize", authorization: "Bearer old-access" });
    expect(calls).toContainEqual({ method: "initialize", authorization: "Bearer new-access" });
    expect(calls.filter((call) => call.method === "tools/list")).toEqual([
      { method: "tools/list", authorization: "Bearer new-access" },
    ]);
    const { auth } = (await fixture.stored())!;
    expect(auth).toMatchObject({ access_token: "new-access", refresh_token: "new-refresh" });
    expect(Date.parse(auth.expires_at!) - Date.now()).toBeGreaterThan(3_590_000);
    const { data } = await fixture.listed();
    expect(data[0].auth.expires_at).toBe(auth.expires_at);
    expect(data[0].auth).not.toHaveProperty("access_token");
    expect(data[0].auth).not.toHaveProperty("refresh_token");
  });

  it("shares one refresh across concurrent Agent proxy calls and retries each request once", async () => {
    const { calls, refresh } = mockMetabase({ status: 403 });
    const fixture = await setup();
    const responses = await Promise.all([fixture.call(), fixture.call()]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect(refresh).toHaveBeenCalledOnce();
    expect(calls.filter((call) => call.authorization === "Bearer old-access")).toHaveLength(2);
    expect(calls.filter((call) => call.authorization === "Bearer new-access")).toEqual([
      { method: "tools/call", authorization: "Bearer new-access" },
      { method: "tools/call", authorization: "Bearer new-access" },
    ]);
  });

  it("does not write or retry if the credential is archived while refreshing", async () => {
    const fixture = await setup();
    const { calls, refresh } = mockMetabase({ beforeRefresh: fixture.archive });
    expect((await fixture.call()).status).toBe(401);
    expect(refresh).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(1);
    expect((await fixture.stored())?.auth.access_token).toBe("old-access");
  });

  it("returns a second rejection without refreshing or replaying the tool call again", async () => {
    const { calls, refresh } = mockMetabase({ rejectNewToken: true });
    const fixture = await setup();
    expect((await fixture.call()).status).toBe(401);
    expect(refresh).toHaveBeenCalledOnce();
    expect(calls.map((call) => call.authorization)).toEqual(["Bearer old-access", "Bearer new-access"]);
  });

  it("does not reuse an in-flight refresh for an explicit probe to a different endpoint", async () => {
    const fixture = await setup();
    const wrongUrl = "https://another.test/mcp";
    const { refresh } = mockMetabase({
      beforeRefresh: async () => {
        expect(await fixture.probe(true, wrongUrl)).toMatchObject({ ok: false });
      },
    });
    const metabase = globalThis.fetch;
    const sentToWrongEndpoint: Array<string | null> = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== wrongUrl) return metabase(input, init);
      sentToWrongEndpoint.push(new Headers(init?.headers).get("authorization"));
      return Promise.resolve(new Response(null, { status: 401 }));
    });
    expect((await fixture.call()).status).toBe(200);
    expect(refresh).toHaveBeenCalledOnce();
    expect(sentToWrongEndpoint).not.toContain("Bearer new-access");
  });

  it("serializes Vault validation with an automatic refresh of the same credential", async () => {
    const fixture = await setup();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const { refresh } = mockMetabase({
      beforeRefresh: () => { started.resolve(); return finish.promise; },
    });
    const metabase = globalThis.fetch;
    const exchangeTokens: string[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === tokenUrl) {
        const token = new URLSearchParams(String(init?.body)).get("refresh_token");
        exchangeTokens.push(token!);
        if (token === "new-refresh") {
          return Promise.resolve(Response.json({
            access_token: "validated-access", refresh_token: "validated-refresh", expires_in: 3600,
          }));
        }
      }
      return metabase(input, init);
    });
    const call = fixture.call();
    await started.promise;
    const validation = fixture.validate();
    finish.resolve();
    expect((await call).status).toBe(200);
    expect(await validation).toMatchObject({ validated: true, expires_in: 3600 });
    expect(refresh).toHaveBeenCalledOnce();
    expect(exchangeTokens).toEqual(["old-refresh", "new-refresh"]);
    expect((await fixture.stored())?.auth.access_token).toBe("validated-access");
  });

  it.each([
    { status: 403, challenge: 'Bearer error="insufficient_scope"', token: "old-refresh", attempts: 0 },
    { status: 401, challenge: "", token: null, attempts: 0 },
    { status: 401, challenge: "", token: "old-refresh", attempts: 1 },
  ])("preserves the upstream error when refresh cannot help ($status, $challenge, $token)", async ({
    status, challenge, token, attempts,
  }) => {
    const { calls, refresh } = mockMetabase({ status, challenge, refuseRefresh: true });
    const fixture = await setup(token);
    expect((await fixture.call()).status).toBe(status);
    expect(refresh).toHaveBeenCalledTimes(attempts);
    expect(calls).toHaveLength(1);
    expect((await fixture.stored())?.auth.access_token).toBe("old-access");
  });
});

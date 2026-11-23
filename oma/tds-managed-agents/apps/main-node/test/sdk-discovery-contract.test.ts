import { readFileSync } from "node:fs";
import BetterSqlite3 from "better-sqlite3";
import { ModelCardsResource } from "../../../packages/sdk/src/resources/model-cards.js";
import { buildModelCardRoutes } from "../src/routes/model-cards.js";
import { createSqliteModelCardService } from "@open-managed-agents/model-cards-store";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { OmaDb } from "@open-managed-agents/db-schema";
import { createInMemoryAgentService } from "@open-managed-agents/agents-store/test-fakes";
import { AgentsResource } from "../../../packages/sdk/src/resources/agents.js";
import { buildAgentMcpRequirementsRoutes } from "../src/routes/agent-mcp-requirements.js";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import type { SqlClient, SqlStatement } from "@open-managed-agents/sql-client";
import type { RouteServices } from "@open-managed-agents/http-routes";
import { buildVaultRoutes } from "@open-managed-agents/http-routes";
import { createInMemoryFileService } from "@open-managed-agents/files-store/test-fakes";
import { createInMemoryVaultService } from "@open-managed-agents/vaults-store/test-fakes";
import { createInMemoryCredentialService } from "@open-managed-agents/credentials-store/test-fakes";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store/adapters/in-memory";
import { InMemoryKvStore } from "@open-managed-agents/kv-store/adapters/in-memory";
import { listHarnessManifests } from "@open-managed-agents/shared";
import { Client } from "../../../packages/sdk/src/client.js";
import { FilesResource } from "../../../packages/sdk/src/resources/files.js";
import { SkillsResource } from "../../../packages/sdk/src/resources/skills.js";
import { VaultsResource } from "../../../packages/sdk/src/resources/vaults.js";
import { AccessResource } from "../../../packages/sdk/src/resources/access.js";
import { HarnessesResource } from "../../../packages/sdk/src/resources/harnesses.js";
import { McpResource, McpRegistryResource } from "../../../packages/sdk/src/resources/mcp.js";
import { ModelsResource } from "../../../packages/sdk/src/resources/models.js";
import { buildNodeFileRoutes } from "../src/routes/files.js";
import { buildSkillsRoutes } from "../src/routes/skills.js";
import { buildMcpRoutes } from "../src/routes/mcp.js";
import { buildMcpRegistryRoutes } from "../src/routes/mcp-registry.js";
import { buildResourceAccessRoutes } from "../src/routes/resource-access.js";
import modelsRoutes from "../src/routes/models.js";
import { McpRegistryStore } from "../src/lib/mcp-registry-store.js";
import { ResourceAccessStore } from "../src/lib/resource-access-store.js";
import { NodeResourceAccess } from "../src/lib/resource-access.js";

const externalMcp = vi.hoisted(() => ({ listTools: vi.fn() }));
vi.mock("@ai-sdk/mcp", () => ({
  createMCPClient: async () => ({ listTools: externalMcp.listTools, close: async () => undefined }),
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); externalMcp.listTools.mockReset(); });

const tenantId = "tenant-sdk-discovery";
const clientFor = (app: Hono<any>) => new Client({
  apiKey: "test", baseUrl: "http://oma.test", maxRetries: 0,
  fetch: (input, init) => app.request(new Request(input, init)),
});

/** Only storage is substituted: live Node middleware, access policy, service
 * validation, registry SQL queries, Skill governance and serialization all run. */
async function authorizedApp() {
  const db = new DatabaseSync(":memory:");
  const statement = (query: string, params: unknown[] = []): SqlStatement => ({
    bind: (...values) => statement(query, values),
    async first<T>() { return (db.prepare(query).get(...params as never[]) as T | undefined) ?? null; },
    async all<T>() { return { results: db.prepare(query).all(...params as never[]) as T[] }; },
    async run() { return { meta: { changes: Number(db.prepare(query).run(...params as never[]).changes) } }; },
  });
  const sql: SqlClient = {
    prepare: query => statement(query), exec: async query => { db.exec(query); },
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = [];
        for (const item of statements) results.push({ meta: (await item.run()).meta });
        db.exec("COMMIT"); return results;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  };
  db.exec(`CREATE TABLE tenant (id TEXT PRIMARY KEY);
    INSERT INTO tenant VALUES ('${tenantId}');
    CREATE TABLE membership (tenant_id TEXT, user_id TEXT, role TEXT);
    INSERT INTO membership VALUES ('${tenantId}', 'member', 'member'),
      ('${tenantId}', 'other', 'member'), ('${tenantId}', 'admin', 'admin');
    CREATE TABLE api_keys (id TEXT, tenant_id TEXT, revoked_at INTEGER);
    INSERT INTO api_keys VALUES ('key', '${tenantId}', NULL);
    CREATE TABLE vaults (id TEXT, tenant_id TEXT, created_by_type TEXT, created_by_id TEXT);`);
  const kv = new InMemoryKvStore();
  const store = new ResourceAccessStore(sql, kv);
  await store.ensureSchema();
  await store.setMode(tenantId, "enforce");
  await store.setKeyRole(tenantId, "key", "member");
  const access = new NodeResourceAccess(store, sql, kv);
  let actor: AuthActor | undefined = { type: "user", id: "member" };
  const app = new Hono<{ Variables: { tenant_id: string; auth_actor?: AuthActor } }>();
  app.use("*", async (c, next) => { c.set("tenant_id", tenantId); c.set("auth_actor", actor); await next(); });
  app.use("/v1/*", access.middleware());
  return { app, sql, db, kv, store, access, as: (next: AuthActor | undefined) => { actor = next; } };
}

const skillFiles = [{ filename: "SKILL.md", content: "---\nname: sdk-review\ndescription: Review submitted data for missing fields.\n---\n\nReview the supplied data and report missing fields." }];

describe("SDK discovery contracts through real Node/shared routes", () => {
  it("configures and probes Decisions through the Model Cards SDK", async () => {
    const { app, as } = await authorizedApp();
    const db = new BetterSqlite3(":memory:");
    const drizzleDb = drizzle(db);
    db.exec(readFileSync(new URL("../migrations-sqlite/0000_consolidated.sql", import.meta.url), "utf8"));
    db.exec(`INSERT INTO model_cards
      (id, tenant_id, model_id, model, provider, api_key_cipher, api_key_preview, created_at)
      VALUES ('legacy-card', '${tenantId}', 'legacy-handle', 'legacy-wire-model', 'ant', 'old-key', '-key', 1)`);
    db.exec(readFileSync(new URL("../migrations-sqlite/0029_model_card_decisions.sql", import.meta.url), "utf8"));
    db.exec(readFileSync(new URL("../migrations-sqlite/0030_model_card_decisions_url.sql", import.meta.url), "utf8"));
    app.route("/v1/model_cards", buildModelCardRoutes({
      modelCards: createSqliteModelCardService({ db: drizzleDb as unknown as OmaDb }),
    }));
    let validDecision = true;
    const gateway = vi.fn(async (url: string, _init: RequestInit) => {
      if (url.endsWith("/responses")) {
        return Response.json({ output: [{ type: "function_call", name: "oma_probe" }] });
      }
      return Response.json({ answers: [{ type: "predicate", name: "oma_probe", probability: validDecision ? 1 : 2 }] });
    });
    vi.stubGlobal("fetch", gateway);
    const cards = new ModelCardsResource(clientFor(app));
    const input = {
      model_id: "luna", model: "proxy-luna", provider: "oai-responses-compatible",
      api_key: "proxy-key", base_url: "https://gateway.example/v1", supports_decisions: true,
    };
    await expect(cards.create(input)).rejects.toMatchObject({ status: 403 });
    as({ type: "user", id: "admin" });
    expect((await cards.retrieve("legacy-card")).supports_decisions).toBe(false);
    expect((await cards.retrieve("legacy-card")).decisions_url).toBeUndefined();
    const card = await cards.create(input);
    expect(card).toMatchObject({
      supports_decisions: true, probe: { ok: true, decisions: { ok: true } },
    });
    const [, [url, init]] = gateway.mock.calls;
    expect(url).toBe("https://gateway.example/v1/decisions");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer proxy-key");
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: "proxy-luna", questions: [{ type: "predicate", name: "oma_probe" }],
    });
    as({ type: "user", id: "member" });
    await expect(cards.update(card.id, { supports_decisions: false })).rejects.toMatchObject({ status: 403 });
    as({ type: "user", id: "admin" });
    expect(await cards.probeStored(card.id)).toEqual({ ok: true, decisions: { ok: true } });
    expect(await cards.update(card.id, { base_url: "https://gateway.example/v1/" }))
      .toMatchObject({ supports_decisions: true });
    expect(await cards.probeStored(card.id, { model: "other-alias" })).toEqual({ ok: true });
    expect(await cards.update(card.id, { api_key: "rotated" })).toMatchObject({ supports_decisions: true });
    const customDecisionsUrl = "https://gateway.example/ai/decision/proxy-luna/decisions";
    expect(await cards.update(card.id, { decisions_url: customDecisionsUrl }))
      .toMatchObject({ decisions_url: customDecisionsUrl, supports_decisions: false });
    expect(await cards.probeStored(card.id, { supports_decisions: true, decisions_url: customDecisionsUrl }))
      .toMatchObject({ ok: true, decisions: { ok: true } });
    expect(gateway.mock.calls.at(-1)?.[0]).toBe(customDecisionsUrl);
    expect(await cards.update(card.id, { decisions_url: "https://gateway.example/v1/decisions", supports_decisions: true }))
      .toMatchObject({ supports_decisions: false });
    expect(await cards.update(card.id, { model: "new-alias", supports_decisions: true }))
      .toMatchObject({ supports_decisions: false });
    await expect(cards.update(card.id, { provider: "ant", supports_decisions: true }))
      .rejects.toMatchObject({ status: 400 });
    expect((await cards.retrieve(card.id)).supports_decisions).toBe(false);
    expect(await cards.update(card.id, { supports_decisions: true })).toMatchObject({ supports_decisions: true });
    expect(await cards.update(card.id, { base_url: "https://other.example/v1" })).toMatchObject({ supports_decisions: false });
    await cards.update(card.id, { supports_decisions: true });
    expect(await cards.update(card.id, { provider: "ant" })).toMatchObject({ supports_decisions: false });
    const legacy = await cards.create({ ...input, model_id: "legacy", supports_decisions: undefined });
    expect(legacy.supports_decisions).toBe(false);
    expect(legacy.probe).toEqual({ ok: true });
    validDecision = false;
    const saved = await cards.create({ ...input, model_id: "probe-failure" });
    expect(saved.probe).toMatchObject({ ok: true, decisions: { ok: false } });
    expect((await cards.retrieve(saved.id)).supports_decisions).toBe(true);
    expect(await cards.probe(input)).toMatchObject({ ok: true, decisions: { ok: false } });
    await expect(cards.probeStored(saved.id, { supports_decisions: null as never }))
      .rejects.toMatchObject({ status: 400 });
    await expect(cards.update(card.id, { decisions_url: "file:///etc/passwd" }))
      .rejects.toMatchObject({ status: 400 });
    await expect(cards.update(card.id, { decisions_url: "https://gateway.example/decisions?api_key=secret" }))
      .rejects.toMatchObject({ status: 400 });
    await expect(cards.update(card.id, { decisions_url: "https://gateway.example/decisions?code=secret" }))
      .rejects.toMatchObject({ status: 400 });
    await cards.delete(saved.id);
    await expect(cards.retrieve(saved.id)).rejects.toMatchObject({ status: 404 });
    db.close();
  });

  it("returns actual FileRecord media_type and scope through the real FileService", async () => {
    const { service } = createInMemoryFileService();
    await service.create({ id: "file-test", tenantId, sessionId: "session-test", filename: "test.txt", mediaType: "text/plain", sizeBytes: 4, r2Key: "test", downloadable: true });
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", tenantId); await next(); });
    app.route("/v1/files", buildNodeFileRoutes({ files: service, blobs: new InMemoryBlobStore(), authorizeFile: async () => true }));
    const files = new FilesResource(clientFor(app));
    const metadata = await files.retrieve("file-test");
    expect(metadata).toMatchObject({ type: "file", media_type: "text/plain", scope_id: "session-test", downloadable: true });
    expect(metadata).not.toHaveProperty("mime_type");
    expect((await files.list({ scope_id: "session-test" })).data).toEqual([metadata]);
    await expect(files.list({ scope: "invalid" as "workspace" })).rejects.toMatchObject({ status: 400 });
    await files.delete("file-test");
    await expect(files.retrieve("file-test")).rejects.toMatchObject({ status: 404 });
  });

  it("searches filenames across the full result set through SDK pagination", async () => {
    const { service } = createInMemoryFileService();
    for (let i = 0; i < 25; i++) {
      await service.create({
        id: `search-${String(i).padStart(2, "0")}`,
        tenantId,
        filename: i === 0 ? "Target-Report.csv" : `ordinary-${i}.txt`,
        mediaType: "text/plain",
        sizeBytes: 1,
        r2Key: `search/${i}`,
      });
    }
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", tenantId); await next(); });
    app.route("/v1/files", buildNodeFileRoutes({ files: service, blobs: new InMemoryBlobStore(), authorizeFile: async () => true }));
    const files = new FilesResource(clientFor(app));

    const result = await files.list({ q: "target-report", limit: 1 });
    expect(result).toMatchObject({
      data: [{ id: "search-00", filename: "Target-Report.csv" }],
      has_more: false,
    });
  });

  it("passes JSON Skill visibility through real governance and enforced resource access", async () => {
    const fixture = await authorizedApp();
    try {
      fixture.app.route("/v1/skills", buildSkillsRoutes({ kv: fixture.kv, filesBlob: new InMemoryBlobStore() }));
      const skills = new SkillsResource(clientFor(fixture.app));
      const created = await skills.createFromFiles({ files: skillFiles, visibility: "private", display_title: "SDK review" });
      expect(created).toMatchObject({ visibility: "private", owner: { type: "user", id: "member" }, created_by_type: "user", governance: { status: "available", risk_tier: "T3" } });
      expect(created.governance?.checksum).toMatch(/^[a-f0-9]{64}$/);
      expect((await skills.retrieveVersion(created.id, created.latest_version)).files[0]).toMatchObject({ filename: "SKILL.md", content: skillFiles[0]!.content });
      await expect(skills.createFromFiles({ files: skillFiles, visibility: "workspace" })).rejects.toMatchObject({ status: 403 });
      await expect(skills.createFromFiles({ files: [] })).rejects.toMatchObject({ status: 400 });
      await expect(skills.createFromFiles({ files: [{ filename: "../SKILL.md", content: "invalid" }] })).rejects.toMatchObject({ status: 422 });
      fixture.as({ type: "user", id: "admin" });
      const shared = await skills.createFromFiles({ files: skillFiles, visibility: "workspace" });
      expect(shared.visibility).toBe("workspace");
      fixture.as({ type: "user", id: "other" });
      await expect(skills.retrieve(created.id)).rejects.toMatchObject({ status: 404 });
      expect((await skills.retrieve(shared.id)).visibility).toBe("workspace");
    } finally { fixture.db.close(); }
  });

  it("edits catalog tags through the SDK without changing Skill versions or access", async () => {
    const fixture = await authorizedApp();
    try {
      fixture.app.route("/v1/skills", buildSkillsRoutes({ kv: fixture.kv, filesBlob: new InMemoryBlobStore() }));
      const client = clientFor(fixture.app);
      const skills = new SkillsResource(client);
      const created = await skills.createFromFiles({ files: skillFiles });
      expect(created.tags).toEqual([]);
      expect((await skills.retrieve(created.id)).tags).toEqual([]);
      const path = `/v1/skills/${created.id}/tags`;
      const tags = ["Engineering", "Analysis", "审阅"];
      expect(await skills.updateTags(created.id, [" Engineering ", "engineering", "Analysis", "审阅"])).toEqual({ tags });
      expect((await skills.list({ source: "custom" })).data).toEqual([
        expect.objectContaining({ id: created.id, tags, latest_version: created.latest_version }),
      ]);
      expect((await skills.listVersions(created.id)).data.map(({ version }) => version)).toEqual([created.latest_version]);
      await expect(skills.updateTags(created.id, [""])).rejects.toMatchObject({ status: 400 });
      fixture.as({ type: "user", id: "admin" });
      await expect(client.request("PATCH", path, { body: { tags: [], visibility: "workspace" } })).rejects.toMatchObject({ status: 400 });
      fixture.as({ type: "user", id: "member" });
      expect(await skills.retrieve(created.id)).toMatchObject({ tags, visibility: "private" });
      await skills.createVersion(created.id, { files: skillFiles });
      expect((await skills.retrieve(created.id)).tags).toEqual(tags);

      fixture.as({ type: "user", id: "other" });
      expect((await skills.list({ source: "custom" })).data).toEqual([]);
      await expect(skills.updateTags(created.id, [])).rejects.toMatchObject({ status: 403 });
      fixture.as({ type: "user", id: "admin" });
      expect((await skills.retrieve("builtin_xlsx")).tags).toEqual(["Analysis"]);
      await expect(skills.updateTags("builtin_xlsx", [])).rejects.toMatchObject({ status: 403 });
      expect(await skills.updateTags(created.id, [])).toEqual({ tags: [] });
      expect((await skills.retrieve(created.id)).tags).toEqual([]);
      await skills.delete(created.id);
      await expect(skills.updateTags(created.id, tags)).rejects.toMatchObject({ status: 404 });
    } finally { fixture.db.close(); }
  });

  it("preserves Vault create visibility rules for human admins and API keys", async () => {
    const fixture = await authorizedApp();
    try {
      const { service: vaults } = createInMemoryVaultService();
      const { service: credentials } = createInMemoryCredentialService();
      fixture.app.route("/v1/vaults", buildVaultRoutes({ services: { vaults, credentials } as RouteServices }));
      const sdk = new VaultsResource(clientFor(fixture.app));
      const privateVault = await sdk.create({ name: "Private", visibility: "private" });
      expect(await fixture.store.get(tenantId, "vault", privateVault.id)).toMatchObject({ visibility: "private", owner_id: "member" });
      await expect(sdk.create({ name: "Shared", visibility: "workspace" })).rejects.toMatchObject({ status: 403 });
      await expect(sdk.create({ name: "Invalid", visibility: "public" as "private" })).rejects.toMatchObject({ status: 400 });
      await expect(sdk.create({ name: "" })).rejects.toMatchObject({ status: 400 });
      fixture.as({ type: "user", id: "admin" });
      const shared = await sdk.create({ name: "Shared", visibility: "workspace" });
      expect(await fixture.store.get(tenantId, "vault", shared.id)).toMatchObject({ visibility: "workspace", owner_id: "admin" });
      fixture.as({ type: "api_key", id: "key", name: "SDK" });
      await expect(sdk.create({ name: "Key shared", visibility: "workspace" })).rejects.toMatchObject({ status: 403 });
    } finally { fixture.db.close(); }
  });

  it("supports registry registration, ownership, visibility, URL validation and delete through real SQL", async () => {
    const fixture = await authorizedApp();
    try {
      const store = new McpRegistryStore(fixture.sql);
      await store.ensureSchema();
      fixture.app.route("/v1/mcp-registry", buildMcpRegistryRoutes({ store, context: (tenant, actor) => fixture.access.context(tenant, actor) }));
      const registry = new McpRegistryResource(clientFor(fixture.app));
      const shared = await registry.register({ name: "Shared", url: "https://mcp.example.test/mcp", type: "http" });
      expect(shared).toMatchObject({ visibility: "workspace", owner_type: "user", owner_id: "member", systems: [], data: [] });
      const privateEntry = await registry.register({ name: "Private", url: "https://mcp.example.test/private", type: "http", visibility: "private" });
      const updated = await registry.register({ name: "Renamed", url: shared.url, type: "sse", systems: ["ERP"] });
      expect(updated).toMatchObject({ id: shared.id, name: "Renamed", type: "sse", systems: ["ERP"] });
      await expect(registry.register({ name: "Invalid", url: "https://mcp.example.test/mcp?token=do-not-publish", type: "http" })).rejects.toMatchObject({ status: 400 });
      fixture.as({ type: "user", id: "other" });
      expect((await registry.list()).data.map(item => item.id)).toEqual([shared.id]);
      await expect(registry.register({ name: "Takeover", url: shared.url, type: "http" })).rejects.toMatchObject({ status: 409 });
      await expect(registry.delete(privateEntry.id)).rejects.toMatchObject({ status: 404 });
      fixture.as({ type: "user", id: "admin" });
      expect((await registry.list()).data).toHaveLength(2);
      expect(await registry.delete(privateEntry.id)).toEqual({ ok: true });
    } finally { fixture.db.close(); }
  });

  it("matches permitted Vaults and probes with sanitized metadata and a deterministic external MCP", async () => {
    const { service: vaultService } = createInMemoryVaultService();
    const { service: credentialService } = createInMemoryCredentialService();
    const vault = await vaultService.create({ tenantId, name: "Permitted" });
    const hidden = await vaultService.create({ tenantId, name: "Hidden" });
    const auth = { type: "static_bearer" as const, token: "fixture-only-token", mcp_server_url: "https://mcp.example.test/mcp/" };
    const credential = await credentialService.create({ tenantId, vaultId: vault.id, displayName: "MCP", auth });
    await credentialService.create({ tenantId, vaultId: hidden.id, displayName: "Hidden MCP", auth });
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", tenantId); await next(); });
    app.route("/v1/mcp", buildMcpRoutes({ credentialService, vaultService, allowedVaultIds: async () => [vault.id] }));
    const mcp = new McpResource(clientFor(app));
    const matched = await mcp.matchCredentials("https://mcp.example.test/mcp");
    expect(matched.data).toHaveLength(1);
    expect(matched.selected_credential).toMatchObject({ vault_id: vault.id, credential_id: credential.id });
    expect(JSON.stringify(matched)).not.toContain("fixture-only-token");
    externalMcp.listTools.mockResolvedValue({ tools: [{ name: "lookup", inputSchema: { type: "object" } }] });
    const probe = await mcp.probe({ url: "https://mcp.example.test/mcp", vault_id: vault.id, credential_id: credential.id });
    expect(probe).toMatchObject({ ok: true, tools: [{ name: "lookup" }], auth: { source: "explicit_credential" } });
    expect(JSON.stringify(probe)).not.toContain("fixture-only-token");
    await expect(mcp.probe({ url: "https://mcp.example.test/mcp", vault_id: hidden.id, credential_id: "hidden" })).rejects.toMatchObject({ status: 403 });
    await expect(mcp.matchCredentials("")).rejects.toMatchObject({ status: 400 });
  });

  it("reads the principal's own effective access without admin management permissions", async () => {
    const fixture = await authorizedApp();
    try {
      fixture.app.route("/v1/oma/access", buildResourceAccessRoutes({ sql: fixture.sql, store: fixture.store, context: (tenant, actor) => fixture.access.context(tenant, actor) }));
      const access = new AccessResource(clientFor(fixture.app));
      expect(await access.self()).toEqual({ role: "member", principal: { type: "user", id: "member" }, mode: "enforce" });
      fixture.as({ type: "api_key", id: "key", name: "SDK" });
      expect((await access.self()).principal).toEqual({ type: "api_key", id: "key" });
      fixture.as(undefined);
      await expect(access.self()).rejects.toMatchObject({ status: 401 });
    } finally { fixture.db.close(); }
  });

  it("lists provider models with the caller's explicit key through the real route", async () => {
    const providerFetch = vi.fn(async () => new Response(JSON.stringify({ data: [{ id: "embedding" }, { id: "gpt-fixture" }] }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", providerFetch);
    const app = new Hono();
    app.route("/v1/models", modelsRoutes);
    const models = new ModelsResource(clientFor(app));
    expect(await models.list({ provider: "oai", api_key: "fixture-provider-key" })).toEqual({ data: [{ id: "gpt-fixture", name: "gpt-fixture" }] });
    expect(providerFetch).toHaveBeenCalledWith("https://api.openai.com/v1/models", { headers: { Authorization: "Bearer fixture-provider-key" } });
    await expect(models.list({ api_key: "" })).rejects.toMatchObject({ status: 400 });
  });
});

/** Supplementary transport evidence only: these production handlers are inline
 * in Node's process bootstrap, so this does not establish full Node routing. */
describe("SDK inline-route transport contracts (not full Node runtime)", () => {
  it("streams file content, preserves content type, and propagates non-downloadable failures", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(new Uint8Array([0, 255, 42]), { headers: { "content-type": "application/octet-stream" } }));
    const files = new FilesResource(new Client({ apiKey: "test", baseUrl: "http://oma.test", fetch: fetcher }));
    const content = await files.content("file-stream");
    expect(content.headers.get("content-type")).toBe("application/octet-stream");
    expect([...new Uint8Array(await content.arrayBuffer())]).toEqual([0, 255, 42]);
    expect(fetcher.mock.calls[0]?.[0]).toBe("http://oma.test/v1/files/file-stream/content");
    expect((await files.download("file-stream")).status).toBe(200);
    fetcher.mockImplementationOnce(async () => new Response(JSON.stringify({ error: "This file is not downloadable" }), { status: 403 }));
    await expect(files.content("file-private")).rejects.toMatchObject({ status: 403 });
  });

  it("models the actual shared harness manifests and uses list/retrieve routes", async () => {
    const manifests = listHarnessManifests();
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ data: manifests })));
    const harnesses = new HarnessesResource(new Client({ apiKey: "test", baseUrl: "http://oma.test", fetch: fetcher }));
    expect((await harnesses.list()).data).toEqual(manifests);
    expect(fetcher.mock.calls[0]?.[0]).toBe("http://oma.test/v1/harnesses");
    fetcher.mockImplementationOnce(async () => new Response(JSON.stringify(manifests[0])));
    expect((await harnesses.retrieve(manifests[0]!.id)).capabilities).toEqual(manifests[0]!.capabilities);
    fetcher.mockImplementationOnce(async () => new Response(JSON.stringify({ error: "Unknown harness" }), { status: 404 }));
    await expect(harnesses.retrieve("missing")).rejects.toMatchObject({ status: 404 });
  });
});

it("preflights historical MCP topology and repeated Vault coverage through real services", async () => {
  const { service: agents } = createInMemoryAgentService();
  const { service: vaults } = createInMemoryVaultService();
  const { service: credentials } = createInMemoryCredentialService();
  const child = await agents.create({ tenantId, input: {
    name: "Delegate", model: "model-fixture", system: "Assist.",
    mcp_servers: [{ name: "Child MCP", type: "http", url: "https://child.example.test/mcp" }],
  } });
  const root = await agents.create({ tenantId, input: {
    name: "Root", model: "model-fixture", system: "Assist.",
    mcp_servers: [{ name: "Root MCP", type: "http", url: "https://root.example.test/mcp" }],
    callable_agents: [{ type: "agent", id: child.id, version: 1 }],
    metadata: { agent_package: { callable_agent_versions: [{ agent_id: child.id, version: 1 }] } },
  } });
  const first = await vaults.create({ tenantId, name: "First" });
  const second = await vaults.create({ tenantId, name: "Second" });
  await credentials.create({ tenantId, vaultId: first.id, displayName: "Root", auth: {
    type: "static_bearer", token: "fixture-root", mcp_server_url: "https://root.example.test/mcp/",
  } });
  await credentials.create({ tenantId, vaultId: second.id, displayName: "Child", auth: {
    type: "static_bearer", token: "fixture-child", mcp_server_url: "https://child.example.test/mcp",
  } });
  await agents.update({ tenantId, agentId: root.id, input: {
    mcp_servers: [{ name: "New MCP", type: "http", url: "https://new.example.test/mcp" }],
    callable_agents: [{ type: "agent", id: child.id, version: 1 }],
    metadata: { agent_package: null },
  } });
  await agents.update({ tenantId, agentId: child.id, input: {
    mcp_servers: [{ name: "Replacement MCP", type: "http", url: "https://child-current.example.test/mcp" }],
  } });
  const app = new Hono();
  app.use("*", async (c, next) => { c.set("tenant_id", tenantId); await next(); });
  app.route("/v1/agents", buildAgentMcpRequirementsRoutes({ agents, credentials }));
  const sdk = new AgentsResource(clientFor(app));
  const historical = await sdk.mcpRequirements(root.id, { version: 1, vault_ids: [first.id, second.id] });
  expect(historical.data.map(item => [item.host, item.covered])).toEqual([
    ["root.example.test", true], ["child.example.test", true],
  ]);
  expect(historical.data[1]?.sources).toEqual([{ agent_id: child.id, agent_name: "Delegate", server_name: "Child MCP" }]);
  expect(JSON.stringify(historical)).not.toContain("fixture-root");
  const current = await sdk.mcpRequirements(root.id, { vault_ids: [first.id] });
  expect(current.data.map(item => [item.host, item.covered])).toEqual([
    ["new.example.test", false], ["child-current.example.test", false],
  ]);
  const both = await agents.create({ tenantId, input: {
    name: "Two paths", model: "model-fixture", system: "Assist.",
    callable_agents: [{ type: "agent", id: root.id, version: 1 }, { type: "agent", id: child.id, version: 1 }],
    metadata: { agent_package: { callable_agent_versions: [{ agent_id: root.id, version: 1 }] } },
  } });
  expect((await sdk.mcpRequirements(both.id, { vault_ids: [second.id] })).data.map(item => [item.host, item.covered])).toEqual([
    ["root.example.test", false], ["child-current.example.test", false], ["child.example.test", true],
  ]);
  await expect(sdk.mcpRequirements(root.id, { version: 0 })).rejects.toMatchObject({ status: 404 });
});

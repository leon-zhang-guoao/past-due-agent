import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Hono } from "hono";
import type { SqlClient, SqlStatement } from "@open-managed-agents/sql-client";
import { buildApiKeyRoutes, mintApiKeyOnStorage, sha256Hex, type ApiKeyStorage,
  type ApiKeyManagementActor } from "../../../packages/http-routes/src/api-keys/index";
import { createNodeApiKeyStorage, type NodeApiKeyAccessStore } from "../src/lib/node-api-key-storage";
import { ResourceAccessStore } from "../src/lib/resource-access-store";

describe("independent Node API key roles", () => {
  let sql: SqlClient;
  let storage: ApiKeyStorage;
  let access: NodeApiKeyAccessStore;
  let db: DatabaseSync;
  afterEach(() => db?.close());
  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    sql = {
      prepare(query): SqlStatement {
        const statement = db.prepare(query);
        let params: SQLInputValue[] = [];
        return {
          bind(...values) { params = values as SQLInputValue[]; return this; },
          async run() { return { meta: { changes: Number(statement.run(...params).changes) } }; },
          async first<T>() { return (statement.get(...params) ?? null) as T | null; },
          async all<T>() { return { results: statement.all(...params) as T[] }; },
        };
      },
      async exec(query) { db.exec(query); },
      async batch() { throw new Error("Batch is not used by this adapter"); },
    };
    await sql.exec(`CREATE TABLE api_keys (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
      user_id TEXT, name TEXT NOT NULL, prefix TEXT NOT NULL, hash TEXT UNIQUE NOT NULL,
      created_at INTEGER NOT NULL, revoked_at INTEGER);
      CREATE TABLE api_key_roles (tenant_id TEXT, key_id TEXT, role TEXT, PRIMARY KEY(tenant_id, key_id));`);
    access = new ResourceAccessStore(sql);
    storage = createNodeApiKeyStorage(sql, access);
  });

  function appFor(actor?: ApiKeyManagementActor, memberRole = "admin", hooks = true) {
    const authorize = vi.fn(async (_actor: ApiKeyManagementActor, tenantId: string) =>
      tenantId === "tenant" && ["admin", "owner"].includes(memberRole));
    const app = new Hono<{ Variables: { tenant_id: string; user_id: string; auth_actor?: ApiKeyManagementActor } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant");
      c.set("user_id", "privileged-creator");
      if (actor) c.set("auth_actor", actor);
      await next();
    });
    app.route("/", buildApiKeyRoutes({ storage, ...(hooks ? { authorize } : {}) }));
    return { app, authorize };
  }
  const human = { type: "user", id: "privileged-creator" } as const;
  const request = (method: string, body?: unknown) => ({ method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });

  it.each(["admin", "owner"])("allows human %s and defaults new keys to member", async (role) => {
    const { app, authorize } = appFor(human, role);
    const response = await app.request("/", request("POST", { name: "test" }));
    expect(response.status).toBe(201);
    const key = await response.json();
    expect(key.role).toBe("member");
    expect(key.key).toMatch(/^oma_[A-Za-z0-9]{36}$/);
    expect(authorize).toHaveBeenCalledWith(human, "tenant");
    expect(await storage.findByHash(await sha256Hex(key.key))).toMatchObject({ role: "member", user_id: human.id });
    expect(await (await app.request("/")).json()).toMatchObject({ data: [{ role: "member" }] });
    expect(await sql.prepare("SELECT hash FROM api_keys WHERE id = ?").bind(key.id).first()).toEqual({ hash: await sha256Hex(key.key) });
  });

  it.each([undefined, { type: "api_key", id: "admin-key", name: "admin" }] as const)("rejects non-human management even with privileged creator metadata (%j)", async (actor) => {
    const { app, authorize } = appFor(actor);
    for (const method of ["GET", "POST", "DELETE", "PATCH"]) {
      expect((await app.request(["DELETE", "PATCH"].includes(method) ? "/key" : "/", request(method))).status).toBe(403);
    }
    expect(authorize).not.toHaveBeenCalled();
  });

  it.each(["member", "operator"])("rejects human %s on every management route", async (role) => {
    const { app } = appFor(human, role);
    for (const method of ["GET", "POST", "DELETE", "PATCH"]) {
      expect((await app.request(["DELETE", "PATCH"].includes(method) ? "/key" : "/", request(method))).status).toBe(403);
    }
  });

  it.each(["owner", "bogus", null, 1, {}, []].map(role => ({ role })))("rejects invalid role $role on create and patch", async ({ role }) => {
    const { app } = appFor(human);
    expect((await app.request("/", request("POST", { role }))).status).toBe(400);
    expect((await app.request("/key", request("PATCH", { role }))).status).toBe(400);
    expect(await storage.listByTenant("tenant")).toEqual([]);
  });

  it("observes role changes and revocation immediately and isolates tenants", async () => {
    const { app } = appFor(human);
    const key = await (await app.request("/", request("POST", { role: "operator" }))).json();
    const hash = await sha256Hex(key.key);
    expect((await storage.findByHash(hash))?.role).toBe("operator");
    expect(await storage.updateRole!("other", key.id, "admin")).toBe(false);
    expect(await storage.deleteById("other", key.id)).toBe(false);
    expect((await app.request(`/${key.id}`, request("PATCH", { role: "admin" }))).status).toBe(200);
    expect((await storage.findByHash(hash))?.role).toBe("admin");
    expect((await app.request(`/${key.id}`, request("DELETE"))).status).toBe(200);
    expect(await storage.findByHash(hash)).toBeNull();
    expect(await storage.listByTenant("tenant")).toEqual([]);
    expect((await app.request(`/${key.id}`, request("PATCH", { role: "member" }))).status).toBe(404);
    expect((await app.request(`/${key.id}`, request("DELETE"))).status).toBe(404);
  });

  it("does not infer a legacy role from the creator", async () => {
    await sql.prepare(`INSERT INTO api_keys VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`)
      .bind("old", "tenant", human.id, "old", "oma_old", "hash", Date.now()).run();
    expect(await storage.findByHash("hash")).toMatchObject({ role: null, user_id: human.id });
    expect(await storage.listByTenant("tenant")).toMatchObject([{ id: "old", role: null }]);
    expect(await storage.updateRole!("tenant", "old", "member")).toBe(true);
    expect((await storage.findByHash("hash"))?.role).toBe("member");
  });

  it("revokes partially minted keys if role persistence fails", async () => {
    vi.spyOn(access, "setKeyRole").mockRejectedValue(new Error("unavailable"));
    await expect(mintApiKeyOnStorage(storage, { tenantId: "tenant", userId: human.id, name: "cli" })).rejects.toThrow("unavailable");
    expect(await storage.listByTenant("tenant")).toEqual([]);
    const row = await sql.prepare("SELECT hash FROM api_keys").first<{ hash: string }>();
    expect(await storage.findByHash(row!.hash)).toBeNull();
  });

  it("preserves CLI source and sets an explicit member role", async () => {
    const insert = vi.spyOn(storage, "insert");
    const key = await mintApiKeyOnStorage(storage, { tenantId: "tenant", userId: human.id, name: "cli", source: "cli" });
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ record: expect.objectContaining({ source: "cli", role: "member" }) }));
    expect((await storage.findByHash(await sha256Hex(key.key)))?.role).toBe("member");
  });

  it("keeps optional-hook compatibility and reports unsupported role updates", async () => {
    delete storage.updateRole;
    const { app } = appFor(undefined, "member", false);
    expect((await app.request("/", request("POST", {}))).status).toBe(201);
    expect((await app.request("/")).status).toBe(200);
    expect((await app.request("/key", request("PATCH", { role: "member" }))).status).toBe(501);
  });
});

import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import type { ResourceAccessContext } from "@open-managed-agents/authorization";
import type { SqlClient, SqlStatement } from "@open-managed-agents/sql-client";
import { InMemoryKvStore } from "@open-managed-agents/kv-store";
import { ResourceAccessStore } from "../src/lib/resource-access-store.js";
import { buildResourceAccessRoutes } from "../src/routes/resource-access.js";
import { createNodeResourceOwnershipAdmin } from "../src/lib/node-resource-ownership-admin.js";

describe("resource access management routes (isolated SQLite)", () => {
  let db: DatabaseSync;
  let store: ResourceAccessStore;
  let app: Hono;
  let actor: AuthActor | undefined;
  let tenant: string;
  let role: ResourceAccessContext["role"] | null;
  let contextTenant: string | undefined;
  let ownership: ReturnType<typeof createNodeResourceOwnershipAdmin>;
  let kv: InMemoryKvStore;

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    const statement = (query: string, params: unknown[] = []): SqlStatement => ({
      bind: (...values) => statement(query, values),
      async first<T>() { return (db.prepare(query).get(...params as never[]) as T | undefined) ?? null; },
      async all<T>() { return { results: db.prepare(query).all(...params as never[]) as T[] }; },
      async run() { return { meta: { changes: Number(db.prepare(query).run(...params as never[]).changes) } }; },
    });
    const sql: SqlClient = {
      prepare: (query) => statement(query),
      exec: async (query) => { db.exec(query); },
      async batch(statements) {
        db.exec("BEGIN");
        try { const result = await Promise.all(statements.map((s) => s.run())); db.exec("COMMIT"); return result; }
        catch (error) { db.exec("ROLLBACK"); throw error; }
      },
    };
    for (const table of ["agents", "sessions", "files", "saved_artifacts", "memory_stores", "vaults"]) {
      db.exec(`CREATE TABLE ${table} (id TEXT, tenant_id TEXT, created_by_type TEXT, created_by_id TEXT,
        PRIMARY KEY (tenant_id, id))`);
    }
    db.exec(`CREATE TABLE tenant (id TEXT PRIMARY KEY);
      INSERT INTO tenant VALUES ('t1'), ('t2');
      CREATE TABLE membership (tenant_id TEXT, user_id TEXT, role TEXT);
      CREATE TABLE memories (id TEXT, store_id TEXT, created_by_type TEXT, created_by_id TEXT);
      CREATE TABLE api_keys (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT, prefix TEXT, hash TEXT, created_at INTEGER, revoked_at INTEGER);
      CREATE TABLE kv_entries (tenant_id TEXT, key TEXT, value TEXT, expires_at INTEGER);
      INSERT INTO membership VALUES ('t1', 'admin', 'admin'), ('t1', 'owner', 'owner'), ('t1', 'member', 'member'), ('t2', 'foreign', 'owner');
      INSERT INTO agents VALUES ('a1', 't1', 'user', 'member'), ('a2', 't2', 'user', 'foreign');
      INSERT INTO sessions VALUES ('s1', 't1', 'user', 'member');
      INSERT INTO api_keys VALUES ('k1', 't1', 'Key', 'oma_', 'SECRET-HASH', 1, NULL),
        ('revoked', 't1', 'Revoked', 'oma_', 'REVOKED-SECRET', 2, 1),
        ('foreign', 't2', 'Foreign', 'oma_', 'FOREIGN-SECRET', 3, NULL);`);
    kv = new InMemoryKvStore();
    store = new ResourceAccessStore(sql, kv);
    ownership = createNodeResourceOwnershipAdmin(sql, kv, store);
    await store.ensureSchema();
    actor = { type: "user", id: "admin", name: "Admin" };
    tenant = "t1";
    role = "admin";
    contextTenant = undefined;
    const host = new Hono<{ Variables: { tenant_id: string; auth_actor?: AuthActor } }>();
    host.use("*", async (c, next) => { c.set("tenant_id", tenant); c.set("auth_actor", actor); await next(); });
    host.route("/v1/oma/access", buildResourceAccessRoutes({ store, sql,
      context: async (tenantId, principal) => role && principal
        ? { tenantId: contextTenant ?? tenantId, principal: { type: principal.type, id: principal.id }, role } : null,
    }));
    app = host;
  });
  afterEach(() => db.close());

  const request = (path = "", method = "GET", body?: unknown) => app.request(`/v1/oma/access${path}`, {
    method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  const audits = () => db.prepare("SELECT actor_type, actor_id, operation, details_json FROM access_audit ORDER BY rowid").all();

  it("reports auth-disabled development without granting an invented workspace membership", async () => {
    const local = buildResourceAccessRoutes({ store, sql: {} as SqlClient, authDisabled: true, context: async () => null });
    const self = await local.request("/self");
    expect(self.status).toBe(200);
    expect(await self.json()).toEqual({ role: null, principal: { type: "system", id: "auth-disabled" }, mode: "legacy", auth_disabled: true });
    expect((await local.request("/")).status).toBe(401);
    expect((await local.request("/mode", { method: "PUT", body: JSON.stringify({ mode: "enforce" }) })).status).toBe(401);
  });

  it("authenticates self, includes null key roles, and rejects mismatched contexts", async () => {
    role = null;
    actor = { type: "api_key", id: "k1", name: "Key" };
    expect(await (await request("/self")).json()).toEqual({ principal: { type: "api_key", id: "k1" }, role: null, mode: "legacy" });
    actor = undefined;
    expect((await request("/self")).status).toBe(401);
    actor = { type: "user", id: "admin" }; role = "admin"; contextTenant = "t2";
    expect((await request()).status).toBe(403);
  });

  it.each(["member", "operator", "admin", "owner"] as const)("blocks management for %s API keys", async (keyRole) => {
    role = keyRole; actor = { type: "api_key", id: "k1", name: "Key" };
    for (const [path, method, body] of [["", "GET", undefined], ["/migrate", "POST", {}],
      ["/mode", "PUT", { mode: "enforce" }], ["/keys/k1", "PATCH", { role: "admin" }]] as const) {
      expect((await request(path, method, body)).status).toBe(403);
    }
    expect(audits()).toEqual([]);
  });

  it.each(["member", "operator"] as const)("blocks management for human %s", async (userRole) => {
    role = userRole; actor = { type: "user", id: "member" };
    expect((await request()).status).toBe(403);
    expect((await request("/migrate", "POST")).status).toBe(403);
    expect((await request("/mode", "PUT", { mode: "shadow" })).status).toBe(403);
    expect((await request("/keys/k1", "PATCH", { role: "admin" })).status).toBe(403);
  });

  it("lists only workspace resources and active keys with side roles, without secrets", async () => {
    await store.backfill("t1"); await store.backfill("t2"); await store.setKeyRole("t1", "k1", "operator");
    const response = await request(); expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({ mode: "legacy", role: "admin", principal: { type: "user", id: "admin" },
      keys: [{ id: "k1", role: "operator" }], report: { counts: { total: 2 } } });
    expect(result.resources.every((r: { tenant_id: string }) => r.tenant_id === "t1")).toBe(true);
    expect(JSON.stringify(result)).not.toContain("SECRET");
    expect(JSON.stringify(result)).not.toContain("hash");
    expect(result.resources).toEqual([]);
    expect(result.report).not.toHaveProperty("records");
    expect(result.report).not.toHaveProperty("resources");
  });

  it("looks up an inventoried resource by exact type and ID without exposing a registry", async () => {
    await store.backfill("t1");
    const response = await request("/resources/agent/a1");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ tenant_id: "t1", resource_type: "agent", resource_id: "a1" });
    expect((await request("/resources/agent/a2")).status).toBe(404);
    role = "member"; actor = { type: "user", id: "member" };
    expect((await request("/resources/agent/a1")).status).toBe(403);
  });

  it("previews inventory without writes and performs idempotent audited migration", async () => {
    db.exec(`INSERT INTO kv_entries VALUES ('default', 't:t1:skill:sk1', '{}', NULL),
      ('default', 't:t2:skill:other', '{}', NULL), ('default', 't:t1:skill:expired', '{}', 1)`);
    const preview = await request("/migrate?dry_run=true", "POST");
    expect(await preview.json()).toEqual({ dry_run: true, scanned: 3, existing: 0, pending: 3 });
    expect((await store.report("t1")).counts.total).toBe(0); expect(audits()).toEqual([]);
    expect((await (await request("/migrate", "POST")).json()).inserted).toBe(2);
    expect((await (await request("/migrate", "POST")).json()).inserted).toBe(0);
    expect(audits()).toHaveLength(2);
  });

  it("supports a dry-run and audited legacy-compatible bulk resolution", async () => {
    await store.put({ tenant_id: "t1", resource_type: "agent", resource_id: "legacy", owner_type: "system", owner_id: "legacy", visibility: "private", migration_state: "needs_review" });
    await store.put({ tenant_id: "t1", resource_type: "session", resource_id: "legacy-session", owner_type: null, owner_id: null, visibility: "private", migration_state: "needs_review" });
    await store.put({ tenant_id: "t1", resource_type: "agent", resource_id: "known", owner_type: "user", owner_id: "member", visibility: "private", migration_state: "needs_review" });
    const preview = await request("/migrate/defaults", "POST", { policy: "legacy_compatible", dry_run: true });
    expect(await preview.json()).toMatchObject({ dry_run: true, candidates: 2, resolved: 0, remaining: 3 });
    const applied = await request("/migrate/defaults", "POST", { policy: "legacy_compatible", dry_run: false });
    expect(await applied.json()).toMatchObject({ dry_run: false, candidates: 2, resolved: 2, remaining: 1 });
    expect(audits()).toHaveLength(1);
    expect(await store.get("t1", "agent", "legacy")).toMatchObject({ owner_type: "system", owner_id: "t1", visibility: "workspace", migration_state: "resolved" });
    expect(await store.get("t1", "session", "legacy-session")).toMatchObject({ owner_type: "system", owner_id: "t1", visibility: "private", migration_state: "resolved" });
    expect(await store.get("t1", "agent", "known")).toMatchObject({ owner_type: "user", owner_id: "member", migration_state: "needs_review" });
  });

  it("blocks enforce until ownership and active key roles are assigned, never promotes keys", async () => {
    db.exec("INSERT INTO files VALUES ('f1', 't1', NULL, NULL)");
    const response = await request("/mode", "PUT", { mode: "enforce" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ unresolved: 1, unassigned_api_keys: ["k1"] });
    expect(await store.getMode("t1")).toBe("legacy"); expect(await store.getKeyRole("t1", "k1")).toBeNull();
    expect((await request("/resources/file/f1", "PATCH", { owner_type: "user", owner_id: "member" })).status).toBe(200);
    expect((await request("/mode", "PUT", { mode: "enforce" })).status).toBe(409);
    expect((await request("/keys/k1", "PATCH", { role: "member" })).status).toBe(200);
    expect((await request("/mode", "PUT", { mode: "enforce" })).status).toBe(200);
    expect(await store.getKeyRole("t1", "k1")).toBe("member");
    expect((await request("/mode", "PUT", { mode: "shadow" })).status).toBe(200);
    expect(audits().at(-1)).toMatchObject({ actor_type: "user", actor_id: "admin", operation: "access.mode",
      details_json: JSON.stringify({ before: "enforce", after: "shadow" }) });
    expect(await store.getMode("t2")).toBe("legacy");
    expect(JSON.stringify(audits())).not.toContain("SECRET");
  });

  it("allows only human workspace administrators to share a Session in enforce mode", async () => {
    await store.put({ tenant_id: "t1", resource_type: "session", resource_id: "s1",
      owner_type: "user", owner_id: "member", visibility: "private", migration_state: "resolved" });
    expect((await request("/resources/session/s1", "PATCH", { visibility: "workspace" })).status).toBe(409);
    await store.setMode("t1", "enforce");
    role = "operator"; actor = { type: "user", id: "member" };
    expect((await request("/resources/session/s1", "PATCH", { visibility: "workspace" })).status).toBe(403);
    role = "admin"; actor = { type: "api_key", id: "k1", name: "Key" };
    expect((await request("/resources/session/s1", "PATCH", { visibility: "workspace" })).status).toBe(403);
    actor = { type: "user", id: "admin" };
    expect((await request("/resources/session/s1", "PATCH", { visibility: "workspace" })).status).toBe(200);
    expect((await request("/resources/session/s1", "PATCH", { visibility: "private" })).status).toBe(200);
    expect(audits()).toHaveLength(2);
  });

  it.each(["user", "api_key"] as const)("enforces role ceilings and migration state for %s owners", async (principalType) => {
    await store.backfill("t1");
    const ownerId = principalType === "user" ? "member" : "k1";
    actor = principalType === "user" ? { type: "user", id: ownerId } : { type: "api_key", id: ownerId, name: "Key" };
    for (const [type, table] of [["agent", "agents"], ["skill", null], ["memory_store", "memory_stores"], ["file", "files"]] as const) {
      if (table) db.prepare(`INSERT INTO ${table} VALUES (?, 't1', ?, ?)`).run(type, principalType, ownerId);
      else db.exec("INSERT INTO kv_entries VALUES ('default', 't:t1:skill:skill', '{}', NULL)");
      const record = { tenant_id: "t1", resource_type: type, resource_id: type, owner_type: principalType,
        owner_id: ownerId, visibility: "private" as const, migration_state: "resolved" as const };
      await store.put(record);
      role = "member";
      expect((await request(`/resources/${type}/${type}`, "PATCH", { visibility: "workspace" })).status).toBe(type === "file" ? 200 : 403);
      role = "operator";
      expect((await request(`/resources/${type}/${type}`, "PATCH", { visibility: "workspace" })).status).toBe(200);
      await store.put({ ...record, migration_state: "needs_review" });
      const count = audits().length;
      expect((await request(`/resources/${type}/${type}`, "PATCH", { visibility: "workspace" })).status).toBe(403);
      expect(audits()).toHaveLength(count);
    }
  });

  it("exposes at most 100 recent tenant audits to human administrators only", async () => {
    for (let i = 0; i < 105; i++) await store.audit({ tenant_id: "t1", actor_type: "user", actor_id: "admin",
      operation: "access.mode", created_at: i, details: { before: "enforce", after: "shadow" } });
    await store.audit({ tenant_id: "t2", actor_type: "user", actor_id: "foreign", operation: "foreign", details: {} });
    const result = await (await request("/audit?limit=999")).json();
    expect(result.data).toHaveLength(100);
    expect(result.data[0]).toMatchObject({ created_at: 104, actor_type: "user", actor_id: "admin",
      details: { before: "enforce", after: "shadow" } });
    expect(result.data.at(-1).created_at).toBe(5);
    expect(result.data.every((entry: { tenant_id: string }) => entry.tenant_id === "t1")).toBe(true);
    role = "owner"; expect((await request("/audit")).status).toBe(200);
    role = "member"; expect((await request("/audit")).status).toBe(403);
    role = "admin"; actor = { type: "api_key", id: "k1", name: "Key" };
    expect((await request("/audit")).status).toBe(403);
  });

  it("resolves imported resources to workspace custody without creating a principal", async () => {
    db.exec("INSERT INTO files VALUES ('seed', 't1', 'system', 'legacy')");
    await store.backfill("t1");
    for (const owner_id of ["t2", "legacy", "", null]) {
      expect((await request("/resources/file/seed", "PATCH", { owner_type: "system", owner_id })).status).toBe(400);
    }
    for (const visibility of ["workspace", "private"]) {
      const response = await request("/resources/file/seed", "PATCH", { owner_type: "system", visibility });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ owner_type: "system", owner_id: "t1", migration_state: "resolved", visibility });
    }
    expect((await request("/resources/file/seed", "PATCH", { owner_type: "system", owner_id: "t1" })).status).toBe(200);
    expect(db.prepare("SELECT created_by_type, created_by_id FROM files WHERE id = 'seed'").get())
      .toEqual({ created_by_type: "system", created_by_id: "legacy" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM membership").get()).toEqual({ n: 4 });
    await store.backfill("t1");
    expect((await store.get("t1", "file", "seed"))?.migration_state).toBe("resolved");
    role = "operator"; actor = { type: "user", id: "member" };
    expect((await request("/resources/file/seed", "PATCH", { owner_type: "system" })).status).toBe(403);
    role = "admin"; actor = { type: "api_key", id: "k1", name: "Key" };
    expect((await request("/resources/file/seed", "PATCH", { owner_type: "system" })).status).toBe(403);
  });

  it("transfers enforced custody through the adapter and counts projections including skills", async () => {
    await kv.put("t:t1:skill:sk1", JSON.stringify({ created_by_type: "user", created_by_id: "member" }));
    await store.backfill("t1"); await store.setMode("t1", "enforce");
    expect(await ownership.countOwned("t1", "member")).toBe(3);
    const input = { tenantId: "t1", resourceType: "agent" as const, resourceId: "a1", actorUserId: "admin", targetUserId: "owner" };
    expect(await ownership.transfer(input)).toBe("transferred");
    expect(await ownership.transfer({ ...input, resourceType: "skill", resourceId: "sk1" })).toBe("transferred");
    expect(await ownership.countOwned("t1", "member")).toBe(1);
    expect(await ownership.countOwned("t1", "owner")).toBe(2);
    expect(await ownership.countOwned("t2", "owner")).toBe(0);
    expect(JSON.parse((await kv.get("t:t1:skill:sk1"))!)).toEqual({ created_by_type: "user", created_by_id: "member" });
    expect(db.prepare("SELECT created_by_id FROM agents WHERE id = 'a1'").get()).toEqual({ created_by_id: "member" });
    expect(audits()).toHaveLength(2);
    expect(audits()[0]).toMatchObject({ actor_id: "admin", operation: "access.resource" });
    db.exec("DELETE FROM agents WHERE id = 'a1'"); await kv.delete("t:t1:skill:sk1");
    expect(await ownership.countOwned("t1", "owner")).toBe(0);
    expect(await ownership.transfer(input)).toBe("not_found");
    expect(await ownership.transfer({ ...input, resourceId: "a2" })).toBe("not_found");
    expect(await ownership.transfer({ ...input, resourceType: "memory", resourceId: "m1" })).toBe("forbidden");
    expect(await ownership.transfer({ ...input, targetUserId: "foreign" })).toBe("forbidden");
    expect(await ownership.transfer({ ...input, actorUserId: "member" })).toBe("forbidden");
    expect(audits()).toHaveLength(2);
  });

  it("retains legacy adapter transfers when enforcement is disabled", async () => {
    expect(await ownership.transfer({ tenantId: "t1", resourceType: "agent", resourceId: "a1", actorUserId: "admin", targetUserId: "owner" })).toBe("transferred");
    expect(db.prepare("SELECT created_by_id FROM agents WHERE id = 'a1'").get()).toEqual({ created_by_id: "owner" });
    expect(await ownership.listAudit("t1")).toHaveLength(1);
    expect(await store.get("t1", "agent", "a1")).toBeNull();
  });

  it("validates transfer targets, preserves creator, and revokes prior owner control", async () => {
    await store.backfill("t1");
    for (const body of [{ owner_type: "user", owner_id: "foreign" }, { owner_type: "user", owner_id: "deleted" },
      { owner_type: "api_key", owner_id: "foreign" }, { owner_type: "api_key", owner_id: "revoked" },
      { owner_type: "system", owner_id: "system" }, { owner_type: "user", owner_id: " bad " }, { owner_id: "admin" }]) {
      expect((await request("/resources/agent/a1", "PATCH", body)).status).toBe(400);
    }
    expect((await request("/resources/agent/a1", "PATCH", { owner_type: "user", owner_id: "owner" })).status).toBe(200);
    // Resource transfer never removes or demotes the workspace's last owner.
    expect(db.prepare("SELECT role FROM membership WHERE user_id = 'owner'").get()).toEqual({ role: "owner" });
    expect((await request("/resources/agent/a1", "PATCH", { owner_type: "api_key", owner_id: "k1" })).status).toBe(200);
    expect(db.prepare("SELECT created_by_type, created_by_id FROM agents WHERE id = 'a1'").get())
      .toEqual({ created_by_type: "user", created_by_id: "member" });
    actor = { type: "user", id: "member" }; role = "member";
    expect((await request("/resources/agent/a1", "PATCH", { visibility: "workspace" })).status).toBe(403);
    actor = { type: "api_key", id: "k1", name: "Key" }; role = "operator";
    expect((await request("/resources/agent/a1", "PATCH", { visibility: "workspace" })).status).toBe(200);
  });

  it.each(["legacy", "shadow"] as const)("keeps inventoried ownership in sync after a %s transfer", async (mode) => {
    await store.setMode("t1", mode);
    await store.backfill("t1");
    expect(await ownership.transfer({ tenantId: "t1", resourceType: "agent", resourceId: "a1", actorUserId: "admin", targetUserId: "owner" })).toBe("transferred");
    await store.backfill("t1");
    expect(await store.get("t1", "agent", "a1")).toMatchObject({ owner_type: "user", owner_id: "owner", migration_state: "resolved" });
  });

  it("returns 404 for foreign or deleted business resources despite stale access records", async () => {
    await store.backfill("t1"); db.exec("DELETE FROM agents WHERE id = 'a1'");
    for (const id of ["a1", "a2", "missing"]) {
      expect((await request(`/resources/agent/${id}`, "PATCH", { owner_type: "user", owner_id: "admin" })).status).toBe(404);
    }
    expect(audits()).toEqual([]);
  });

  it("checks actual skill KV identity and expiry, not stale access rows", async () => {
    db.exec("INSERT INTO kv_entries VALUES ('default', 't:t1:skill:sk1', '{}', NULL)");
    expect((await request("/resources/skill/sk1", "PATCH", { owner_type: "user", owner_id: "member" })).status).toBe(200);
    db.exec("UPDATE kv_entries SET expires_at = 1");
    expect((await request("/resources/skill/sk1", "PATCH", { visibility: "workspace" })).status).toBe(404);
  });

  it("validates key roles, active tenant scope and audits role differences", async () => {
    for (const value of ["owner", "", null, 123]) expect((await request("/keys/k1", "PATCH", { role: value })).status).toBe(400);
    for (const id of ["foreign", "revoked", "missing"]) expect((await request(`/keys/${id}`, "PATCH", { role: "admin" })).status).toBe(404);
    for (const value of ["member", "operator", "admin"]) expect((await request("/keys/k1", "PATCH", { role: value })).status).toBe(200);
    expect(audits().at(-1)).toMatchObject({ operation: "access.key_role", actor_id: "admin",
      details_json: JSON.stringify({ key_id: "k1", before: "operator", after: "admin" }) });
    expect(await store.getKeyRole("t2", "foreign")).toBeNull();
  });

  it("rejects invalid JSON shapes and unexpected fields without changes", async () => {
    for (const body of [null, [], {}, { mode: "ENFORCE" }, { mode: "enforce", secret: "never log me" }]) {
      expect((await request("/mode", "PUT", body)).status).toBe(400);
    }
    for (const body of [null, [], {}, { visibility: "public" }, { created_by_id: "admin" }, { owner_type: "user", owner_id: 1 }]) {
      expect((await request("/resources/agent/a1", "PATCH", body)).status).toBe(400);
    }
    expect((await request("/resources/constructor/a1", "PATCH", { visibility: "private" })).status).toBe(400);
    expect(audits()).toEqual([]);
  });
});

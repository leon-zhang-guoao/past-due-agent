import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { BetterSqlite3SqlClient } from "@open-managed-agents/sql-client/adapters/better-sqlite3";
import { InMemoryKvStore } from "@open-managed-agents/kv-store";
import { ResourceAccessStore, type ResourceAccessRecord } from "../src/lib/resource-access-store.js";

// Use Node's built-in SQLite so tests do not depend on a native addon ABI.
// The production SqlClient adapter needs the same synchronous statement API
// plus this transaction wrapper. All databases are isolated in memory.
function sqliteClient(db: DatabaseSync): BetterSqlite3SqlClient {
  return new BetterSqlite3SqlClient({
    prepare: (query) => {
      const statement = db.prepare(query);
      return {
        run: (...params: unknown[]) => {
          const result = statement.run(...params as SQLInputValue[]);
          return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
        },
        get: (...params: unknown[]) => statement.get(...params as SQLInputValue[]),
        all: (...params: unknown[]) => statement.all(...params as SQLInputValue[]),
      };
    },
    exec: (query) => { db.exec(query); },
    transaction: <T extends (...args: unknown[]) => unknown>(fn: T) => {
      const run = ((...args: unknown[]) => {
        db.exec("BEGIN");
        try {
          const result = fn(...args);
          db.exec("COMMIT");
          return result;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }) as T;
      return Object.assign(run, { deferred: run, immediate: run, exclusive: run });
    },
  });
}

const record = (overrides: Partial<ResourceAccessRecord> = {}): ResourceAccessRecord => ({
  tenant_id: "t1", resource_type: "agent", resource_id: "a1", owner_type: "user", owner_id: "u1",
  visibility: "private", migration_state: "resolved", ...overrides,
});

describe("ResourceAccessStore", () => {
  let raw: DatabaseSync;
  let sql: BetterSqlite3SqlClient;
  let kv: InMemoryKvStore;
  let store: ResourceAccessStore;
  beforeEach(async () => {
    raw = new DatabaseSync(":memory:");
    raw.exec("CREATE TABLE tenant (id TEXT PRIMARY KEY); INSERT INTO tenant VALUES ('t1')");
    sql = sqliteClient(raw);
    kv = new InMemoryKvStore();
    store = new ResourceAccessStore(sql, kv);
    await store.ensureSchema();
  });
  afterEach(() => raw?.close());

  it("creates schema additively and keeps workspace policies isolated", async () => {
    raw.exec("CREATE TABLE unrelated (value TEXT); INSERT INTO unrelated VALUES ('keep')");
    expect(await store.getMode("t1")).toBe("legacy");
    await store.setMode("t1", "shadow");
    await store.ensureSchema();
    expect(await store.getMode("t1")).toBe("shadow");
    await store.setMode("t1", "enforce");
    expect(await store.getMode("t1")).toBe("enforce");
    expect(await store.getMode("t2")).toBe("enforce");
    expect(raw.prepare("SELECT * FROM unrelated").get()).toEqual({ value: "keep" });
    expect(raw.prepare("SELECT updated_at FROM workspace_access_policy WHERE tenant_id = 't1'").get()).toEqual({ updated_at: expect.any(Number) });
    raw.exec("INSERT INTO workspace_access_policy (tenant_id, updated_at) VALUES ('defaulted', 0)");
    expect(await store.getMode("defaulted")).toBe("legacy");
  });

  it("seeds existing workspaces once and never downgrades newly created workspaces on boot", async () => {
    expect(await store.getMode("t1")).toBe("legacy");
    raw.exec("INSERT INTO tenant VALUES ('new-workspace')");
    expect(await store.getMode("new-workspace")).toBe("enforce");
    await store.setMode("t1", "shadow");
    await Promise.all([store.ensureSchema(), new ResourceAccessStore(sql).ensureSchema()]);
    expect(await store.getMode("new-workspace")).toBe("enforce");
    expect(await store.getMode("t1")).toBe("shadow");
    expect(raw.prepare("SELECT * FROM workspace_access_policy WHERE tenant_id = 'new-workspace'").get()).toBeUndefined();
    expect(raw.prepare("SELECT count(*) AS n FROM resource_access_migrations").get()).toEqual({ n: 1 });
    // Deleting a policy must not cause the legacy seeding to run again.
    raw.exec("DELETE FROM workspace_access_policy WHERE tenant_id = 't1'");
    await store.ensureSchema();
    expect(await store.getMode("t1")).toBe("enforce");
  });

  it("rolls back a failed first-install claim and preserves explicit policies on retry", async () => {
    const isolated = new DatabaseSync(":memory:");
    try {
      isolated.exec("CREATE TABLE tenant (id TEXT PRIMARY KEY); INSERT INTO tenant VALUES ('old'), ('approved')");
      const access = new ResourceAccessStore(sqliteClient(isolated));
      isolated.exec(`CREATE TABLE workspace_access_policy (tenant_id TEXT PRIMARY KEY, mode TEXT, updated_at BIGINT);
        INSERT INTO workspace_access_policy VALUES ('approved', 'enforce', 42);
        CREATE TRIGGER fail_seed BEFORE INSERT ON workspace_access_policy WHEN NEW.tenant_id = 'old'
        BEGIN SELECT RAISE(ABORT, 'seed failed'); END;`);
      await expect(access.ensureSchema()).rejects.toThrow("seed failed");
      expect(isolated.prepare("SELECT count(*) AS n FROM resource_access_migrations").get()).toEqual({ n: 0 });
      isolated.exec("DROP TRIGGER fail_seed");
      await access.ensureSchema();
      expect(await access.getMode("old")).toBe("legacy");
      expect(await access.getMode("approved")).toBe("enforce");
      expect(isolated.prepare("SELECT updated_at FROM workspace_access_policy WHERE tenant_id = 'approved'").get()).toEqual({ updated_at: 42 });
    } finally {
      isolated.close();
    }
  });

  it("register preserves approved rows while put explicitly replaces them", async () => {
    expect(await store.get("t1", "agent", "a1")).toBeNull();
    expect(await store.register(record())).toBe(true);
    expect(await store.register(record({ owner_id: "other" }))).toBe(false);
    expect(await store.get("t1", "agent", "a1")).toEqual(record());
    await store.put(record({ owner_id: "other", visibility: "workspace" }));
    expect(await store.get("t1", "agent", "a1")).toEqual(record({ owner_id: "other", visibility: "workspace" }));
    await store.register(record({ tenant_id: "t2" }));
    await store.register(record({ resource_type: "session" }));
    expect((await store.report("t1")).counts.total).toBe(2);
    expect((await store.report("t2")).counts.total).toBe(1);
    await store.put(record({ owner_type: null, owner_id: null, migration_state: "needs_review" }));
    expect((await store.report("t1")).unresolved).toBe(1);
  });

  it("previews and applies legacy-compatible defaults without overwriting known owners", async () => {
    await store.put(record({ resource_id: "legacy-agent", owner_type: "system", owner_id: "legacy", migration_state: "needs_review" }));
    await store.put(record({ resource_type: "session", resource_id: "legacy-session", owner_type: null, owner_id: null, migration_state: "needs_review" }));
    await store.put(record({ resource_id: "known", owner_type: "user", owner_id: "u2", migration_state: "needs_review" }));

    const preview = await store.resolveLegacyDefaults("t1", true);
    expect(preview).toMatchObject({ policy: "legacy_compatible", dry_run: true, candidates: 2, resolved: 0, remaining: 3 });
    const applied = await store.resolveLegacyDefaults("t1");
    expect(applied).toMatchObject({ dry_run: false, candidates: 2, resolved: 2, remaining: 1 });
    expect(await store.get("t1", "agent", "legacy-agent")).toMatchObject({ owner_type: "system", owner_id: "t1", visibility: "workspace", migration_state: "resolved" });
    expect(await store.get("t1", "session", "legacy-session")).toMatchObject({ owner_type: "system", owner_id: "t1", visibility: "private", migration_state: "resolved" });
    expect(await store.get("t1", "agent", "known")).toMatchObject({ owner_type: "user", owner_id: "u2", migration_state: "needs_review" });
  });

  it("removes only the deleted resource approval and permits fresh ownership on ID reuse", async () => {
    await store.put(record({ visibility: "workspace" }));
    await store.put(record({ tenant_id: "t2" }));
    await store.put(record({ resource_type: "session" }));
    await store.remove("t1", "agent", "a1");
    await store.remove("t1", "agent", "a1");
    expect(await store.get("t1", "agent", "a1")).toBeNull();
    expect(await store.get("t2", "agent", "a1")).toEqual(record({ tenant_id: "t2" }));
    expect(await store.get("t1", "session", "a1")).toEqual(record({ resource_type: "session" }));
    expect(await store.register(record({ owner_id: "new-owner" }))).toBe(true);
    expect(await store.get("t1", "agent", "a1")).toEqual(record({ owner_id: "new-owner" }));
  });

  it("stores and revokes key roles independently of other tenants", async () => {
    expect(await store.getKeyRole("t1", "key")).toBeNull();
    for (const role of ["member", "operator", "admin"] as const) {
      await store.setKeyRole("t1", "key", role);
      expect(await store.getKeyRole("t1", "key")).toBe(role);
    }
    expect(await store.getKeyRole("t2", "key")).toBeNull();
    await store.setKeyRole("t1", "key", null);
    expect(await store.getKeyRole("t1", "key")).toBeNull();
  });

  it("persists append-only audit JSON and millisecond timestamps", async () => {
    const input = { tenant_id: "t1", actor_type: "user", actor_id: "u1", operation: "approve", details: { id: "a1", text: "quoted ' ?" } };
    const first = await store.audit(input);
    const second = await store.audit(input);
    expect(first.id).not.toBe(second.id);
    expect(first.created_at).toBeGreaterThan(2 ** 31);
    expect(JSON.parse(first.details_json)).toEqual(input.details);
    expect(raw.prepare("SELECT * FROM access_audit WHERE id = ?").get(first.id)).toEqual(first);
    await expect(store.audit({ ...input, id: first.id })).rejects.toThrow();
    await expect(store.audit({ ...input, details_json: "bad" })).rejects.toThrow();
    expect(raw.prepare("SELECT count(*) AS n FROM access_audit").get()).toEqual({ n: 2 });
  });

  it("enforces policy, ownership, visibility, migration-state, and role enums", async () => {
    await expect(store.setMode("t1", "unsafe" as never)).rejects.toThrow();
    await expect(store.put(record({ owner_type: "service" as never }))).rejects.toThrow();
    await expect(store.put(record({ visibility: "public" as never }))).rejects.toThrow();
    await expect(store.put(record({ migration_state: "approved" as never }))).rejects.toThrow();
    await expect(store.setKeyRole("t1", "key", "root" as never)).rejects.toThrow();
  });

  function legacyTables() {
    for (const table of ["agents", "sessions", "files", "memory_stores", "vaults"]) {
      raw.exec(`CREATE TABLE ${table} (id TEXT, tenant_id TEXT, config TEXT)`);
    }
  }

  it("handles older schemas with no creator columns and never trusts config", async () => {
    legacyTables();
    raw.prepare("INSERT INTO agents VALUES (?, ?, ?)").run("old", "t1", JSON.stringify({ created_by_type: "user", created_by_id: "spoof" }));
    const report = await new ResourceAccessStore(sql).backfill("t1");
    expect(report.resources).toEqual([record({ resource_id: "old", owner_type: null, owner_id: null, migration_state: "needs_review" })]);
    expect(report.unresolved).toBe(1);
    expect(report.warnings).toEqual(["KV not supplied; skills were not scanned"]);
  });

  it("paginates KV skills, uses key identity, and reports malformed metadata", async () => {
    legacyTables();
    await kv.put("t:t1:skill:one", JSON.stringify({ id: "spoof", created_by_type: "api_key", created_by_id: "revoked" }));
    await kv.put("t:t1:skill:two", "invalid-json");
    await kv.put("t:t1:skillver:one:1", "{}");
    await kv.put("t:t2:skill:foreign", "{}");
    vi.spyOn(kv, "list")
      .mockResolvedValueOnce({ keys: [{ name: "t:t1:skill:one" }], list_complete: false, cursor: "next" })
      .mockResolvedValueOnce({ keys: [{ name: "t:t1:skill:two" }, { name: "t:t1:skill:deleted" }], list_complete: true });
    const report = await store.backfill("t1");
    expect(kv.list).toHaveBeenLastCalledWith({ prefix: "t:t1:skill:", cursor: "next" });
    expect(report.inserted).toBe(2);
    expect(report.unresolved).toBe(1);
    expect(report.warnings).toEqual(["Invalid skill metadata: t:t1:skill:two"]);
    expect(await store.get("t1", "skill", "one")).toEqual(record({ resource_type: "skill", resource_id: "one", owner_type: "api_key", owner_id: "revoked" }));
    expect(await store.getKeyRole("t1", "revoked")).toBeNull();
    expect((await store.backfill("t1")).inserted).toBe(0);
    expect((await store.report("t2")).resources).toEqual([]);
  });

  it("fails an incomplete KV scan and permits a safe retry", async () => {
    legacyTables();
    vi.spyOn(kv, "list").mockResolvedValueOnce({ keys: [], list_complete: false });
    await expect(store.backfill("t1")).rejects.toThrow("did not advance");
    expect((await store.backfill("t1")).scanned).toBe(0);
  });

  it("requires explicit resolution for both legacy and known system skill creators", async () => {
    legacyTables();
    for (const id of ["legacy", "anthropic"]) {
      await kv.put(`t:t1:skill:${id}`, JSON.stringify({ created_by_type: "system", created_by_id: id }));
    }
    const result = await store.backfill("t1");
    expect(result.unresolved).toBe(2);
    expect(result.records).toEqual(result.resources);
    for (const row of result.records) {
      expect(row).toMatchObject({ owner_type: "system", visibility: "private", migration_state: "needs_review" });
    }
    const approved = { ...result.records[0]!, migration_state: "resolved" as const };
    await store.put(approved);
    expect((await store.backfill("t1")).unresolved).toBe(1);
    expect(await store.get("t1", "skill", approved.resource_id)).toEqual(approved);
  });

  it("reads nested creator metadata without mixing or overriding dedicated creator fields", async () => {
    legacyTables();
    const sources = {
      nested: { created_by: { type: "user", id: "nested-user" } },
      system: { created_by: { type: "system", id: "legacy" } },
      flat: { created_by_type: "api_key", created_by_id: "key", created_by: { type: "user", id: "wrong" } },
      partial: { created_by_type: "user", created_by: { type: "user", id: "wrong" } },
      malformed: { created_by: "user" },
    };
    for (const [id, source] of Object.entries(sources)) await kv.put(`t:t1:skill:${id}`, JSON.stringify(source));
    await store.backfill("t1");
    expect(await store.get("t1", "skill", "nested")).toMatchObject({ owner_type: "user", owner_id: "nested-user", migration_state: "resolved" });
    expect(await store.get("t1", "skill", "system")).toMatchObject({ owner_type: "system", owner_id: "legacy", migration_state: "needs_review" });
    expect(await store.get("t1", "skill", "flat")).toMatchObject({ owner_type: "api_key", owner_id: "key" });
    expect(await store.get("t1", "skill", "partial")).toMatchObject({ owner_type: "user", owner_id: null, migration_state: "needs_review" });
    expect(await store.get("t1", "skill", "malformed")).toMatchObject({ owner_type: null, owner_id: null, migration_state: "needs_review" });
  });
});

describe("resource backfill against actual Node SQLite migrations", () => {
  let raw: DatabaseSync | undefined;
  afterEach(() => raw?.close());

  it("backfills all SQL resource kinds, retains inactive IDs, and preserves approved access", async () => {
    raw = new DatabaseSync(":memory:");
    raw.exec("PRAGMA foreign_keys = OFF");
    const sql = sqliteClient(raw);
    const migrations = new URL("../migrations-sqlite/", import.meta.url);
    // Apply the actual resource baseline and ownership migration. Unrelated
    // vault/schedule migrations are outside this store's schema contract.
    for (const tag of ["0000_consolidated", "0007_brainy_paladin"]) {
      await sql.exec(readFileSync(new URL(`${tag}.sql`, migrations), "utf8"));
    }
    await sql.exec(`
      INSERT INTO tenant (id, name, "createdAt", "updatedAt") VALUES ('t1', 'Existing workspace', 0, 0);
      INSERT INTO agents (id,tenant_id,config,version,created_at,created_by_type,created_by_id,archived_at)
        VALUES ('a1','t1','{}',1,0,'user','deleted-user',1), ('foreign','t2','{}',1,0,'user','other',NULL);
      INSERT INTO sessions (id,tenant_id,status,created_at,created_by_type,created_by_id,terminated_at)
        VALUES ('s1','t1','terminated',0,'api_key','revoked-key',1);
      INSERT INTO files (id,tenant_id,scope,filename,media_type,size_bytes,r2_key,created_at,created_by_type,created_by_id)
        VALUES ('f1','t1','session','x','text/plain',0,'x',0,'service','old-service');
      INSERT INTO memory_stores (id,tenant_id,name,created_at,created_by_type,created_by_id)
        VALUES ('m1','t1','missing',0,NULL,NULL), ('m2','t1','system',0,'system','seed'),
          ('m3','t1','partial',0,'user','   ');
    `);
    const store = new ResourceAccessStore(sql, new InMemoryKvStore());
    const first = await store.migrate("t1");
    expect(first.counts).toEqual({ total: 6, resolved: 2, needs_review: 4, by_type: { agent: 1, agent_package: 0, session: 1, file: 1, artifact: 0, memory_store: 3, skill: 0, vault: 0 } });
    expect(first.inserted).toBe(6);
    expect(first.resources.every((r) => r.visibility === "private")).toBe(true);
    expect(await store.get("t1", "agent", "a1")).toEqual(record({ owner_id: "deleted-user" }));
    expect(await store.get("t1", "file", "f1")).toEqual(record({ resource_type: "file", resource_id: "f1", owner_type: null, owner_id: "old-service", migration_state: "needs_review" }));
    expect(await store.getKeyRole("t1", "revoked-key")).toBeNull();
    expect(await store.getMode("t1")).toBe("legacy");
    const approved = record({ resource_type: "memory_store", resource_id: "m1", visibility: "workspace" });
    await store.put(approved);
    await store.setMode("t1", "enforce");
    const second = await store.backfill("t1");
    expect(second.inserted).toBe(0);
    expect(second.existing).toBe(6);
    expect(second.unresolved).toBe(3);
    expect(await store.get("t1", "memory_store", "m1")).toEqual(approved);
    expect(await store.getMode("t1")).toBe("enforce");
    expect((await store.report("t2")).resources).toEqual([]);
    expect(await sql.prepare("SELECT created_by_id FROM agents WHERE id = 'a1'").first()).toEqual({ created_by_id: "deleted-user" });
  });
});

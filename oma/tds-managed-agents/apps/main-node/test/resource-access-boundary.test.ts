import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { Client } from "../../../packages/sdk/src/client";
import { SkillsResource } from "../../../packages/sdk/src/resources/skills";
import { createSkillDeletionCheck, createSkillReferenceLookup } from "../src/lib/skill-references.js";
import { SessionsResource } from "../../../packages/sdk/src/resources/sessions";
import type { AuthActor } from "@open-managed-agents/auth";
import type { SqlClient, SqlStatement } from "@open-managed-agents/sql-client";
import { InMemoryKvStore } from "@open-managed-agents/kv-store";
import { NodeResourceAccess } from "../src/lib/resource-access.js";
import { ResourceAccessStore, type ResourceType } from "../src/lib/resource-access-store.js";
import { buildResourceAccessRoutes } from "../src/routes/resource-access.js";
import { buildSessionMemoryStoreRoutes } from "../src/routes/session-memory-stores.js";
import { buildSkillsRoutes } from "../src/routes/skills.js";
import { ensureSchema as ensureEventLogSchema, SqlEventLog } from "@open-managed-agents/event-log/sql";
import type { SessionEvent } from "@open-managed-agents/api-types";
import type { SessionRow } from "@open-managed-agents/sessions-store";
import { NodeSessionResponseFeedbackStore } from "../src/lib/node-session-response-feedback.js";
import { buildSessionResponseFeedbackRoutes } from "../src/routes/session-response-feedback.js";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store/adapters/in-memory";

const aliases = ["/v1", "/v1/oma"] as const;
const paths = { agent: "agents", session: "sessions", file: "files", artifact: "artifacts", skill: "skills", memory_store: "memory_stores", vault: "vaults" } as const;
const resourceTables = { ...paths, artifact: "saved_artifacts" } as const;
const types = Object.keys(paths) as ResourceType[];
type Vars = { Variables: { tenant_id: string; auth_actor?: AuthActor } };

/** SQLite owns all authorization state and actual Memory Store binding writes.
 * Probe handlers deliberately do no authorization: reaching one proves that the
 * public boundary allowed dispatch. Production access/binding routes are mounted
 * before those probes, under both public prefixes. No policy functions are mocked.
 */
describe("Node resource access public boundary (real SQLite)", () => {
  let db: DatabaseSync;
  let sql: SqlClient;
  let kv: InMemoryKvStore;
  let store: ResourceAccessStore;
  let boundary: NodeResourceAccess;
  let app: Hono<Vars>;
  let actor: AuthActor | undefined;
  let tenant: string;
  let reached: string[];

  const asUser = (id: string) => { actor = { type: "user", id }; };
  const asKey = (id = "key") => { actor = { type: "api_key", id, name: "Test key" }; };
  const request = (path: string, method = "GET", body?: unknown, contentType = "application/json") =>
    app.request(path, { method, ...(body === undefined ? {} : {
      headers: { "content-type": contentType }, body: JSON.stringify(body),
    }) });
  const bindings = () => db.prepare("SELECT session_id, store_id, access FROM session_memory_stores ORDER BY store_id").all();
  const audits = () => db.prepare("SELECT operation, actor_type, actor_id, details_json FROM access_audit").all();

  async function seed(type: ResourceType, id: string, owner = "operator", visibility: "private" | "workspace" = "private", tenantId = "t1", ownerType: "user" | "api_key" = "user") {
    if (type === "skill") {
      const value = JSON.stringify({ id, created_by: { type: ownerType, id: owner } });
      await kv.put(`t:${tenantId}:skill:${id}`, value);
      db.prepare("INSERT INTO kv_entries VALUES ('default', ?, ?, NULL)").run(`t:${tenantId}:skill:${id}`, value);
    } else {
      db.prepare(`INSERT INTO ${resourceTables[type]} (id, tenant_id, created_by_type, created_by_id) VALUES (?, ?, ?, ?)`)
        .run(id, tenantId, ownerType, owner);
    }
    await store.register({ tenant_id: tenantId, resource_type: type, resource_id: id,
      owner_type: ownerType, owner_id: owner, visibility, migration_state: "resolved" });
  }

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    const statement = (query: string, params: unknown[] = []): SqlStatement => ({
      bind: (...values) => statement(query, values),
      async first<T>() { return (db.prepare(query).get(...params as never[]) as T | undefined) ?? null; },
      async all<T>() { return { results: db.prepare(query).all(...params as never[]) as T[] }; },
      async run() { return { meta: { changes: Number(db.prepare(query).run(...params as never[]).changes) } }; },
    });
    sql = {
      prepare: query => statement(query),
      exec: async query => { db.exec(query); },
      async batch(statements) {
        db.exec("BEGIN");
        try {
          const results = [];
          for (const s of statements) results.push({ meta: (await s.run()).meta });
          db.exec("COMMIT"); return results;
        }
        catch (error) { db.exec("ROLLBACK"); throw error; }
      },
    };
    db.exec(`CREATE TABLE tenant (id TEXT PRIMARY KEY);
      INSERT INTO tenant VALUES ('t1'), ('t2');
      CREATE TABLE membership (tenant_id TEXT, user_id TEXT, role TEXT);
      INSERT INTO membership VALUES ('t1','operator','operator'), ('t1','member','member'),
        ('t1','admin','admin'), ('t1','owner','owner'), ('t2','foreign','owner');
      CREATE TABLE api_keys (id TEXT PRIMARY KEY, tenant_id TEXT, user_id TEXT, name TEXT, prefix TEXT, hash TEXT, created_at INTEGER, revoked_at INTEGER);
      INSERT INTO api_keys VALUES ('key','t1','admin','Key','oma_','SECRET-HASH',1,NULL),
        ('unassigned','t1','owner','Unassigned','oma_','SECRET-UNASSIGNED',1,NULL),
        ('foreign-key','t2','foreign','Foreign','oma_','SECRET-FOREIGN',1,NULL);
      CREATE TABLE kv_entries (tenant_id TEXT, key TEXT, value TEXT, expires_at INTEGER);
      CREATE TABLE session_memory_stores (session_id TEXT, store_id TEXT, access TEXT, mount_path TEXT,
        instructions TEXT, created_at INTEGER, PRIMARY KEY(session_id, store_id));`);
    for (const table of ["agents", "sessions", "files", "saved_artifacts", "memory_stores", "vaults"]) {
      db.exec(`CREATE TABLE ${table} (id TEXT, tenant_id TEXT, created_by_type TEXT, created_by_id TEXT,
        scope_type TEXT, scope_id TEXT, PRIMARY KEY(tenant_id,id))`);
    }
    for (const [table, id] of [["environments", "workspace-environment"], ["model_cards", "workspace-card"]]) {
      db.exec(`CREATE TABLE ${table} (id TEXT, tenant_id TEXT, PRIMARY KEY(tenant_id,id))`);
      db.prepare(`INSERT INTO ${table} VALUES (?, 't1'), ('foreign', 't2')`).run(id);
    }
    db.prepare("INSERT INTO vaults (id, tenant_id) VALUES ('workspace-vault', 't1')").run();
    kv = new InMemoryKvStore();
    store = new ResourceAccessStore(sql, kv);
    await store.ensureSchema();
    await store.setMode("t1", "enforce");
    await store.setKeyRole("t1", "key", "member");
    for (const type of types) {
      await seed(type, "own");
      await seed(type, "private", "other");
      await seed(type, "shared", "other", "workspace");
      await seed(type, "foreign", "foreign", "workspace", "t2");
      await seed(type, "key-owned", "key", "private", "t1", "api_key");
    }
    tenant = "t1"; asUser("operator"); reached = [];
    boundary = new NodeResourceAccess(store, sql, kv);
    app = new Hono<Vars>();
    app.use("*", async (c, next) => { c.set("tenant_id", tenant); c.set("auth_actor", actor); await next(); });
    app.use("*", boundary.middleware());
    for (const prefix of aliases) {
      app.route(`${prefix}/access`, buildResourceAccessRoutes({ store, sql,
        context: (tenantId, principal) => boundary.context(tenantId, principal) }));
      const actualBindings = new Hono<Vars>();
      actualBindings.use("/:id/memory_stores", async (c, next) => { reached.push(c.req.path); await next(); });
      actualBindings.route("/", buildSessionMemoryStoreRoutes({ sql,
        memoryStoreExists: async ({ tenantId, storeId }) => !!await sql.prepare("SELECT id FROM memory_stores WHERE tenant_id = ? AND id = ?").bind(tenantId, storeId).first(),
      }));
      app.route(`${prefix}/sessions`, actualBindings);
      app.get(`${prefix}/sessions/:id`, c => {
        reached.push(c.req.path);
        return c.json({
        id: c.req.param("id"), title: "Example run",
        agent: { id: "agent", name: "Agent", system: "private prompt" },
        metadata: { private: true },
        });
      });
      app.get(`${prefix}/sessions/:id/events`, c => c.json({
        data: [
          { seq: 1, type: "agent.tool_result", content: [{ type: "text", text: "tool data" }] },
          { seq: 2, type: "agent.message", content: [{ type: "text", text: "Example" }, { type: "image" }] },
        ],
        has_more: true,
        next_page: "seq_2",
      }));
      for (const [type, path] of Object.entries(paths)) {
        app.get(`${prefix}/${path}`, c => {
          reached.push(c.req.path);
          return c.json({ data: ["own", "private", "shared", "foreign", "missing"].map(id => ({ id })) });
        });
        app.post(`${prefix}/${path}`, async c => {
          reached.push(c.req.path);
          if (c.req.header("content-type")?.includes("multipart/form-data")) await c.req.formData();
          else await c.req.json();
          if (type !== "skill") db.prepare(`INSERT OR IGNORE INTO ${resourceTables[type as keyof typeof resourceTables]} (id, tenant_id) VALUES ('new', ?)`).run(tenant);
          return c.json({ id: "new" }, 201);
        });
        app.all(`${prefix}/${path}/:id/*`, c => { reached.push(c.req.path); return c.json({ accepted: true }); });
        app.all(`${prefix}/${path}/:id`, c => { reached.push(c.req.path); return c.json({ id: c.req.param("id") }); });
      }
      for (const path of ["api_keys", "me", "tenants", "org", "runtimes", "model_cards", "environments"]) {
        app.all(`${prefix}/${path}`, c => { reached.push(c.req.path); return c.json({ accepted: true }); });
        app.all(`${prefix}/${path}/*`, c => { reached.push(c.req.path); return c.json({ accepted: true }); });
      }
    }
  });
  afterEach(() => db.close());

  it("lets each Session reader edit only their feedback for completed replies", async () => {
    // Use the actual SQL event projection and permission middleware. Only the
    // resolved request identity and immutable Session snapshots are fixtures.
    db.exec(`
      CREATE TABLE agent_schedule_runs (tenant_id TEXT, session_id TEXT, schedule_id TEXT, agent_id TEXT);
      CREATE TABLE agent_schedules (tenant_id TEXT, id TEXT, agent_id TEXT);
      CREATE TABLE session_branch_execution_boundaries (session_id TEXT PRIMARY KEY, inherited_through_seq INTEGER);
      ALTER TABLE sessions ADD COLUMN agent_id TEXT;
      UPDATE sessions SET agent_id = 'agent-pinned';
      PRAGMA foreign_keys = OFF;
    `);
    await ensureEventLogSchema(sql);
    const feedbackStore = new NodeSessionResponseFeedbackStore(sql);
    await feedbackStore.ensureSchema("sqlite");
    const log = new SqlEventLog(sql, "shared", () => {});
    const reply = (text: string): SessionEvent => ({ type: "agent.message", content: [{ type: "text", text }] });
    const events: SessionEvent[] = [
      { type: "session.status_running" },
      reply("First complete response"),
      { type: "session.status_idle" }, // A historical completion without stop_reason.
      { type: "session.status_running" },
      reply("Working on it"),
      { type: "session.status_idle", stop_reason: { type: "requires_action" } },
      { type: "session.status_running" },
      reply("Second complete response"),
      { type: "session.status_idle", stop_reason: { type: "end_turn" } },
      { type: "session.status_idle", stop_reason: { type: "end_turn" } }, // Idle replay.
      { type: "session.status_running" },
      reply("Still streaming the answer"),
    ];
    for (const event of events) await log.appendAsync(event);
    const actual = new Hono<Vars>();
    actual.use("*", async (c, next) => { c.set("tenant_id", tenant); c.set("auth_actor", actor); await next(); });
    actual.use("*", boundary.middleware());
    actual.route("/v1/sessions", buildSessionResponseFeedbackRoutes({
      store: feedbackStore,
      getReadableSession: async (tenantId, sessionId) => {
        const row = await boundary.source(tenantId, "session", sessionId);
        return row ? { ...row, agent_snapshot: { version: 4 } } as SessionRow : null;
      },
    }));
    const server = serve({ fetch: actual.fetch, port: 0, hostname: "127.0.0.1" });
    await new Promise<void>((done) => server.once("listening", done));
    try {
      const address = server.address() as AddressInfo;
      const sdk = new SessionsResource(new Client({ apiKey: "fixture", baseUrl: `http://127.0.0.1:${address.port}` }));
      asUser("member");
      expect(await sdk.listResponseFeedback("shared")).toEqual({
        responses: [{ response_seq: 2, feedback: null }, { response_seq: 8, feedback: null }],
      });
      const first = await sdk.setResponseFeedback("shared", 2, { rating: "unhelpful", reason: "Missing a date." });
      const edited = await sdk.setResponseFeedback("shared", 2, { rating: "helpful" });
      expect(edited).toEqual({ ...first, rating: "helpful", updated_at: expect.any(String) });
      const later = await sdk.setResponseFeedback("shared", 8, { rating: "helpful" });
      expect(await sdk.listResponseFeedback("shared")).toEqual({
        responses: [{ response_seq: 2, feedback: edited }, { response_seq: 8, feedback: later }],
      });
      await expect(sdk.setResponseFeedback("shared", 2, { rating: "bad" } as never)).rejects.toMatchObject({ status: 400 });
      await expect(sdk.setResponseFeedback("shared", 2, { rating: "helpful", reason: "x".repeat(4001) })).rejects.toMatchObject({ status: 400 });
      await expect(sdk.setResponseFeedback("shared", 2.5, { rating: "helpful" })).rejects.toMatchObject({ status: 400 });
      for (const invalidSeq of [3, 5, 6, 10, 12, 99]) {
        await expect(sdk.setResponseFeedback("shared", invalidSeq, { rating: "helpful" })).rejects.toMatchObject({ status: 404 });
      }
      await expect(sdk.setResponseFeedback("private", 2, { rating: "helpful" })).rejects.toMatchObject({ status: 404 });
      tenant = "t2";
      asUser("foreign");
      await expect(sdk.listResponseFeedback("shared")).rejects.toMatchObject({ status: 404 });
      await expect(sdk.setResponseFeedback("shared", 2, { rating: "helpful" })).rejects.toMatchObject({ status: 404 });

      tenant = "t1";
      asUser("admin");
      expect((await sdk.listResponseFeedback("shared")).responses[0]?.feedback).toBeNull();
      const adminFeedback = await sdk.setResponseFeedback("shared", 2, { rating: "unhelpful", reason: "Admin feedback" });
      expect(adminFeedback.author).toEqual({ type: "user", id: "admin" });
      asKey("key");
      expect((await sdk.listResponseFeedback("shared")).responses[0]?.feedback).toBeNull();
      const other = await sdk.setResponseFeedback("shared", 2, { rating: "unhelpful", reason: "Key feedback" });
      expect(other.author).toEqual({ type: "api_key", id: "key" });

      asUser("member");
      expect((await sdk.listResponseFeedback("shared")).responses[0]?.feedback).toEqual(edited);
      expect(await sdk.setResponseFeedback("shared", 2, { rating: "helpful", reason: null })).toMatchObject({
        author: { type: "user", id: "member" }, reason: null,
      });
      await store.setMode("t1", "shadow");
      await expect(sdk.listResponseFeedback("shared")).rejects.toMatchObject({ status: 404 });
      await expect(sdk.setResponseFeedback("shared", 2, { rating: "helpful" })).rejects.toMatchObject({ status: 404 });
      await store.setMode("t1", "enforce");
      const access = await store.get("t1", "session", "shared");
      await store.put({ ...access!, visibility: "private" });
      await expect(sdk.listResponseFeedback("shared")).rejects.toMatchObject({ status: 404 });
      await expect(sdk.setResponseFeedback("shared", 2, { rating: "helpful" })).rejects.toMatchObject({ status: 404 });

      db.prepare("DELETE FROM sessions WHERE tenant_id = 't1' AND id = 'shared'").run();
      await expect(feedbackStore.getForResponse({
        tenantId: "t1", sessionId: "shared", responseSeq: 2, actor: { type: "user", id: "member" },
      })).resolves.toBeNull();
    } finally {
      await new Promise<void>((done, reject) => server.close((error) => error ? reject(error) : done()));
    }
  });

  for (const prefix of aliases) describe(prefix, () => {
    it("applies Skill creation authorization to GitHub preview and installation", async () => {
      const actual = new Hono<Vars>();
      actual.use("*", async (c, next) => { c.set("tenant_id", tenant); c.set("auth_actor", actor); await next(); });
      actual.use("*", boundary.middleware());
      actual.route(`${prefix}/skills`, buildSkillsRoutes({ kv, filesBlob: new InMemoryBlobStore() }));
      asUser("member");
      const preview = await actual.request(`${prefix}/skills/github/preview`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "https://not-github.example/repo" }) });
      expect(preview.status).toBe(400);
      const shared = await actual.request(`${prefix}/skills/github/install`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "example/repo", visibility: "workspace" }) });
      expect(shared.status).toBe(403);
      actor = undefined;
      const anonymous = await actual.request(`${prefix}/skills/github/preview`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "example/repo" }) });
      expect(anonymous.status).toBe(403);
    });
    it.each(["evals", "evaluation-plans", "workflow-runs", "workflow-runs/catalog"])("restricts enabled experimental aggregate %s", async path => {
      for (const role of ["member", "operator"]) {
        asUser(role);
        expect((await request(`${prefix}/${path}`)).status).toBe(path.includes("/") ? 404 : 403);
        expect((await request(`${prefix}/${path}`, "POST", {})).status).toBe(403);
      }
      expect(reached).toEqual([]);
    });
    it("authorizes the exact Memory Store ID persisted, not an alternate supplied field", async () => {
      expect((await request(`${prefix}/sessions/own/memory_stores`, "POST", {
        memory_store_id: "own", store_id: "private", access: "read_write",
      })).status).toBe(403);
      expect(bindings()).toEqual([]);
      expect(reached).toEqual([]);
    });

    it.each(["events", "messages"])("checks File references before dispatching %s", async endpoint => {
      for (const id of ["private", "foreign", "missing", "own", "shared"]) {
        for (const type of ["image", "document"]) {
          reached.length = 0;
          const content = [{ type, source: { type: "file", file_id: id } }];
          const body = endpoint === "events" ? { events: [{ type: "user.message", content }] } : { content };
          const allowed = id === "own" || id === "shared";
          expect((await request(`${prefix}/sessions/own/${endpoint}`, "POST", body)).status).toBe(allowed ? 200 : 403);
          expect(reached.length).toBe(allowed ? 1 : 0);
        }
      }
    });

    it("checks nested tool result, rubric and internal mounting references", async () => {
      for (const event of [
        { type: "user.custom_tool_result", content: [{ type: "tool_result", content: [{ type: "image", source: { type: "file", file_id: "private" } }] }] },
        { type: "user.define_outcome", rubric: { type: "file", file_id: "private" } },
        { type: "user.message", content: [], _mount_file_ids: ["private"] },
      ]) {
        expect((await request(`${prefix}/sessions/own/events`, "POST", { events: [event] })).status).toBe(403);
      }
      expect(reached).toEqual([]);
    });
    it.each(types)("reads own/shared %s; denies private/foreign/missing before handler", async type => {
      for (const id of ["own", "shared", "private", "foreign", "missing"]) {
        reached.length = 0;
        const response = await request(`${prefix}/${paths[type]}/${id}`);
        const allowed = id === "own" || id === "shared";
        expect(response.status, id).toBe(allowed ? 200 : 404);
        expect(reached.length, id).toBe(allowed ? 1 : 0);
      }
    });

    it.each(types)("allows only own %s mutation for operator", async type => {
      for (const method of ["POST", "PUT", "DELETE"]) for (const id of ["own", "shared", "private", "foreign"]) {
        reached.length = 0;
        expect((await request(`${prefix}/${paths[type]}/${id}`, method, method === "DELETE" ? undefined : {})).status)
          .toBe(id === "own" ? 200 : 403);
        expect(reached.length).toBe(id === "own" ? 1 : 0);
        // DELETE removes access metadata; reconstruct the next matrix cell explicitly.
        if (method === "DELETE" && id === "own") expect(await store.get("t1", type, id)).toBeNull();
      }
    });

    it.each(["", "/outputs", "/outputs/result", "/outputs/artifacts/artifact-aaa", "/events/stream", "/events", "/files", "/threads/thread/events/stream"])(
      "denies private session read %s before handler/stream opens", async suffix => {
        const response = await request(`${prefix}/sessions/private${suffix}`);
        expect(response.status).toBe(404); expect(reached).toEqual([]);
        expect(await response.text()).not.toContain("accepted");
      },
    );

    it("authorizes output collection by Session owner and independent API Key role", async () => {
      expect((await request(`${prefix}/sessions/private/outputs/collect`, "POST", { relative_path: "report.bin" })).status).toBe(403);
      expect((await request(`${prefix}/sessions/private/outputs/collect-directory`, "POST")).status).toBe(403);
      expect(reached).toEqual([]);
      expect((await request(`${prefix}/sessions/own/outputs/collect`, "POST", { relative_path: "report.bin" })).status).toBe(200);
      expect((await request(`${prefix}/sessions/own/outputs/collect-directory`, "POST")).status).toBe(200);
      reached.length = 0;
      asKey("key");
      expect((await request(`${prefix}/sessions/own/outputs/collect`, "POST", { relative_path: "report.bin" })).status).toBe(403);
      expect((await request(`${prefix}/sessions/own/outputs/collect-directory`, "POST")).status).toBe(403);
      expect(reached).toEqual([]);
      expect((await request(`${prefix}/sessions/key-owned/outputs/collect`, "POST", { relative_path: "report.bin" })).status).toBe(200);
      expect((await request(`${prefix}/sessions/key-owned/outputs/collect-directory`, "POST")).status).toBe(200);
    });

    it("accepts SDK directory collection over Node HTTP while preserving JSON and ownership checks", async () => {
      const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("listening", resolve);
          server.once("error", reject);
        });
        const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        const sdk = new SessionsResource(new Client({
          apiKey: "test", baseUrl,
          // Exercise both supported public aliases through the same SDK method.
          fetch: (input, init) => fetch(String(input).replace(`${baseUrl}/v1/`, `${baseUrl}${prefix}/`), init),
        }));
        await expect(sdk.outputs.collectDirectory("own")).resolves.toMatchObject({ accepted: true });
        await expect(sdk.outputs.collectDirectory("private")).rejects.toMatchObject({ status: 403 });
        reached.length = 0;
        for (const body of ["{", "[]", "null"]) {
          const response = await fetch(`${baseUrl}${prefix}/sessions/own/outputs/collect-directory`, {
            method: "POST", headers: { "content-type": "application/json" }, body,
          });
          expect(response.status).toBe(400);
        }
        expect(reached).toEqual([]);
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });

    it("permits shared session reads but prevents execution", async () => {
      asUser("admin");
      expect((await request(`${prefix}/access/resources/session/private`, "PATCH", { visibility: "workspace" })).status).toBe(200);
      asUser("member");
      const baseUrl = "http://oma.test";
      const sdk = new SessionsResource(new Client({
        baseUrl, apiKey: "test",
        fetch: async (input, init) => app.fetch(new Request(String(input).replace(`${baseUrl}/v1/`, `${baseUrl}${prefix}/`), init)),
      }));
      await expect(sdk.get("private")).resolves.toMatchObject({
        title: "Example run", read_only: true, visibility: "workspace", agent: { system: null },
      });
      await expect(sdk.list()).resolves.toMatchObject({
        data: expect.arrayContaining([{ id: "private", read_only: true, visibility: "workspace",
          migration_state: "resolved", owner: { type: "user", id: "other" },
          resources: [], outcome_evaluations: [], usage: {} }]),
      });
      await expect(sdk.events("private")).resolves.toEqual({
        data: [{ seq: 2, type: "agent.message", data: { type: "agent.message", content: [{ type: "text", text: "Example" }] } }],
        has_more: true,
        next_page: "seq_2",
      });
      for (const suffix of ["events/stream", "outputs", "resources", "llm-calls/1"]) {
        expect((await request(`${prefix}/sessions/private/${suffix}`)).status).toBe(404);
      }
      expect((await request(`${prefix}/sessions/private/archive`, "POST", {})).status).toBe(403);
      asUser("admin");
      expect((await request(`${prefix}/access/resources/session/private`, "PATCH", { visibility: "private" })).status).toBe(200);
      asUser("member");
      await expect(sdk.events("private")).rejects.toMatchObject({ status: 404 });
      for (const suffix of ["events", "exec", "interrupt", "messages"]) {
        reached.length = 0;
        expect((await request(`${prefix}/sessions/shared/${suffix}`, "POST", {})).status).toBe(403);
        expect(reached).toEqual([]);
      }
    });

    it.each(["application/json", "text/plain", "application/vnd.test+json"])("checks bindings for %s", async contentType => {
      for (const body of [{ skills: [{ skill_id: "private" }] }, { callable_agents: [{ id: "private" }] },
        { multiagent: { type: "coordinator", agents: ["private"] } }, { _oma: { runtime_binding: { runtime_id: "r1" } } }]) {
        expect((await request(`${prefix}/agents/own`, "PUT", body, contentType)).status).toBe(403);
      }
      expect(reached).toEqual([]);
      expect((await request(`${prefix}/agents/own`, "PUT", { skills: [{ skill_id: "shared" }] }, contentType)).status).toBe(200);
    });

    it.each([null, [], "text", 4])("rejects invalid update shape %j", async body => {
      expect((await request(`${prefix}/agents/own`, "PUT", body)).status).toBe(400);
      expect(reached).toEqual([]);
    });

    it("does not let an absent body bypass instance authorization", async () => {
      expect((await request(`${prefix}/agents/private`, "PUT")).status).toBe(403);
      expect(reached).toEqual([]);
    });

    it.each(["read_only", "read_write", undefined] as const)("persists only authorized binding access=%s", async access => {
      for (const id of ["own", "shared", "private", "foreign"]) {
        reached.length = 0;
        const response = await request(`${prefix}/sessions/own/memory_stores`, "POST", { store_id: id, access });
        const allowed = id === "own" || (id === "shared" && access === "read_only");
        expect(response.status, id).toBe(allowed ? 201 : 403);
        expect(reached.length, id).toBe(allowed ? 1 : 0);
      }
      expect(bindings()).toEqual([
        { session_id: "own", store_id: "own", access: access ?? "read_write" },
        ...(access === "read_only" ? [{ session_id: "own", store_id: "shared", access }] : []),
      ]);
    });

    it("cannot upgrade an existing shared read-only binding by omitting access", async () => {
      expect((await request(`${prefix}/sessions/own/memory_stores`, "POST", { store_id: "shared", access: "read_only" })).status).toBe(201);
      reached.length = 0;
      expect((await request(`${prefix}/sessions/own/memory_stores`, "POST", { store_id: "shared" })).status).toBe(403);
      expect(reached).toEqual([]);
      expect(bindings()).toEqual([{ session_id: "own", store_id: "shared", access: "read_only" }]);
    });

    it.each(["text/plain", "application/vnd.test+json"])("denies real binding bypass with %s", async contentType => {
      expect((await request(`${prefix}/sessions/own/memory_stores`, "POST", { store_id: "private", access: "read_write" }, contentType)).status).toBe(403);
      expect(bindings()).toEqual([]); expect(reached).toEqual([]);
    });

    it("checks resource replacement targets and missing IDs", async () => {
      for (const body of [{ type: "file", file_id: "private" }, { type: "memory_store", memory_store_id: "shared", access: "read_write" },
        { type: "memory_store", access: "read_only" }]) {
        expect((await request(`${prefix}/sessions/own/resources/binding`, "POST", body)).status).toBe(403);
      }
      expect(reached).toEqual([]);
    });

    it.each(["member", "operator"])("checks agent and resource use on %s session creation", async role => {
      asUser(role);
      for (const body of [
        { agent: "private" }, { agent: "foreign" }, {},
        { agent: "shared", resources: [{ type: "file", file_id: "private" }] },
        { agent: "shared", resources: [{ type: "memory_store", memory_store_id: "shared" }] },
      ]) expect((await request(`${prefix}/sessions`, "POST", body)).status).toBe(403);
      expect(reached).toEqual([]);
      expect(await store.get("t1", "session", "new")).toBeNull();
      expect((await request(`${prefix}/sessions`, "POST", {
        agent: { id: "shared" }, environment_id: "workspace-environment", vault_ids: ["shared"],
        resources: [{ type: "file", file_id: "shared" }, { type: "memory_store", memory_store_id: "shared", access: "read_only" }],
      })).status).toBe(201);
      expect(await store.get("t1", "session", "new")).toMatchObject({ owner_type: "user", owner_id: role, visibility: "private" });
    });

    it("checks infrastructure binding existence and tenant without requiring admin use", async () => {
      for (const body of [
        { environment_id: "foreign" }, { environment: { id: "foreign" } },
        { environment_id: "missing" }, { vault_ids: ["foreign"] }, { vault_ids: ["missing"] },
      ]) expect((await request(`${prefix}/sessions`, "POST", { agent: "shared", ...body })).status).toBe(403);
      for (const card of ["foreign", "missing"]) {
        expect((await request(`${prefix}/agents/own`, "PUT", { model_card_id: card })).status).toBe(403);
        expect((await request(`${prefix}/agents/own`, "PUT", { aux_model_card_id: card })).status).toBe(403);
      }
      expect(reached).toEqual([]);
      expect((await request(`${prefix}/agents/own`, "PUT", { model_card_id: "workspace-card" })).status).toBe(200);
    });

    it("filters resource lists by instance access without leaking foreign IDs", async () => {
      for (const type of types) {
        const response = await request(`${prefix}/${paths[type]}`);
        expect(response.status).toBe(200);
        const result = await response.json() as { data: Array<{ id: string; visibility: string; owner: { type: string; id: string } }> };
        expect(result.data.map((r: { id: string }) => r.id)).toEqual(["own", "shared"]);
        expect(result.data[0]).toMatchObject({ visibility: "private", owner: { type: "user", id: "operator" } });
      }
    });

    it("revokes inherited visibility after ownership transfer on the actual management route", async () => {
      asUser("admin");
      expect((await request(`${prefix}/access/resources/session/own`, "PATCH", { owner_type: "user", owner_id: "member" })).status).toBe(200);
      asUser("operator"); reached.length = 0;
      expect((await request(`${prefix}/sessions/own/events/stream`)).status).toBe(404);
      expect((await request(`${prefix}/sessions/own/memory_stores`, "POST", { store_id: "own" })).status).toBe(403);
      expect(reached).toEqual([]); expect(bindings()).toEqual([]);
      asUser("member");
      expect((await request(`${prefix}/sessions/own`)).status).toBe(200);
    });

    it("keeps another principal's Vault credentials behind ownership/admin checks", async () => {
      await seed("vault", "vault", "other");
      for (const path of ["vaults/vault/credentials", "vaults/vault/credentials/credential"]) {
        expect((await request(`${prefix}/${path}`)).status).toBe(404);
      }
      expect(reached).toEqual([]);
      asUser("admin");
      expect((await request(`${prefix}/vaults/vault/credentials`, "POST", {})).status).toBe(200);
    });

    it("re-resolves downgraded ownership for ordinary and actual visibility routes", async () => {
      db.prepare("UPDATE membership SET role = 'member' WHERE user_id = 'operator'").run();
      expect((await request(`${prefix}/agents/own`, "PUT", { visibility: "workspace" })).status).toBe(403);
      expect((await request(`${prefix}/access/resources/agent/own`, "PATCH", { visibility: "workspace" })).status).toBe(403);
      expect((await store.get("t1", "agent", "own"))?.visibility).toBe("private");
      expect(audits()).toEqual([]);
    });

    it("registers new owners independently of key creator and preserves replay ownership", async () => {
      asKey();
      expect((await request(`${prefix}/files`, "POST", {})).status).toBe(201);
      expect(await store.get("t1", "file", "new")).toMatchObject({ owner_type: "api_key", owner_id: "key", visibility: "private" });
      asUser("admin");
      expect((await request(`${prefix}/files`, "POST", { visibility: "workspace" })).status).toBe(201);
      expect(await store.get("t1", "file", "new")).toMatchObject({ owner_type: "api_key", owner_id: "key", visibility: "private" });
    });

    it("allows member multipart file creation only in an owned session", async () => {
      asUser("member"); await seed("session", "member-session", "member");
      for (const scope of ["private", "foreign", "member-session"]) {
        reached.length = 0;
        const form = new FormData(); form.set("file", new Blob(["upload bytes"]), "test.txt"); form.set("scope_id", scope);
        const response = await app.request(`${prefix}/files`, { method: "POST", body: form });
        expect(response.status).toBe(scope === "member-session" ? 201 : 403);
        expect(reached.length).toBe(scope === "member-session" ? 1 : 0);
      }
      expect(await store.get("t1", "file", "new")).toMatchObject({ owner_type: "user", owner_id: "member" });
    });

    it.each(["agents", "skills"] as const)("lets a member create a private %s but not a workspace %s", async path => {
      asUser("member");
      expect((await request(`${prefix}/${path}`, "POST", {})).status).toBe(201);
      const type = path === "agents" ? "agent" : "skill";
      expect(await store.get("t1", type, "new")).toMatchObject({
        owner_type: "user", owner_id: "member", visibility: "private",
      });

      reached.length = 0;
      expect((await request(`${prefix}/${path}`, "POST", { visibility: "workspace" })).status).toBe(403);
      expect(reached).toEqual([]);
    });

    it("keeps unprivileged infrastructure operations separate from reads", async () => {
      for (const path of ["model_cards", "environments"]) {
        expect((await request(`${prefix}/${path}`)).status, `${path} read`).toBe(200);
        reached.length = 0;
        expect((await request(`${prefix}/${path}`, "POST", {})).status, `${path} create`).toBe(403);
        expect(reached).toEqual([]);
      }
      expect((await request(`${prefix}/vaults`, "POST", { name: "Personal Vault" })).status).toBe(201);
      expect(await store.get("t1", "vault", "new")).toMatchObject({ owner_type: "user", owner_id: "operator", visibility: "private" });
    });

    it("returns actual management metadata without key hashes or foreign resources", async () => {
      asUser("admin");
      const response = await request(`${prefix}/access`);
      expect(response.status).toBe(200);
      const result = await response.json() as { keys: unknown[]; resources: Array<{ tenant_id: string }> };
      expect(result.keys).toEqual(expect.arrayContaining([expect.objectContaining({ id: "key", role: "member" })]));
      expect(result.resources.every((r: { tenant_id: string }) => r.tenant_id === "t1")).toBe(true);
      expect(JSON.stringify(result)).not.toMatch(/SECRET|"hash"|foreign-key/);
    });
  });

  it("uses live independent key roles, never the human creator role or ownership", async () => {
    asKey();
    expect((await request("/v1/agents", "POST", {})).status).toBe(201);
    expect(await store.get("t1", "agent", "new")).toMatchObject({ owner_type: "api_key", owner_id: "key", visibility: "private" });
    reached.length = 0;
    expect((await request("/v1/agents", "POST", { visibility: "workspace" })).status).toBe(403);
    expect(reached).toEqual([]);
    expect((await request("/v1/files/key-owned")).status).toBe(200);
    expect((await request("/v1/files/own")).status).toBe(404);
    await store.setKeyRole("t1", "key", "operator");
    expect((await request("/v1/agents/key-owned", "PUT", {})).status).toBe(200);
    await store.setKeyRole("t1", "key", "member");
    expect((await request("/v1/agents/key-owned", "PUT", {})).status).toBe(200);
    db.exec("UPDATE api_keys SET revoked_at = 2 WHERE id = 'key'");
    expect((await request("/v1/files/key-owned")).status).toBe(404);
  });

  it.each(["unassigned", "foreign-key"])("denies %s keys despite their creator roles", async id => {
    asKey(id);
    expect((await request("/v1/files/shared")).status).toBe(404);
    expect((await request("/v1/files", "POST", {})).status).toBe(403);
    expect(reached).toEqual([]);
  });

  it.each(["legacy", "shadow", "enforce"] as const)("blocks admin keys on human paths even in %s", async mode => {
    await store.setMode("t1", mode); await store.setKeyRole("t1", "key", "admin"); asKey();
    for (const path of ["api_keys", "me", "tenants", "org", "access"]) {
      expect((await request(`/v1/${path}`)).status).toBe(403);
    }
    expect(reached).toEqual([]);
  });

  it.each(["legacy", "shadow", "enforce"] as const)("implements %s without confusing audit with enforcement", async mode => {
    await store.setMode("t1", mode);
    const response = await request("/v1/agents/private", "PUT", { system: "SECRET-NOT-FOR-AUDIT" });
    expect(response.status).toBe(mode === "enforce" ? 403 : 200);
    expect(reached.length).toBe(mode === "enforce" ? 0 : 1);
    expect(audits()).toHaveLength(mode === "shadow" ? 1 : 0);
    expect(JSON.stringify(audits())).not.toContain("SECRET");
    if (mode === "shadow") expect(audits()[0]).toMatchObject({ operation: "shadow.denied", actor_id: "operator" });
  });

  it.each(types)("denies actorless %s read/create in enforce", async type => {
    actor = undefined;
    expect((await request(`/v1/${paths[type]}/shared`)).status).toBe(404);
    expect((await request(`/v1/${paths[type]}`, "POST", {})).status).toBe(403);
    expect(reached).toEqual([]);
  });

  it("does not revive cross-tenant/deleted resources from stale access rows, even for admin", async () => {
    asUser("admin");
    db.exec("DELETE FROM files WHERE tenant_id = 't1' AND id = 'own'");
    for (const id of ["own", "foreign"]) expect((await request(`/v1/files/${id}`)).status).toBe(404);
    expect(reached).toEqual([]);
  });

  it("denies unresolved shared resources but allows admin resolution", async () => {
    const row = (await store.get("t1", "agent", "shared"))!;
    await store.put({ ...row, owner_type: null, owner_id: null, migration_state: "needs_review" });
    expect((await request("/v1/agents/shared")).status).toBe(404);
    asUser("admin");
    expect((await request("/v1/oma/access/resources/agent/shared", "PATCH", { owner_type: "user", owner_id: "operator" })).status).toBe(200);
    asUser("operator");
    expect((await request("/v1/agents/shared", "PUT", {})).status).toBe(200);
  });

  it("keeps blank creator IDs unresolved through lazy discovery and subsequent backfill", async () => {
    await store.remove("t1", "agent", "own");
    db.exec("UPDATE agents SET created_by_id = '   ' WHERE tenant_id = 't1' AND id = 'own'");
    asUser("admin");
    expect((await request("/v1/agents/own")).status).toBe(200);
    expect(await store.get("t1", "agent", "own")).toMatchObject({ migration_state: "needs_review", owner_id: null });
    await store.backfill("t1");
    expect(await store.get("t1", "agent", "own")).toMatchObject({ migration_state: "needs_review" });
  });

  it("denies unassigned keys on ancillary routes too", async () => {
    asKey("unassigned");
    expect((await request("/v1/models")).status).toBe(403);
    expect(reached).toEqual([]);
  });

  it("does not consume request bodies belonging to raw proxy or worker handlers", async () => {
    const proxy = new Hono<Vars>();
    proxy.use("*", async (c, next) => { c.set("tenant_id", tenant); c.set("auth_actor", actor); await next(); });
    proxy.use("*", boundary.middleware());
    proxy.post("/v1/mcp-proxy", async c => c.json(await c.req.raw.json()));
    const payload = { jsonrpc: "2.0", method: "tools/call", params: { name: "read" } };
    const response = await proxy.request("/v1/mcp-proxy", { method: "POST", body: JSON.stringify(payload) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(payload);
  });

  it("lists visible persisted Skill references through the SDK and preserves the delete conflict", async () => {
    db.exec(`ALTER TABLE agents ADD COLUMN config TEXT;
      ALTER TABLE agents ADD COLUMN version INTEGER;
      ALTER TABLE agents ADD COLUMN archived_at INTEGER;
      CREATE TABLE agent_versions (agent_id TEXT, tenant_id TEXT, version INTEGER, snapshot TEXT);
      ALTER TABLE sessions ADD COLUMN agent_snapshot TEXT;
      ALTER TABLE sessions ADD COLUMN title TEXT;
      ALTER TABLE sessions ADD COLUMN status TEXT;
      ALTER TABLE sessions ADD COLUMN archived_at INTEGER;`);
    const snapshot = (name: string, version: number, skillVersion?: string) => JSON.stringify({
      name, version, skills: [{ skill_id: "own", version: skillVersion, type: "custom" }],
    });
    for (const id of ["own", "private", "shared", "foreign"]) {
      db.prepare("UPDATE agents SET config = ?, version = 2 WHERE id = ?").run(snapshot(id, 2, "v3"), id);
      db.prepare("UPDATE sessions SET title = ?, status = 'idle', agent_snapshot = ?, archived_at = 2 WHERE id = ?")
        .run(`${id} Session`, snapshot(id, 1, "v1"), id);
    }
    db.prepare("INSERT INTO agent_versions VALUES ('own', 't1', 1, ?)").run(snapshot("Original Agent", 1));
    await kv.put("t:t1:skillpin:own:v1", "retained");
    await kv.put("t:t1:skillpin:own:orphan", "retained");

    const catalog = new Hono<Vars>();
    catalog.use("*", async (c, next) => { c.set("tenant_id", tenant); c.set("auth_actor", actor); await next(); });
    catalog.use("*", boundary.middleware());
    catalog.route("/v1/skills", buildSkillsRoutes({
      kv, filesBlob: new InMemoryBlobStore(),
      listReferences: createSkillReferenceLookup(sql, "sqlite", kv, boundary),
      hasReferences: createSkillDeletionCheck(sql, "sqlite"),
    }));
    const node = serve({ fetch: catalog.fetch, hostname: "127.0.0.1", port: 0 });
    try {
      await new Promise<void>((resolve, reject) => {
        node.once("listening", resolve);
        node.once("error", reject);
      });
      const { port } = node.address() as AddressInfo;
      const sdk = new SkillsResource(new Client({ apiKey: "test", baseUrl: `http://127.0.0.1:${port}` }));
      expect(await sdk.listReferences("own")).toEqual({
        data: [
          { kind: "agent", id: "own", name: "Original Agent", agent_version: 1, skill_version: null, current: false, archived: false },
          { kind: "agent", id: "own", name: "own", agent_version: 2, skill_version: "v3", current: true, archived: false },
          { kind: "agent", id: "shared", name: "shared", agent_version: 2, skill_version: "v3", current: true, archived: false },
          { kind: "session", id: "own", name: "own Session", agent_version: 1, skill_version: "v1", status: "idle", archived: true },
        ],
        next_offset: null,
      });
      expect((await sdk.listReferences("own", { offset: 3 })).data).toHaveLength(1);
      await expect(sdk.listReferences("own", { offset: -1 })).rejects.toMatchObject({ status: 400 });
      await expect(sdk.listReferences("private")).rejects.toMatchObject({ status: 404 });
      await kv.delete("t:t1:skillpin:own:v1");
      await kv.delete("t:t1:skillpin:own:orphan");
      await expect(sdk.delete("own")).rejects.toMatchObject({ status: 409, body: { code: "skill_retained" } });
      await kv.put("t:t1:skillpin:own:v1", "retained");
      await kv.put("t:t1:skillpin:own:orphan", "retained");

      await expect(sdk.setRetired("own", true)).resolves.toEqual({ retired: true });
      expect((await sdk.retrieve("own")).retired).toBe(true);
      expect((await sdk.list()).data.find((item) => item.id === "own")?.retired).toBe(true);
      await expect(sdk.setRetired("builtin_pdf", true)).rejects.toMatchObject({ status: 403 });
      await expect(sdk.setRetired("own", "true" as never)).rejects.toMatchObject({ status: 400 });
      await expect(sdk.setRetired("own", false)).resolves.toEqual({ retired: false });
      asUser("member");
      await expect(sdk.setRetired("own", true)).rejects.toMatchObject({ status: 403 });
      await expect(sdk.listReferences("own")).rejects.toMatchObject({ status: 404 });
      asUser("admin");
      const adminPage = await sdk.listReferences("own");
      expect(adminPage.unattributed_retained_versions).toEqual(["orphan"]);
      expect(adminPage.data).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "session", id: "private", skill_version: "v1" }),
      ]));
      expect(adminPage.data.some((row) => row.id === "foreign")).toBe(false);
      db.prepare("UPDATE agents SET config = '{}' WHERE tenant_id = 't1' AND id <> 'private'").run();
      db.prepare("DELETE FROM agent_versions WHERE tenant_id = 't1'").run();
      db.prepare("UPDATE sessions SET agent_snapshot = NULL WHERE tenant_id = 't1' AND id <> 'private'").run();
      asUser("operator");
      expect((await sdk.listReferences("own")).data).toEqual([]);
      await expect(sdk.delete("own")).rejects.toMatchObject({ status: 409, body: { code: "skill_retained" } });
      asUser("admin");
      db.prepare("UPDATE agents SET config = '{}' WHERE tenant_id = 't1'").run();
      db.prepare("UPDATE sessions SET agent_snapshot = NULL WHERE tenant_id = 't1'").run();
      expect(await sdk.listReferences("own")).toEqual({
        data: [], next_offset: null, unattributed_retained_versions: ["orphan", "v1"],
      });
      await sdk.delete("own");
      await expect(sdk.retrieve("own")).rejects.toMatchObject({ status: 404 });
      expect(await kv.get("t:t1:skillpin:own:orphan")).toBe("retained");
    } finally {
      if (node.listening) await new Promise<void>((resolve, reject) => node.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("preserves the immutable built-in Skill catalog without exposing prefixed custom resources", async () => {
    const catalog = new Hono<Vars>();
    catalog.use("*", async (c, next) => { c.set("tenant_id", tenant); c.set("auth_actor", actor); await next(); });
    catalog.use("*", boundary.middleware());
    catalog.route("/v1/skills", buildSkillsRoutes({ kv, filesBlob: new InMemoryBlobStore() }));
    asUser("member");
    const listed = await catalog.request("/v1/skills");
    expect((await listed.json() as { data: Array<{ id: string; visibility: string }> }).data)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: "builtin_pdf", visibility: "workspace" })]));
    expect((await catalog.request("/v1/skills/builtin_pdf")).status).toBe(200);
    expect((await catalog.request("/v1/skills/pdf")).status).toBe(200);
    expect((await catalog.request("/v1/skills/builtin_custom")).status).toBe(404);
    asUser("member");
    expect((await request("/v1/agents", "POST", { skills: [{ skill_id: "pdf" }] })).status).toBe(201);
    asUser("operator");
    expect((await request("/v1/agents/own", "PUT", { skills: [{ skill_id: "builtin_pdf" }] })).status).toBe(200);
    // The console and older Agent configs use Anthropic's short skill name.
    // It must resolve to the same public built-in catalog entry as builtin_pdf.
    expect((await request("/v1/agents/own", "PUT", { skills: [{ skill_id: "pdf" }] })).status).toBe(200);
    expect((await request("/v1/agents/own", "PUT", { skills: [{ skill_id: "builtin_custom" }] })).status).toBe(403);
  });

  it.each(["legacy", "shadow", "enforce"] as const)("never assigns a historical cached Session to the replayer in %s", async mode => {
    await store.setMode("t1", mode);
    await store.remove("t1", "session", "private");
    const replay = new Hono<Vars>();
    replay.use("*", async (c, next) => { c.set("tenant_id", tenant); c.set("auth_actor", actor); await next(); });
    replay.use("*", boundary.middleware());
    replay.post("/v1/sessions", c => c.json({ id: "private" }, 201, { "Idempotency-Replayed": "true" }));
    const response = await replay.request("/v1/sessions", { method: "POST", body: JSON.stringify({ agent: "own" }) });
    expect(response.status).toBe(mode === "enforce" ? 404 : 201);
    expect(await store.get("t1", "session", "private")).toMatchObject({ owner_id: "other", visibility: "private" });
    await store.backfill("t1");
    expect(await store.get("t1", "session", "private")).toMatchObject({ owner_id: "other" });
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serve } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { OpenMA } from "../../../packages/sdk/src/index.js";
import { buildAnalyticsRoutes } from "../src/routes/analytics.js";
import { NodeResourceAccess } from "../src/lib/resource-access.js";
import { ResourceAccessStore } from "../src/lib/resource-access-store.js";
import type { SqlClient, SqlStatement } from "@open-managed-agents/sql-client";

const db = new DatabaseSync(":memory:");
afterAll(() => db.close());
const sql = {
  prepare(query: string) {
    let args: unknown[] = [];
    const statement: SqlStatement = {
      bind(...values) { args = values; return statement; },
      async all<T>() { return { results: db.prepare(query).all(...args as never[]) as T[] }; },
      async first<T>() { return (db.prepare(query).get(...args as never[]) as T | undefined) ?? null; },
      async run() { const result = db.prepare(query).run(...args as never[]); return { meta: { changes: result.changes } }; },
    };
    return statement;
  },
  async exec(query: string) { db.exec(query); },
  async batch() { return []; },
} satisfies SqlClient;

beforeAll(() => {
  db.exec(`
    CREATE TABLE sessions (id TEXT, tenant_id TEXT, agent_id TEXT, environment_id TEXT, agent_snapshot TEXT, environment_snapshot TEXT, created_at INTEGER, archived_at INTEGER);
    CREATE TABLE session_events (session_id TEXT, type TEXT, data TEXT, ts INTEGER);
    CREATE TABLE agents (id TEXT, tenant_id TEXT, config TEXT, archived_at INTEGER);
    CREATE TABLE membership (tenant_id TEXT, user_id TEXT, role TEXT);
    CREATE TABLE resource_access (tenant_id TEXT, resource_type TEXT, resource_id TEXT, owner_type TEXT, owner_id TEXT, visibility TEXT, migration_state TEXT, PRIMARY KEY (tenant_id, resource_type, resource_id));
    CREATE TABLE workspace_access_policy (tenant_id TEXT PRIMARY KEY, mode TEXT);
    CREATE TABLE agent_schedule_runs (tenant_id TEXT, session_id TEXT, schedule_id TEXT);
    CREATE TABLE agent_schedules (id TEXT, tenant_id TEXT, agent_id TEXT);
    INSERT INTO sessions VALUES
      ('s1','w1','a1','e1','{"id":"a1","name":"Reporting","version":1,"skills":[{"skill_id":"sk1","type":"prompt"},{"skill_id":"builtin_pdf","type":"anthropic"},{"skill_id":"pdf"}],"mcp_servers":[{"name":"Sales MCP"}],"tools":[{"type":"custom","name":"export"}]}','{"name":"Local"}',604799950,NULL),
      ('s2','w1','a1','e1','{"id":"a1","name":"Reporting","version":1,"skills":[{"skill_id":"sk1","type":"prompt"}],"mcp_servers":[{"name":"Sales MCP"}],"tools":[{"type":"custom","name":"export"}]}','{"name":"Local"}',0,NULL),
      ('s3','w2','b1','e2','{"id":"b1","name":"Private"}','{"name":"Other"}',604799950,NULL),
      ('s4','w1','a1','e1','{"id":"a1","name":"Reporting","version":1,"skills":[{"skill_id":"sk1"}]}','{"name":"Local"}',604800000,NULL),
      ('s5','w1','internal-a','e1','{"id":"internal-a","metadata":{"internal":true}}','{"name":"Local"}',604799950,NULL);
    INSERT INTO session_events VALUES
      ('s1','agent.mcp_tool_use','{"mcp_server_name":"Sales MCP","name":"query"}',604799960),
      ('s1','agent.custom_tool_use','{"name":"export"}',604799970),
      ('s1','agent.tool_use','{"name":"declare_artifacts"}',604799971),
      ('s1','agent.tool_use','{"name":"decide"}',604799972),
      ('s1','agent.tool_use','{"name":"send_notification"}',604799973),
      ('s1','agent.tool_use','{"name":"bash"}',604799974),
      ('s1','agent.tool_use','{"name":"read"}',604799975),
      ('s1','agent.tool_use','{"name":"write"}',604799976),
      ('s1','agent.tool_use','{"name":"edit"}',604799977),
      ('s1','agent.tool_use','{"name":"glob"}',604799978),
      ('s1','agent.tool_use','{"name":"grep"}',604799979),
      ('s2','agent.message','{"text":"not usage"}',960),
      ('s3','agent.mcp_tool_use','{"mcp_server_name":"Hidden","name":"secret"}',604799960),
      ('s4','agent.custom_tool_use','{"name":"future-call"}',604800000),
      ('s5','agent.mcp_tool_use','{"mcp_server_name":"Internal MCP","name":"run"}',604799960);
    INSERT INTO agents VALUES
      ('a1','w1','{"id":"a1","name":"Reporting","skills":[{"skill_id":"sk1"}]}',NULL),
      ('internal-a','w1','{"id":"internal-a","metadata":{"internal":true},"skills":[{"skill_id":"sk2"}]}',NULL);
    INSERT INTO membership VALUES ('w1','admin-1','admin'),('w1','member-1','member');
    INSERT INTO workspace_access_policy VALUES ('w1','enforce');
    ALTER TABLE sessions ADD COLUMN metadata TEXT;
  `);
});

describe("workspace resource usage report", () => {
  const mounted = (role: string, now: number, prefix = "/") => {
    const root = new Hono();
    root.use("*", async (c, next) => {
      c.set("tenant_id", "w1");
      c.set("auth_actor", { type: "user", id: role === "admin" ? "admin-1" : "member-1" });
      await next();
    });
    const access = new NodeResourceAccess(new ResourceAccessStore(sql), sql, {} as never);
    root.route(prefix, buildAnalyticsRoutes(sql, "sqlite", {
      context: (tenantId, actor) => access.context(tenantId, actor),
      agentUsageScope: async (tenantId, actor) => {
        const [agentIds, sessionIds] = await Promise.all([
          access.permittedIds(tenantId, actor, "use", "agent"),
          access.permittedIds(tenantId, actor, "read", "session"),
        ]);
        return { agentIds, sessionIds };
      },
      now: () => now,
    }));
    return root;
  };

  it("uses session associations and observed tool events within the selected window and workspace", async () => {
    const app = mounted("admin", 604800000);
    const response = await app.request("/resource_usage?window=7d");
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { agents: Array<{ name: string; count: number }>; skills: Array<{ name: string; count: number; measure: string }>; mcp: Array<{ name: string; count: number }>; custom_tools: Array<{ name: string; count: number }>; environments: Array<{ name: string; count: number }>; sample_size: number } };
    expect(body.data.sample_size).toBe(2);
    expect(body.data.agents).toEqual([{ id: "a1", name: "Reporting", count: 2 }]);
    expect(body.data.skills).toEqual([{ id: "sk1", name: "sk1", count: 2, sample_size: 2, measure: "session_usage_proxy" }]);
    expect(body.data.mcp).toEqual([{ id: "Sales MCP", name: "Sales MCP", count: 1, sample_size: 1, measure: "observed_calls" }]);
    expect(body.data.custom_tools).toEqual([
      { id: "decide", name: "decide", count: 1, sample_size: 1, measure: "observed_calls" },
      { id: "declare_artifacts", name: "declare_artifacts", count: 1, sample_size: 1, measure: "observed_calls" },
      { id: "export", name: "export", count: 1, sample_size: 1, measure: "observed_calls" },
      { id: "send_notification", name: "send_notification", count: 1, sample_size: 1, measure: "observed_calls" },
    ]);
    expect(body.data.environments).toEqual([{ id: "e1", name: "Local", count: 2 }]);
    const allTime = await app.request("/resource_usage?window=all");
    expect((await allTime.json() as { data: { sample_size: number } }).data.sample_size).toBe(2);
  });

  it("returns useful anonymized Session patterns without raw content and refreshes source access per request", async () => {
    db.prepare("INSERT INTO sessions (id, tenant_id, agent_id, environment_id, agent_snapshot, environment_snapshot, created_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      "example-private", "w1", "a-private", "e-private",
      JSON.stringify({ id: "a-private", name: "Alice customer export agent", skills: [{ skill_id: "private-skill" }], mcp_servers: [{ name: "Customer CRM", url: "https://secret.example.test" }], tools: [{ type: "custom", name: "export_customer" }] }),
      JSON.stringify({ id: "e-private", name: "Alice's payroll environment", type: "environment", config: { type: "cloud" } }), 604799950, null,
    );
    db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run("example-private", "user.message", JSON.stringify({ content: [{ type: "text", text: "Alice Smith alice@example.test sk-live-12345678901234567890" }] }), 604799951);
    db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run("example-private", "agent.custom_tool_use", JSON.stringify({ name: "export_customer", input: { prompt: "Private ask: transfer $5000", token: "Bearer sk-live-12345678901234567890", filename: "Alice-Smith-payroll.csv" } }), 604799952);
    db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run("example-private", "session.status_idle", JSON.stringify({ stop_reason: { type: "end_turn" } }), 604799953);
    db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run("example-private", "agent.message", JSON.stringify({ content: [{ type: "text", text: "Alice's account balance is $5000" }] }), 604799954);
    db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run("example-private", "agent.presentation", JSON.stringify({ blocks: [{ type: "markdown", markdown: "Alice's confidential report" }] }), 604799955);
    db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run("example-private", "session.outcome_evaluated", JSON.stringify({ result: "satisfied", feedback: "Alice confirmed the account transfer" }), 604799956);
    db.prepare("INSERT INTO sessions (id, tenant_id, agent_id, environment_id, agent_snapshot, environment_snapshot, created_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("example-test", "w1", "test-agent", "e1", JSON.stringify({ id: "test-agent", metadata: { restricted_package_test: true }, tools: [{ type: "custom", name: "sensitive_test_case" }] }), "{}", 604799950, null);
    db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run("example-test", "agent.custom_tool_use", JSON.stringify({ name: "sensitive_test_case", input: { marker: "must not become an example" } }), 604799952);
    db.prepare("INSERT INTO sessions (id, tenant_id, agent_id, environment_id, agent_snapshot, environment_snapshot, created_at, archived_at, metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("example-eval", "w1", "a1", "e1", JSON.stringify({ id: "a1", tools: [{ type: "custom", name: "fixture_eval_report" }] }), "{}", 604799949, null, JSON.stringify({ eval: { fixture: { script: "private fixture" } } }));
    db.prepare("INSERT INTO session_events VALUES (?, ?, ?, ?)").run("example-eval", "agent.custom_tool_use", JSON.stringify({ name: "fixture_eval_report", input: { marker: "not user work" } }), 604799952);

    db.prepare("INSERT INTO resource_access VALUES (?, ?, ?, ?, ?, ?, ?)").run("w1", "session", "example-private", "user", "owner-2", "workspace", "resolved");
    const app = mountedWithExamples();
    try {
      const response = await app.request("/session_examples?window=all");
      expect(response.status).toBe(200);
      const text = await response.text();
      const payload = JSON.parse(text) as { data: { sample_size: number } };
      expect(text).not.toMatch(/Alice|alice@example\.test|sk-live|Payroll|payroll\.csv|transfer \$5000|secret\.example\.test|private-skill|Customer CRM|customer export agent|a-private|e-private|confidential report|account balance/i);
      expect(text).not.toContain("sensitive_test_case");
      expect(text).not.toContain("fixture_eval_report");
      expect(text).toContain("Data & reporting");
      expect(text).toContain("Cloud environment");
      expect(text).toContain('"custom_tools":1');
      expect(text).toContain("Reached idle; outcome evaluation recorded");
      expect(text).toContain("Text and structured presentation observed");
      expect(text).toContain('"skills":1');
      expect(text).not.toContain("example-private");
      expect(payload.data.sample_size).toBe(3);

      db.prepare("UPDATE resource_access SET owner_id = ?, visibility = ? WHERE tenant_id = ? AND resource_type = ? AND resource_id = ?").run("member-1", "private", "w1", "session", "example-private");
      const linked = await app.request("/session_examples?window=all");
      expect(await linked.text()).toContain("/sessions/example-private");
    } finally {
      db.prepare("DELETE FROM session_events WHERE session_id = ?").run("example-private");
      db.prepare("DELETE FROM session_events WHERE session_id = ?").run("example-test");
      db.prepare("DELETE FROM session_events WHERE session_id = ?").run("example-eval");
      db.prepare("DELETE FROM sessions WHERE id = ?").run("example-private");
      db.prepare("DELETE FROM sessions WHERE id = ?").run("example-test");
      db.prepare("DELETE FROM sessions WHERE id = ?").run("example-eval");
      db.prepare("DELETE FROM resource_access WHERE resource_id = ?").run("example-private");
    }
  });

  function mountedWithExamples() {
    const root = new Hono();
    root.use("*", async (c, next) => {
      c.set("tenant_id", "w1");
      c.set("auth_actor", { type: "user", id: "member-1" });
      await next();
    });
    const access = new NodeResourceAccess(new ResourceAccessStore(sql), sql, {} as never);
    root.route("/", buildAnalyticsRoutes(sql, "sqlite", {
      context: (tenantId, actor) => access.context(tenantId, actor),
      agentUsageScope: (tenantId, actor) => Promise.all([
        access.permittedIds(tenantId, actor, "use", "agent"),
        access.permittedIds(tenantId, actor, "read", "session"),
      ]).then(([agentIds, sessionIds]) => ({ agentIds, sessionIds })),
      sessionEvidenceScope: (tenantId, actor, sessionId) => access.sessionEvidenceScope(tenantId, actor, sessionId),
      now: () => 604800000,
    }));
    return root;
  }

  it("rejects members and invalid windows and returns empty summaries for empty periods", async () => {
    const app = mounted("member", 1000);
    expect((await app.request("/resource_usage?window=all")).status).toBe(403);
    expect((await app.request("/session_examples?window=invalid")).status).toBe(400);
    expect((await app.request("/session_examples?window=all")).status).toBe(200);
    const admin = mounted("admin", 1209600001);
    expect((await admin.request("/resource_usage?window=14d")).status).toBe(400);
    const response = await admin.request("/resource_usage?window=7d");
    const body = await response.json() as { data: { sample_size: number; agents: unknown[]; mcp: unknown[] } };
    expect(body.data.sample_size).toBe(0);
    expect(body.data.agents).toEqual([]);
    expect(body.data.mcp).toEqual([]);
  });

  it("accepts the remaining supported windows", async () => {
    const app = mounted("admin", 604800000);
    for (const window of ["30d", "90d"] as const) {
      const response = await app.request(`/resource_usage?window=${window}`);
      expect(response.status).toBe(200);
      expect((await response.json() as { data: { window: string } }).data.window).toBe(window);
    }
  });

  it("returns the same authenticated route contract through the public SDK method", async () => {
    const app = mounted("admin", 604800000, "/v1/oma/analytics");
    const oma = new OpenMA({ apiKey: "test", baseUrl: "http://oma.test", fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      return app.request(`${url.pathname}${url.search}`, request);
    } });
    const report = await oma.analytics.resourceUsage("7d");
    expect(report.data.window).toBe("7d");
    expect(report.data.sample_size).toBe(2);
    expect(report.data.mcp[0]).toMatchObject({ name: "Sales MCP", count: 1, measure: "observed_calls" });
    const examples = await oma.analytics.sessionExamples("7d");
    expect(examples.data.window).toBe("7d");
    expect(examples.data.sample_size).toBe(2);
    expect(examples.data.examples[0]).toMatchObject({ task_type: "Data & reporting", session_count: 1, resources: { mcp_calls: 1 } });
  });

  it("serves Agent adoption counts over Node HTTP and scopes them to Agents the member can use", async () => {
    db.prepare("INSERT OR REPLACE INTO resource_access VALUES (?, ?, ?, ?, ?, ?, ?)").run("w1", "agent", "a1", "user", "admin-1", "workspace", "resolved");
    for (const sessionId of ["s1", "s2"]) {
      db.prepare("INSERT OR REPLACE INTO resource_access VALUES (?, ?, ?, ?, ?, ?, ?)").run("w1", "session", sessionId, "user", "admin-1", "workspace", "resolved");
    }
    const app = mounted("member-1", 604800000, "/v1/oma/analytics");
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    try {
      if (!server.listening) await new Promise<void>((resolve, reject) => server.once("error", reject).once("listening", resolve));
      const address = server.address() as AddressInfo;
      const oma = new OpenMA({ apiKey: "test", baseUrl: `http://127.0.0.1:${address.port}` });
      const report = await oma.analytics.agentUsage();
      expect(report.data.window).toBe("30d");
      expect(report.data.sample_size).toBe(2);
      expect(report.data.agents).toEqual([{ agent_id: "a1", session_count: 2 }]);
    } finally {
      if (server.listening) {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      }
      db.prepare("DELETE FROM resource_access WHERE tenant_id = ? AND resource_type = ? AND resource_id = ?").run("w1", "agent", "a1");
      db.prepare("DELETE FROM resource_access WHERE tenant_id = ? AND resource_type = ? AND resource_id IN (?, ?)").run("w1", "session", "s1", "s2");
    }
  });
});

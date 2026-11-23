import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { BetterSqlite3SqlClient } from "@open-managed-agents/sql-client/adapters/better-sqlite3";
import {
  ensureEvaluationPlanSchema,
  SqlEvaluationPlanStore,
} from "../src/lib/evaluation-plan-store.js";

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

describe("SqlEvaluationPlanStore builtin upgrades", () => {
  let db: DatabaseSync | undefined;

  afterEach(() => db?.close());

  it("publishes Todo recovery through HITL as revision 3 without rewriting revision 1", async () => {
    db = new DatabaseSync(":memory:");
    const sql = sqliteClient(db);
    await ensureEvaluationPlanSchema(sql);
    await sql.exec(`
      INSERT INTO evaluation_plans (
        id, tenant_id, name, description, source, status, scope, tags_json,
        current_revision, published_revision, draft_revision, based_on_plan_id,
        created_at, updated_at
      ) VALUES (
        'builtin_deepagents_event_sourced_state_e2e_v1', 'tenant-1',
        'DeepAgents Event-Sourced State E2E', 'old', 'oma_builtin', 'published',
        'platform_conformance', '[]', 1, 1, NULL, NULL, 1, 1
      );
      INSERT INTO evaluation_plan_revisions (
        plan_id, tenant_id, revision, digest, purpose, coverage_json, cases_json,
        governance_json, created_at
      ) VALUES (
        'builtin_deepagents_event_sourced_state_e2e_v1', 'tenant-1', 1,
        'sha256:old', 'old', '[]', '[]', '{}', 1
      );
    `);

    const store = new SqlEvaluationPlanStore(sql);
    const plan = await store.get({ tenantId: "tenant-1", planId: "builtin_deepagents_event_sourced_state_e2e_v1" });
    const latest = await store.getRevision({ tenantId: "tenant-1", planId: "builtin_deepagents_event_sourced_state_e2e_v1", revision: 3 });
    const original = await store.getRevision({ tenantId: "tenant-1", planId: "builtin_deepagents_event_sourced_state_e2e_v1", revision: 1 });

    expect(plan).toMatchObject({ current_revision: 3, published_revision: 3 });
    expect(original?.digest).toBe("sha256:old");
    expect(latest?.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "deepagents-hitl-allow",
        prompt: expect.stringContaining("native DeepAgents execute tool"),
      }),
      expect.objectContaining({
        id: "deepagents-hitl-deny",
        prompt: expect.stringContaining("native DeepAgents execute tool"),
      }),
      expect.objectContaining({
        id: "deepagents-todos-through-hitl",
        messages: expect.arrayContaining([expect.stringContaining("Preserve Todo across approval")]),
      }),
    ]));
  });

  it("seeds the managed action interaction contract with hybrid UI review", async () => {
    db = new DatabaseSync(":memory:");
    const sql = sqliteClient(db);
    await ensureEvaluationPlanSchema(sql);
    const store = new SqlEvaluationPlanStore(sql);

    const plan = await store.get({ tenantId: "tenant-1", planId: "builtin_managed_action_interactions_v1" });
    const revision = await store.getRevision({ tenantId: "tenant-1", planId: "builtin_managed_action_interactions_v1" });
    const validation = await store.validateRevision({ tenantId: "tenant-1", planId: "builtin_managed_action_interactions_v1", revision: 2 });

    expect(plan).toMatchObject({ status: "published", scope: "platform_conformance" });
    expect(revision?.governance).toMatchObject({ evaluation_review: { mode: "hybrid" } });
    expect(revision?.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "managed-action-structured-renderer",
        custom_tool_results: [expect.objectContaining({ tool_name: "request_structured_decision" })],
        assertions: expect.arrayContaining([expect.objectContaining({ type: "action_renderer", id: "com.json-render.ui" })]),
      }),
      expect.objectContaining({
        id: "managed-action-portable-fallback",
        assertions: expect.arrayContaining([expect.objectContaining({ type: "action_renderer", present: false })]),
      }),
      expect.objectContaining({
        id: "managed-action-conditional-form",
        assertions: expect.arrayContaining([expect.objectContaining({ type: "action_renderer", id: "com.json-render.ui" })]),
      }),
      expect.objectContaining({
        id: "managed-action-evidence-form",
        assertions: expect.arrayContaining([expect.objectContaining({ type: "action_renderer", id: "com.json-render.ui" })]),
      }),
      expect.objectContaining({
        id: "managed-action-invalid-spec-fallback",
        assertions: expect.arrayContaining([expect.objectContaining({ type: "action_renderer", id: "com.json-render.ui" })]),
      }),
    ]));
    expect(validation).toEqual({ valid: true, issues: [] });
  });

  it("seeds the Strands HITL continuation contract with hybrid evidence review", async () => {
    db = new DatabaseSync(":memory:");
    const sql = sqliteClient(db);
    await ensureEvaluationPlanSchema(sql);
    const store = new SqlEvaluationPlanStore(sql);

    const plan = await store.get({ tenantId: "tenant-1", planId: "builtin_strands_hitl_continuation_v1" });
    const revision = await store.getRevision({ tenantId: "tenant-1", planId: "builtin_strands_hitl_continuation_v1" });
    const validation = await store.validateRevision({ tenantId: "tenant-1", planId: "builtin_strands_hitl_continuation_v1", revision: 1 });

    expect(plan).toMatchObject({ status: "published", scope: "platform_conformance" });
    expect(revision?.governance).toMatchObject({ evaluation_review: { mode: "hybrid" } });
    expect(revision?.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "strands-hitl-allow-resume", confirmations: [{ tool_name: "bash", result: "allow" }] }),
      expect.objectContaining({ id: "strands-hitl-deny-resume", confirmations: [{ tool_name: "bash", result: "deny" }] }),
      expect.objectContaining({ id: "strands-multi-message-continuation", messages: expect.arrayContaining(["Reply only STRANDS_TURN_ONE_READY.", "Reply only STRANDS_TURN_TWO_READY."]) }),
    ]));
    expect(validation).toEqual({ valid: true, issues: [] });
  });
});

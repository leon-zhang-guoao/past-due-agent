import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { buildEvaluationPlanRoutes } from "./index.js";

describe("evaluation plan registry", () => {
  it("publishes the full CMA reference catalogue without overstating template readiness", async () => {
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvaluationPlanRoutes({ plans: unusedPlans() }));

    const response = await app.request("http://oma.test/cma-reference-catalog");
    expect(response.status).toBe(200);
    const body = await response.json() as { data: unknown[] };
    expect(body.data).toHaveLength(19);
    expect(body).toMatchObject({ data: expect.arrayContaining([
      expect.objectContaining({
        id: "managed-agent-sandbox-repair",
        status: "verified",
        template: expect.objectContaining({ id: "builtin.managed-agent-sandbox-repair" }),
        evaluation_plan: expect.objectContaining({ id: "builtin_managed_agent_sandbox_lifecycle_v1" }),
      }),
      expect.objectContaining({ id: "session-spend", status: "capability_gap" }),
      expect.objectContaining({ id: "sre-incident-responder", template: expect.any(Object), skills: expect.any(Array), evaluation_plan: expect.any(Object) }),
    ]) });
  });

  it("publishes a stable Guided Template Catalog with availability derived from built-in Plans", async () => {
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvaluationPlanRoutes({ plans: {
      list: async () => [
        { id: "builtin_regression_v1", name: "Regression", source: "oma_builtin", status: "published" as const, current_revision: 1, published_revision: 1, created_at: "2026-08-22T00:00:00.000Z", updated_at: "2026-08-22T00:00:00.000Z" },
        { id: "builtin_managed_agent_sandbox_lifecycle_v1", name: "Managed Agent Sandbox Lifecycle", source: "oma_builtin", status: "published" as const, current_revision: 1, published_revision: 1, created_at: "2026-08-22T00:00:00.000Z", updated_at: "2026-08-22T00:00:00.000Z" },
      ],
      get: async () => null, getRevision: async ({ planId }) => ({ plan_id: planId, revision: 1, digest: `sha256:${planId}`, purpose: "Reliability", coverage: [], cases: planId === "builtin_managed_agent_sandbox_lifecycle_v1" ? [{ id: "managed-agent-sandbox-repair", trials: 3, fixture: "none" }] : [{ id: "runtime", trials: 3, fixture: "none" }, { id: "fixture", trials: 1, fixture: "controlled_fixture" }], governance: {}, created_at: "2026-08-22T00:00:00.000Z" }), listRevisions: async () => [], create: async () => { throw new Error("not used"); }, createRevision: async () => { throw new Error("not used"); }, publishRevision: async () => { throw new Error("not used"); }, archive: async () => { throw new Error("not used"); }, validateRevision: async () => ({ valid: true, issues: [] }),
    } }));
    const response = await app.request("http://oma.test/guided-templates");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ data: expect.arrayContaining([expect.objectContaining({ id: "reliability", plan_id: "builtin_regression_v1", available: true, case_count: 2, executable_case_count: 1, fixture_required_case_count: 1, base_attempts: 3 }), expect.objectContaining({ id: "managed_agent_lifecycle", plan_id: "builtin_managed_agent_sandbox_lifecycle_v1", available: true, case_count: 1, executable_case_count: 1, base_attempts: 3 }), expect.objectContaining({ id: "mcp_security", available: false })]) });
  });

  it("lists seeded built-in plans and returns their immutable current revision", async () => {
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvaluationPlanRoutes({
      plans: {
        list: async () => [{ id: "plan-tool-governance", name: "Tool Governance", source: "oma_builtin", status: "published", current_revision: 1, created_at: "2026-08-22T00:00:00.000Z", updated_at: "2026-08-22T00:00:00.000Z" }],
        get: async () => ({ id: "plan-tool-governance", name: "Tool Governance", source: "oma_builtin", status: "published", current_revision: 1, created_at: "2026-08-22T00:00:00.000Z", updated_at: "2026-08-22T00:00:00.000Z" }),
        getRevision: async () => ({ plan_id: "plan-tool-governance", revision: 1, digest: "sha256:plan", purpose: "Verify tool policy.", coverage: [], cases: [], created_at: "2026-08-22T00:00:00.000Z" }),
        listRevisions: async () => [],
        create: async () => { throw new Error("not used"); }, createRevision: async () => { throw new Error("not used"); }, publishRevision: async () => { throw new Error("not used"); }, archive: async () => { throw new Error("not used"); },
      },
    }));

    const list = await app.request("http://oma.test/");
    expect(list.status).toBe(200);
    await expect(list.json()).resolves.toMatchObject({ data: [expect.objectContaining({ id: "plan-tool-governance", source: "oma_builtin", current_revision: 1 })] });

    const detail = await app.request("http://oma.test/plan-tool-governance");
    expect(detail.status).toBe(200);
    await expect(detail.json()).resolves.toMatchObject({ id: "plan-tool-governance", revision: expect.objectContaining({ revision: 1, digest: "sha256:plan" }) });
  });

  it("returns the OMA-owned reference scenario blueprint with a Plan Case", async () => {
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    const plan = { id: "builtin_managed_agent_sandbox_lifecycle_v1", name: "Managed Agent Sandbox Repair Loop", source: "oma_builtin" as const, status: "published" as const, current_revision: 1, published_revision: 1, created_at: "2026-08-26T00:00:00.000Z", updated_at: "2026-08-26T00:00:00.000Z" };
    app.route("/", buildEvaluationPlanRoutes({ plans: {
      list: async () => [plan], get: async () => plan,
      getRevision: async () => ({ plan_id: plan.id, revision: 1, digest: "sha256:managed-agent", purpose: "Repair", coverage: [], cases: [{ id: "managed-agent-sandbox-repair", trials: 3 }], governance: {}, created_at: "2026-08-26T00:00:00.000Z" }),
      listRevisions: async () => [], create: async () => { throw new Error("not used"); }, createRevision: async () => { throw new Error("not used"); }, publishRevision: async () => { throw new Error("not used"); }, archive: async () => { throw new Error("not used"); }, validateRevision: async () => ({ valid: true, issues: [] }),
    } }));

    const response = await app.request(`http://oma.test/${plan.id}`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ reference_scenarios: {
      "managed-agent-sandbox-repair": { title: "Managed Agent Sandbox Repair Loop", source: { label: "Anthropic · CMA_iterate_fix_failing_tests" }, cleanup: expect.any(Object) },
    } });
  });

  it("creates a draft by forking an immutable built-in revision", async () => {
    const created: unknown[] = [];
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvaluationPlanRoutes({
      plans: {
        list: async () => [], get: async () => null, getRevision: async () => null, listRevisions: async () => [],
        create: async (input) => { created.push(input); return { id: "plan-custom", name: input.name, source: "customized", status: "draft", current_revision: 1, based_on_plan_id: input.basedOnPlanId, created_at: "2026-08-22T00:00:00.000Z", updated_at: "2026-08-22T00:00:00.000Z" }; },
        createRevision: async () => { throw new Error("not used"); }, publishRevision: async () => { throw new Error("not used"); }, archive: async () => { throw new Error("not used"); },
      },
    }));

    const response = await app.request("http://oma.test/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Manufacturing Tool Governance", based_on_plan_id: "plan-tool-governance" }) });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ id: "plan-custom", status: "draft", based_on_plan_id: "plan-tool-governance" });
    expect(created).toEqual([expect.objectContaining({ tenantId: "tenant-1", name: "Manufacturing Tool Governance", basedOnPlanId: "plan-tool-governance" })]);
  });

  it("accepts the small plan classification vocabulary when creating a blank plan", async () => {
    const created: unknown[] = [];
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvaluationPlanRoutes({ plans: {
      list: async () => [], get: async () => null, getRevision: async () => null, listRevisions: async () => [],
      create: async (input) => { created.push(input); return { id: "plan-platform", name: input.name, source: "custom", scope: input.scope, tags: input.tags, status: "draft", current_revision: 1, created_at: "2026-08-28T00:00:00.000Z", updated_at: "2026-08-28T00:00:00.000Z" }; },
      createRevision: async () => { throw new Error("not used"); }, publishRevision: async () => { throw new Error("not used"); }, archive: async () => { throw new Error("not used"); }, validateRevision: async () => ({ valid: true, issues: [] }),
    } }));

    const response = await app.request("http://oma.test/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Runtime conformance", scope: "platform_conformance", tags: ["sandbox", "Reliability", ""] }) });
    expect(response.status).toBe(201);
    expect(created).toEqual([expect.objectContaining({ scope: "platform_conformance", tags: ["sandbox", "reliability"] })]);
  });

  it("saves a new draft and publishes it without replacing the existing published revision", async () => {
    const calls: Array<{ kind: string; input: unknown }> = [];
    const plan = { id: "plan-custom", name: "Custom", source: "custom", status: "published" as const, current_revision: 2, published_revision: 1, draft_revision: 2, created_at: "2026-08-22T00:00:00.000Z", updated_at: "2026-08-22T00:00:00.000Z" };
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvaluationPlanRoutes({
      plans: {
        list: async () => [plan], get: async () => plan,
        getRevision: async ({ revision }) => ({ plan_id: "plan-custom", revision: revision ?? 2, digest: `sha256:r${revision ?? 2}`, purpose: "Check tools", coverage: [], cases: [], created_at: "2026-08-22T00:00:00.000Z" }),
        listRevisions: async () => [],
        create: async () => plan,
        createRevision: async (input) => { calls.push({ kind: "save", input }); return { plan_id: "plan-custom", revision: 3, digest: "sha256:r3", purpose: "Check tools", coverage: [], cases: [], created_at: "2026-08-22T00:00:00.000Z" }; },
        publishRevision: async (input) => { calls.push({ kind: "publish", input }); return { ...plan, published_revision: 2, draft_revision: undefined }; },
        archive: async () => ({ ...plan, status: "archived" as const }),
      },
    }));

    const save = await app.request("http://oma.test/plan-custom/revisions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expected_revision: 2, purpose: "Check tools" }) });
    expect(save.status).toBe(201);
    expect(calls[0]).toMatchObject({ kind: "save", input: { expectedRevision: 2 } });

    const publish = await app.request("http://oma.test/plan-custom/revisions/2/publish", { method: "POST" });
    expect(publish.status).toBe(200);
    expect(calls[1]).toMatchObject({ kind: "publish", input: { revision: 2 } });
  });
});

function unusedPlans() {
  return {
    list: async () => [], get: async () => null, getRevision: async () => null, listRevisions: async () => [],
    create: async () => { throw new Error("not used"); }, createRevision: async () => { throw new Error("not used"); }, publishRevision: async () => { throw new Error("not used"); }, archive: async () => { throw new Error("not used"); }, validateRevision: async () => ({ valid: true, issues: [] }),
  };
}

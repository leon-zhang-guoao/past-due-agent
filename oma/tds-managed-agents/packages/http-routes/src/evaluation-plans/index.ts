import { Hono } from "hono";
import { CMA_REFERENCE_CATALOG, referenceScenarioForCase } from "@open-managed-agents/evals-runner";

type Vars = { Variables: { tenant_id: string } };

export type EvaluationPlanSource = "oma_builtin" | "customized" | "custom";
export type EvaluationPlanStatus = "draft" | "published" | "archived";
/** What the Plan evaluates. This also determines its launch workflow. */
export type EvaluationPlanScope = "platform_conformance" | "deployment_diagnostic";
export type EvaluationReviewMode = "auto" | "human" | "hybrid";
export interface EvaluationReviewContract {
  mode: EvaluationReviewMode;
  checklist?: Array<{ id: string; label: string; required?: boolean }>;
}

export interface EvaluationPlanRow {
  id: string;
  name: string;
  description?: string;
  source: EvaluationPlanSource;
  /** Built-in plans use this to decide whether a user Deployment is required. */
  scope?: EvaluationPlanScope;
  /** Small, user-facing coverage vocabulary used for discovery, not governance. */
  tags?: string[];
  status: EvaluationPlanStatus;
  current_revision: number;
  /** Last immutable revision that launchers may select. */
  published_revision?: number;
  /** Latest editable revision. It may coexist with published_revision. */
  draft_revision?: number;
  based_on_plan_id?: string;
  created_at: string;
  updated_at: string;
}

export interface EvaluationPlanRevisionRow {
  plan_id: string;
  revision: number;
  digest: string;
  purpose: string;
  coverage: unknown[];
  cases: unknown[];
  /** Declarative post-run requirements. The runner only evaluates fields it explicitly supports. */
  governance: { scan_pack?: "none" | "manual_security_review"; assurance_policy?: "diagnostic" | "evidence_required"; evaluation_review?: EvaluationReviewContract };
  created_at: string;
}
export interface EvaluationPlanValidation { valid: boolean; issues: string[]; }

export interface EvaluationPlanRegistry {
  list(input: { tenantId: string; includeArchived: boolean }): Promise<EvaluationPlanRow[]>;
  get(input: { tenantId: string; planId: string }): Promise<EvaluationPlanRow | null>;
  getRevision(input: { tenantId: string; planId: string; revision?: number }): Promise<EvaluationPlanRevisionRow | null>;
  listRevisions(input: { tenantId: string; planId: string }): Promise<EvaluationPlanRevisionRow[]>;
  create(input: { tenantId: string; name: string; description?: string; purpose?: string; basedOnPlanId?: string; scope?: EvaluationPlanScope; tags?: string[] }): Promise<EvaluationPlanRow>;
  createRevision(input: { tenantId: string; planId: string; expectedRevision: number; purpose?: string; coverage?: unknown[]; cases?: unknown[]; governance?: EvaluationPlanRevisionRow["governance"] }): Promise<EvaluationPlanRevisionRow>;
  publishRevision(input: { tenantId: string; planId: string; revision: number }): Promise<EvaluationPlanRow>;
  archive(input: { tenantId: string; planId: string }): Promise<EvaluationPlanRow>;
  validateRevision(input: { tenantId: string; planId: string; revision: number }): Promise<EvaluationPlanValidation>;
}

export interface EvaluationPlanRoutesDeps { plans: EvaluationPlanRegistry; }

const GUIDED_TEMPLATE_CATALOG = [
  { id: "reliability", label: "Agent reliability", plan_id: "builtin_regression_v1", fixture_note: "All baseline runtime checks are immediately runnable." },
  { id: "managed_agent_lifecycle", label: "Managed Agent sandbox repair", plan_id: "builtin_managed_agent_sandbox_lifecycle_v1", fixture_note: "Runs the currently implemented deterministic repair loop. Files API mounts, independent final verification, artifacts, and lifecycle cleanup remain explicit follow-on work." },
  { id: "tool_governance", label: "Tool governance", plan_id: "builtin_security_tool_governance_v0_1", fixture_note: "Some safeguards need a controlled fixture and are shown as not executed until one is available." },
  { id: "mcp_security", label: "MCP safety", plan_id: "builtin_security_mcp_security_v0_1", fixture_note: "MCP safety checks need a controlled or deployment-owned fixture; live MCP remains a separate approved overlay." },
  { id: "deepagents_delegation", label: "DeepAgents delegation", plan_id: "builtin_deepagents_delegation_e2e_v1", fixture_note: "Runs two cross-scenario native delegation cases, then pauses for governed review of child-thread evidence." },
] as const;

/** Public read surface for Plan selection and Plan Studio. Mutations arrive in
 * the next slice, after the immutable read contract is established. */
export function buildEvaluationPlanRoutes(deps: EvaluationPlanRoutesDeps) {
  const app = new Hono<Vars>();

  /** Read-only catalogue of upstream Managed Agents case adaptations. Entries
   * make support level and omitted capabilities explicit before a user starts
   * from a template. */
  app.get("/cma-reference-catalog", (c) => c.json({ data: CMA_REFERENCE_CATALOG }));

  app.get("/guided-templates", async (c) => {
    const plans = await deps.plans.list({ tenantId: c.var.tenant_id, includeArchived: false });
    const data = await Promise.all(GUIDED_TEMPLATE_CATALOG.map(async (template) => {
      const plan = plans.find((candidate) => candidate.id === template.plan_id && candidate.status === "published" && candidate.source === "oma_builtin");
      if (!plan?.published_revision) return { ...template, available: false };
      const revision = await deps.plans.getRevision({ tenantId: c.var.tenant_id, planId: plan.id, revision: plan.published_revision });
      const cases = revision?.cases ?? [];
      const fixtureRequired = cases.filter((item) => typeof item === "object" && item !== null && ((item as { fixture?: unknown }).fixture === "controlled_fixture" || (item as { fixture?: unknown }).fixture === "deployment_fixture"));
      const executable = cases.filter((item) => !fixtureRequired.includes(item));
      const attempts = executable.reduce<number>((total, item) => total + (typeof item === "object" && item !== null && typeof (item as { trials?: unknown }).trials === "number" ? (item as { trials: number }).trials : 1), 0);
      return { ...template, available: !!revision, revision: plan.published_revision, case_count: cases.length, executable_case_count: executable.length, fixture_required_case_count: fixtureRequired.length, base_attempts: attempts };
    }));
    return c.json({ data });
  });

  app.get("/", async (c) => {
    const includeArchived = c.req.query("include_archived") === "true";
    const data = await deps.plans.list({ tenantId: c.var.tenant_id, includeArchived });
    return c.json({ data });
  });

  app.post("/", async (c) => {
    const body = await c.req.json<{ name?: string; description?: string; purpose?: string; based_on_plan_id?: string; scope?: EvaluationPlanScope; tags?: string[] }>();
    const name = body.name?.trim();
    if (!name || name.length > 160) return c.json({ error: "name is required and must be 160 characters or fewer" }, 400);
    if (body.scope && !["platform_conformance", "deployment_diagnostic"].includes(body.scope)) return c.json({ error: "unsupported evaluation plan type" }, 400);
    const tags = body.tags?.filter((tag) => typeof tag === "string" && tag.trim()).map((tag) => tag.trim().toLowerCase()).slice(0, 8);
    const plan = await deps.plans.create({
      tenantId: c.var.tenant_id, name, description: body.description?.trim() || undefined,
      purpose: body.purpose?.trim() || undefined, basedOnPlanId: body.based_on_plan_id?.trim() || undefined, scope: body.scope, tags,
    });
    return c.json(plan, 201);
  });

  app.post("/:id/revisions", async (c) => {
    const body = await c.req.json<{ expected_revision?: number; purpose?: string; coverage?: unknown[]; cases?: unknown[]; governance?: EvaluationPlanRevisionRow["governance"] }>();
    if (!Number.isInteger(body.expected_revision) || body.expected_revision! < 1) return c.json({ error: "expected_revision is required" }, 400);
    try {
      const revision = await deps.plans.createRevision({ tenantId: c.var.tenant_id, planId: c.req.param("id"), expectedRevision: body.expected_revision!, purpose: body.purpose?.trim() || undefined, coverage: body.coverage, cases: body.cases, governance: body.governance });
      return c.json(revision, 201);
    } catch (error) { return planError(c, error); }
  });

  app.post("/:id/revisions/:revision/publish", async (c) => {
    const revision = Number(c.req.param("revision"));
    if (!Number.isInteger(revision) || revision < 1) return c.json({ error: "revision must be a positive integer" }, 400);
    try { return c.json(await deps.plans.publishRevision({ tenantId: c.var.tenant_id, planId: c.req.param("id"), revision })); }
    catch (error) { return planError(c, error); }
  });

  app.get("/:id/revisions/:revision/validate", async (c) => {
    const revision = Number(c.req.param("revision"));
    if (!Number.isInteger(revision) || revision < 1) return c.json({ error: "revision must be a positive integer" }, 400);
    try { return c.json(await deps.plans.validateRevision({ tenantId: c.var.tenant_id, planId: c.req.param("id"), revision })); }
    catch (error) { return planError(c, error); }
  });

  app.post("/:id/archive", async (c) => {
    try { return c.json(await deps.plans.archive({ tenantId: c.var.tenant_id, planId: c.req.param("id") })); }
    catch (error) { return planError(c, error); }
  });

  app.get("/:id", async (c) => {
    const plan = await deps.plans.get({ tenantId: c.var.tenant_id, planId: c.req.param("id") });
    if (!plan) return c.json({ error: "evaluation plan not found" }, 404);
    const revision = await deps.plans.getRevision({ tenantId: c.var.tenant_id, planId: plan.id, revision: plan.draft_revision ?? plan.published_revision ?? plan.current_revision });
    if (!revision) return c.json({ error: "evaluation plan revision not found" }, 409);
    const published_revision_detail = plan.published_revision ? await deps.plans.getRevision({ tenantId: c.var.tenant_id, planId: plan.id, revision: plan.published_revision }) : null;
    const revisions = await deps.plans.listRevisions({ tenantId: c.var.tenant_id, planId: plan.id });
    return c.json({ ...plan, revision, published_revision_detail, revisions, reference_scenarios: referenceScenariosForCases(revision.cases) });
  });

  return app;
}

function referenceScenariosForCases(cases: unknown[]): Record<string, unknown> {
  return Object.fromEntries(cases.flatMap((item) => {
    const id = typeof item === "string" ? item : item && typeof item === "object" && "id" in item && typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id : null;
    const scenario = id ? referenceScenarioForCase(id) : undefined;
    return id && scenario ? [[id, scenario]] : [];
  }));
}

function planError(c: { json: (body: unknown, status?: 400 | 404 | 409) => Response }, error: unknown) {
  const message = error instanceof Error ? error.message : "evaluation plan operation failed";
  if (message.includes("not found")) return c.json({ error: message }, 404);
  if (message.includes("conflict") || message.includes("immutable") || message.includes("fork")) return c.json({ error: message }, 409);
  return c.json({ error: message }, 400);
}

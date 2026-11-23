import type { AuthActor } from "@open-managed-agents/auth";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { BuilderImprovementError, type AskOmaBuilderImprovement } from "../lib/ask-oma-builder-improvement.js";

type Env = { Variables: { tenant_id: string; auth_actor?: AuthActor } };
const version = z.number().int().positive();
const target = z.strictObject({ expected_active_version: version, target_version: version });
export const builderProposalDraftSchema = z.strictObject({
  attribution: z.string().trim().min(1).max(4000),
  evidence_gaps: z.string().trim().min(1).max(4000),
  system: z.string().min(1).max(32_000).refine((value) => Boolean(value.trim())),
  retest_prompt: z.string().trim().min(1).max(12_000),
  retest_criteria: z.string().trim().min(1).max(4000),
  requires_runtime: z.boolean(),
});
const create = target.extend(builderProposalDraftSchema.shape);
const decision = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("reject") }),
  z.strictObject({ decision: z.literal("publish"), retest_id: z.uuid(), confirmed: z.literal(true) }),
]);

export function buildAskOmaBuilderImprovementRoutes(deps: { improvement: AskOmaBuilderImprovement; authDisabled: boolean }) {
  const app = new Hono<Env>();
  const proposal = "/discussions/:id/improvement";
  const localActor = deps.authDisabled ? { type: "user", id: "auth-disabled" } as const : undefined;
  const scope = (c: Context<Env>) => {
    const actor = c.var.auth_actor ?? localActor;
    return actor ? { actor, tenantId: c.var.tenant_id } : null;
  };
  app.onError((error) => {
    if (!(error instanceof BuilderImprovementError)) throw error;
    return Response.json({ error: error.message }, { status: error.status, headers: { "Cache-Control": "private, no-store" } });
  });
  app.use(proposal, async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  app.use(proposal + "/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  app.get(proposal, async (c) => {
    const request = scope(c);
    if (!request) return c.json({ error: "Authentication required" }, 401);
    return c.json(await deps.improvement.get(request, c.req.param("id")));
  });
  app.post(proposal + "/suggest", async (c) => {
    const request = scope(c);
    if (!request) return c.json({ error: "Authentication required" }, 401);
    const input = target.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "Select a valid target version" }, 400);
    return c.json(await deps.improvement.suggest(request, c.req.param("id")!, input.data));
  });
  app.post(proposal, async (c) => {
    const request = scope(c);
    if (!request) return c.json({ error: "Authentication required" }, 401);
    const input = create.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "Enter a target version, attribution, evidence gaps, system instructions and retest criteria" }, 400);
    return c.json(await deps.improvement.create(request, c.req.param("id")!, input.data), 201);
  });
  app.post(proposal + "/:proposalId/retests", async (c) => {
    const request = scope(c);
    if (!request) return c.json({ error: "Authentication required" }, 401);
    return c.json(await deps.improvement.retest(request, c.req.param("id")!, c.req.param("proposalId")!), 201);
  });
  app.post(proposal + "/:proposalId/decision", async (c) => {
    const request = scope(c);
    if (!request) return c.json({ error: "Authentication required" }, 401);
    const input = decision.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "Reject the proposal or explicitly confirm publication with a selected retest" }, 400);
    return c.json(await deps.improvement.decide(request, c.req.param("id")!, c.req.param("proposalId")!, input.data));
  });
  return app;
}

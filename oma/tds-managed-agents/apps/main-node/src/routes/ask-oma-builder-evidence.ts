import { Hono } from "hono";
import { z } from "zod";
import type { AuthActor } from "@open-managed-agents/auth";
import type { AskOmaBuilderEvidence } from "../lib/ask-oma-builder-evidence.js";

type Vars = { Variables: { tenant_id: string; auth_actor?: AuthActor } };
const sourceInput = z.strictObject({
  session_id: z.string().min(1).max(256),
  response_seq: z.number().int().positive(),
});

const submissionInput = sourceInput.extend({
  reason: z.string().trim().min(1).max(4000),
  include_response: z.boolean().optional(),
  trace_seqs: z.array(z.number().int().positive()).max(25).optional(),
  artifact_ids: z.array(z.string().regex(/^artifact-[a-f0-9]{64}$/)).max(20).optional(),
  include_feedback: z.boolean().optional(),
}).refine((input) => new Set(input.trace_seqs).size === (input.trace_seqs?.length ?? 0)
  && new Set(input.artifact_ids).size === (input.artifact_ids?.length ?? 0));

export function buildAskOmaBuilderEvidenceRoutes(deps: { evidence: AskOmaBuilderEvidence; authDisabled?: boolean }) {
  const app = new Hono<Vars>();
  const localActor = deps.authDisabled ? { type: "user", id: "auth-disabled" } as const : undefined;
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  });
  app.post("/preview", async (c) => {
    const actor = c.var.auth_actor ?? localActor;
    if (!actor) return c.json({ error: "Authentication required" }, 401);
    const input = sourceInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "Select a Session and response sequence" }, 400);
    const evidence = await deps.evidence.preview({ actor, tenantId: c.var.tenant_id }, input.data);
    return evidence ? c.json(evidence) : c.json({ error: "Session response not found" }, 404);
  });
  app.post("/discussions", async (c) => {
    const actor = c.var.auth_actor ?? localActor;
    if (!actor) return c.json({ error: "Authentication required" }, 401);
    const input = submissionInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "Select distinct evidence references and enter a reason of up to 4000 characters" }, 400);
    const result = await deps.evidence.submit({ actor, tenantId: c.var.tenant_id }, input.data);
    if (result.status === "created") return c.json(result.discussion, 201);
    if (result.status === "invalid_selection") return c.json({ error: "A reference is outside the available evidence for this reply" }, 422);
    return c.json({ error: "Session response not found" }, 404);
  });
  app.get("/discussions", async (c) => {
    const actor = c.var.auth_actor ?? localActor;
    if (!actor) return c.json({ error: "Authentication required" }, 401);
    const input = z.object({ agent_id: z.string().min(1).max(256), after_id: z.uuid().optional() }).safeParse(c.req.query());
    if (!input.success) return c.json({ error: "Select an Agent and a valid discussion cursor" }, 400);
    return c.json(await deps.evidence.list({ actor, tenantId: c.var.tenant_id }, input.data));
  });
  app.put("/discussions/:id/claim", async (c) => {
    const actor = c.var.auth_actor ?? localActor;
    if (!actor) return c.json({ error: "Authentication required" }, 401);
    const result = await deps.evidence.claim({ actor, tenantId: c.var.tenant_id }, c.req.param("id"));
    if (result.status === "ok") return c.json(result.discussion);
    if (result.status === "conflict") return c.json({ error: "A maintainer already took over this discussion" }, 409);
    return c.json({ error: "Builder discussion is unavailable for handoff" }, 404);
  });
  app.get("/discussions/:id", async (c) => {
    const actor = c.var.auth_actor ?? localActor;
    if (!actor) return c.json({ error: "Authentication required" }, 401);
    const discussion = await deps.evidence.get({ actor, tenantId: c.var.tenant_id }, c.req.param("id"));
    return discussion ? c.json(discussion) : c.json({ error: "Builder discussion not found" }, 404);
  });
  app.post("/discussions/:id/turns", async (c) => {
    const actor = c.var.auth_actor ?? localActor;
    if (!actor) return c.json({ error: "Authentication required" }, 401);
    const input = z.strictObject({ message: z.string().trim().min(1).max(4000) }).safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "Enter a question of up to 4000 characters" }, 400);
    const result = await deps.evidence.discuss({ actor, tenantId: c.var.tenant_id }, c.req.param("id"), input.data.message);
    if (result.status === "ok") return c.json(result.turn);
    if (result.status === "changed") return c.json({ error: "Evidence access changed. Reload the discussion and try again." }, 409);
    return c.json({ error: "Builder discussion is unavailable for processing" }, 404);
  });
  return app;
}

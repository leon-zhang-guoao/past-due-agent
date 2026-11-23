import { Hono } from "hono";
import { z } from "zod";
import type { AuthActor } from "@open-managed-agents/auth";
import type { SessionRow } from "@open-managed-agents/sessions-store";
import type { NodeSessionResponseFeedbackStore } from "../lib/node-session-response-feedback.js";

type Vars = { Variables: { tenant_id: string; auth_actor?: AuthActor } };
const feedbackInput = z.strictObject({
  rating: z.enum(["helpful", "unhelpful"]),
  reason: z.string().trim().max(4000).nullable().optional(),
});

export function buildSessionResponseFeedbackRoutes(deps: {
  store: NodeSessionResponseFeedbackStore;
  authDisabled?: boolean;
  getReadableSession(tenantId: string, sessionId: string): Promise<SessionRow | null>;
}) {
  const app = new Hono<Vars>();
  const localActor = deps.authDisabled ? { type: "user", id: "auth-disabled" } as const : undefined;

  app.get("/:sessionId/response-feedback", async (c) => {
    const actor = c.var.auth_actor ?? localActor;
    if (!actor) return c.json({ error: "Authentication required" }, 401);
    const session = await deps.getReadableSession(c.var.tenant_id, c.req.param("sessionId"));
    if (!session) return c.json({ error: "Session not found" }, 404);
    return c.json(await deps.store.list(session, actor));
  });

  app.put("/:sessionId/response-feedback/:responseSeq", async (c) => {
    const actor = c.var.auth_actor ?? localActor;
    if (!actor) return c.json({ error: "Authentication required" }, 401);
    const session = await deps.getReadableSession(c.var.tenant_id, c.req.param("sessionId"));
    if (!session) return c.json({ error: "Session not found" }, 404);
    const seqParam = c.req.param("responseSeq");
    const responseSeq = Number(seqParam);
    if (!/^[1-9]\d*$/.test(seqParam) || !Number.isSafeInteger(responseSeq)) {
      return c.json({ error: "Invalid response sequence" }, 400);
    }
    const parsed = feedbackInput.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Use a helpful or unhelpful rating and an optional reason of up to 4000 characters" }, 400);
    const feedback = await deps.store.set(session, actor, responseSeq, {
      rating: parsed.data.rating,
      reason: parsed.data.reason === "" ? null : parsed.data.reason,
    });
    if (!feedback) return c.json({ error: "Completed response not found" }, 404);
    return c.json(feedback);
  });

  return app;
}

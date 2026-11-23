import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import type { createAskOmaExtractionSettings } from "../lib/ask-oma-extraction-settings.js";

export function buildAskOmaExtractionSettingsRoutes(deps: {
  settings: ReturnType<typeof createAskOmaExtractionSettings>;
  authorizeAdmin: (tenantId: string, actor?: AuthActor) => Promise<boolean>;
}) {
  const app = new Hono<{ Variables: { tenant_id: string; auth_actor?: AuthActor } }>();
  app.use("*", async (c, next) => {
    if (!await deps.authorizeAdmin(c.var.tenant_id, c.var.auth_actor)) {
      return c.json({ error: "Only workspace owners and admins can manage Ask OMA settings." }, 403);
    }
    await next();
  });

  app.get("/", async (c) => c.json(await deps.settings.get(c.var.tenant_id)));

  app.put("/", async (c) => {
    const body = await c.req.json<{ environment_id?: unknown; model_card_id?: unknown }>().catch(() => null);
    if (!body || typeof body !== "object") return c.json({ error: "A settings object is required" }, 400);
    const environmentId = body?.environment_id;
    if (environmentId !== undefined && environmentId !== null && (typeof environmentId !== "string" || !environmentId.trim())) {
      return c.json({ error: "environment_id must be a non-empty string or null" }, 400);
    }
    const modelCardId = body.model_card_id;
    if (modelCardId !== undefined && modelCardId !== null && (typeof modelCardId !== "string" || !modelCardId.trim())) {
      return c.json({ error: "model_card_id must be a non-empty string or null" }, 400);
    }
    const tenantId = c.var.tenant_id;
    const update = await deps.settings.update(tenantId, {
      ...(body.environment_id !== undefined ? { environmentId: environmentId as string | null } : {}),
      ...(body.model_card_id !== undefined ? { modelCardId: modelCardId as string | null } : {}),
    });
    if (update === "invalid_environment") return c.json({ error: "Select a ready isolated Environment in this workspace." }, 422);
    if (update === "invalid_model_card") return c.json({ error: "Select an available Model Card in this workspace." }, 422);
    return c.json(await deps.settings.get(tenantId));
  });

  return app;
}

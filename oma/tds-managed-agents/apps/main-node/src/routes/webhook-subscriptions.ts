import { Hono } from "hono";
import {
  type NodeWebhookDeliveryWorker,
  type NodeWebhookStore,
  WEBHOOK_SESSION_EVENT_TYPES,
  type WebhookSessionEventType,
} from "../lib/node-webhooks.js";

type Vars = { tenant_id: string };
type CreateWebhookBody = { url?: unknown; event_types?: unknown; app_ids?: unknown; agent_ids?: unknown };
type UpdateWebhookBody = CreateWebhookBody & { enabled?: unknown };

function parseEventTypes(value: unknown): WebhookSessionEventType[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== "string" || !WEBHOOK_SESSION_EVENT_TYPES.has(item))) {
    return null;
  }
  return [...new Set(value)] as WebhookSessionEventType[];
}

function validUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function parseIdFilter(value: unknown): string[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim()) || value.length > 100) return null;
  return [...new Set(value.map((item) => item.trim()))];
}

export function buildWebhookSubscriptionRoutes(deps: {
  store: NodeWebhookStore;
  deliveryWorker: NodeWebhookDeliveryWorker;
}) {
  const app = new Hono<{ Variables: Vars }>();

  app.post("/", async (c) => {
    const body: CreateWebhookBody = await c.req.json<CreateWebhookBody>().catch(
      () => ({} as CreateWebhookBody),
    );
    const url = validUrl(body.url);
    const eventTypes = parseEventTypes(body.event_types);
    const appIds = parseIdFilter(body.app_ids);
    const agentIds = parseIdFilter(body.agent_ids);
    if (!url || !eventTypes || appIds === null || agentIds === null) return c.json({ error: "url must be http(s); event_types must be supported; app_ids and agent_ids must be arrays of up to 100 non-empty IDs" }, 400);
    const created = await deps.store.create({ tenantId: c.get("tenant_id"), url, eventTypes, appIds, agentIds });
    return c.json({ ...created.subscription, signing_secret: created.signingSecret }, 201);
  });

  app.get("/", async (c) => c.json({ data: await deps.store.list(c.get("tenant_id")) }));

  app.get("/:id", async (c) => {
    const subscription = await deps.store.get(c.get("tenant_id"), c.req.param("id"));
    return subscription ? c.json(subscription) : c.json({ error: "Webhook subscription not found" }, 404);
  });

  app.get("/:id/deliveries", async (c) => {
    const data = await deps.store.listDeliveries(c.get("tenant_id"), c.req.param("id"));
    return data ? c.json({ data }) : c.json({ error: "Webhook subscription not found" }, 404);
  });

  app.post("/:id/deliveries/:deliveryId/retry", async (c) => {
    const retried = await deps.store.retryFailedDelivery({
      tenantId: c.get("tenant_id"),
      subscriptionId: c.req.param("id"),
      deliveryId: c.req.param("deliveryId"),
    });
    if (!retried) return c.json({ error: "Failed webhook delivery not found" }, 404);
    deps.deliveryWorker.drainSoon();
    return c.json({ retried: true });
  });

  app.patch("/:id", async (c) => {
    const body: UpdateWebhookBody = await c.req.json<UpdateWebhookBody>().catch(
      () => ({} as UpdateWebhookBody),
    );
    const url = body.url === undefined ? undefined : validUrl(body.url);
    const eventTypes = body.event_types === undefined ? undefined : parseEventTypes(body.event_types);
    const appIds = parseIdFilter(body.app_ids);
    const agentIds = parseIdFilter(body.agent_ids);
    if ((body.url !== undefined && !url) || (body.event_types !== undefined && !eventTypes) || appIds === null || agentIds === null || (body.enabled !== undefined && typeof body.enabled !== "boolean")) {
      return c.json({ error: "Invalid webhook subscription update" }, 400);
    }
    const subscription = await deps.store.update({
      tenantId: c.get("tenant_id"),
      id: c.req.param("id"),
      url: url ?? undefined,
      eventTypes: eventTypes ?? undefined,
      appIds,
      agentIds,
      enabled: body.enabled as boolean | undefined,
    });
    return subscription ? c.json(subscription) : c.json({ error: "Webhook subscription not found" }, 404);
  });

  app.delete("/:id", async (c) => {
    const deleted = await deps.store.delete(c.get("tenant_id"), c.req.param("id"));
    return deleted ? c.json({ deleted: true }) : c.json({ error: "Webhook subscription not found" }, 404);
  });

  return app;
}

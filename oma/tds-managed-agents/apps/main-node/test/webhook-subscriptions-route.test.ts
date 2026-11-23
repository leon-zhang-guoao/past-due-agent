import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { buildWebhookSubscriptionRoutes } from "../src/routes/webhook-subscriptions.js";
import { ensureWebhookSchema } from "../src/lib/node-webhooks.js";
import { createBetterSqlite3SqlClient } from "@open-managed-agents/sql-client/adapters/better-sqlite3";

type Subscription = {
  id: string;
  url: string;
  event_types: Array<"session.status_idle" | "session.status_terminated">;
  enabled: boolean;
  created_at: string;
  updated_at: string;
};

function appFor() {
  const rows = new Map<string, Subscription>();
  const retryCalls: Array<{ subscriptionId: string; deliveryId: string }> = [];
  let next = 0;
  const store = {
    async create(input: { url: string; eventTypes: Subscription["event_types"] }) {
      const now = new Date(0).toISOString();
      const subscription: Subscription = {
        id: `whs_${++next}`,
        url: input.url,
        event_types: input.eventTypes,
        enabled: true,
        created_at: now,
        updated_at: now,
      };
      rows.set(subscription.id, subscription);
      return { subscription, signingSecret: "oma_whsec_once" };
    },
    async list() { return [...rows.values()]; },
    async get(_tenantId: string, id: string) { return rows.get(id) ?? null; },
    async update(input: { id: string; url?: string; eventTypes?: Subscription["event_types"]; enabled?: boolean }) {
      const row = rows.get(input.id);
      if (!row) return null;
      const updated = { ...row, url: input.url ?? row.url, event_types: input.eventTypes ?? row.event_types, enabled: input.enabled ?? row.enabled };
      rows.set(input.id, updated);
      return updated;
    },
    async delete(_tenantId: string, id: string) { return rows.delete(id); },
    async listDeliveries(_tenantId: string, id: string) {
      if (!rows.has(id)) return null;
      return [{
        id: "whd_1",
        webhook_event_id: "whe_1",
        event_type: "session.status_idle",
        session_id: "sess_1",
        status: "failed",
        attempt_count: 4,
        last_error: "HTTP 500",
        created_at: new Date(0).toISOString(),
        delivered_at: null,
      }];
    },
    async retryFailedDelivery(input: { subscriptionId: string; deliveryId: string }) {
      retryCalls.push(input);
      return input.subscriptionId === "whs_1" && input.deliveryId === "whd_1";
    },
  };
  const deliveryWorker = { drainSoon: () => {} };
  const app = new Hono<{ Variables: { tenant_id: string } }>();
  app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
  app.route("/v1/webhook_subscriptions", buildWebhookSubscriptionRoutes({
    store: store as never,
    deliveryWorker: deliveryWorker as never,
  }));
  return { app, retryCalls };
}

describe("webhook subscription routes", () => {
  it("creates the webhook schema during startup when a prior migration was not recorded", async () => {
    const sql = await createBetterSqlite3SqlClient(":memory:");
    await ensureWebhookSchema(sql);
    const table = await sql.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'webhook_subscriptions'",
    ).first<{ name: string }>();
    expect(table?.name).toBe("webhook_subscriptions");
  });

  it("returns a signing secret only when creating a tenant subscription", async () => {
    const { app } = appFor();
    const created = await app.request("/v1/webhook_subscriptions", {
      method: "POST",
      body: JSON.stringify({
        url: "https://consumer.example.test/oma",
        event_types: ["session.status_idle"],
      }),
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      id: "whs_1",
      signing_secret: "oma_whsec_once",
      event_types: ["session.status_idle"],
    });

    const listed = await app.request("/v1/webhook_subscriptions");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({
      data: [expect.not.objectContaining({ signing_secret: expect.anything() })],
    });
  });

  it("rejects unsupported events and disables a subscription through PATCH", async () => {
    const { app } = appFor();
    const invalid = await app.request("/v1/webhook_subscriptions", {
      method: "POST",
      body: JSON.stringify({ url: "https://consumer.example.test", event_types: ["agent.message"] }),
    });
    expect(invalid.status).toBe(400);

    await app.request("/v1/webhook_subscriptions", {
      method: "POST",
      body: JSON.stringify({ url: "https://consumer.example.test", event_types: ["session.status_terminated"] }),
    });
    const patched = await app.request("/v1/webhook_subscriptions/whs_1", {
      method: "PATCH",
      body: JSON.stringify({ enabled: false }),
    });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({ enabled: false });

    const deleted = await app.request("/v1/webhook_subscriptions/whs_1", { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: true });
  });

  it("lists deliveries and permits manually retrying only a failed delivery", async () => {
    const { app, retryCalls } = appFor();
    await app.request("/v1/webhook_subscriptions", {
      method: "POST",
      body: JSON.stringify({ url: "https://consumer.example.test", event_types: ["session.status_idle"] }),
    });

    const deliveries = await app.request("/v1/webhook_subscriptions/whs_1/deliveries");
    expect(deliveries.status).toBe(200);
    expect(await deliveries.json()).toMatchObject({
      data: [expect.objectContaining({ id: "whd_1", status: "failed" })],
    });

    const retry = await app.request("/v1/webhook_subscriptions/whs_1/deliveries/whd_1/retry", {
      method: "POST",
    });
    expect(retry.status).toBe(200);
    expect(retryCalls).toEqual([{
      tenantId: "tenant-1",
      subscriptionId: "whs_1",
      deliveryId: "whd_1",
    }]);
  });
});

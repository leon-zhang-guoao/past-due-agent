import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { buildAppRoutes } from "../src/routes/apps.js";
import { buildSessionRoutes } from "../../../packages/http-routes/src/sessions/index.js";

describe("App Catalog routes", () => {
  it("creates an app and returns its catalog identity", async () => {
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-a");
      await next();
    });
    app.route("/apps", buildAppRoutes({
      apps: {
        create: async (input) => ({
          id: "app_123",
          tenant_id: input.tenantId,
          name: input.name,
          external_id: input.externalId,
          description: null,
          owner: input.owner ?? null,
          category: input.category ?? null,
          tags: input.tags ?? [],
          metadata: input.metadata ?? {},
          status: "active" as const,
          created_at: "2026-07-30T00:00:00.000Z",
          updated_at: "2026-07-30T00:00:00.000Z",
          archived_at: null,
        }),
        get: async () => null,
        list: async () => [],
        update: async () => null,
        overview: async () => null,
        unattributedSessions: async () => [],
        archive: async () => null,
      },
    }));

    const response = await app.request("/apps", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Customer Support Portal",
        external_id: "customer-support-production",
        owner: "support-platform",
      }),
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      id: "app_123",
      name: "Customer Support Portal",
      external_id: "customer-support-production",
      owner: "support-platform",
      status: "active",
    });
  });

  it("updates editable application fields and rejects malformed metadata", async () => {
    const calls: unknown[] = [];
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-a"); await next(); });
    app.route("/apps", buildAppRoutes({ apps: {
      create: async () => { throw new Error("not used"); }, get: async () => null, list: async () => [], archive: async () => null,
      update: async (input) => { calls.push(input); return { id: input.appId }; }, overview: async () => null, unattributedSessions: async () => [],
    } }));

    const malformed = await app.request("/apps/app_123", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ metadata: [] }) });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: "metadata must be an object" });

    const updated = await app.request("/apps/app_123", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Support Portal", owner: null, tags: ["production"] }) });
    expect(updated.status).toBe(200);
    expect(calls).toEqual([{ tenantId: "tenant-a", appId: "app_123", name: "Support Portal", owner: null, tags: ["production"] }]);
  });

  it("rejects session creation when the supplied app is archived or foreign", async () => {
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-a");
      await next();
    });
    app.route("/sessions", buildSessionRoutes({
      services: {
        agents: { get: async () => ({ id: "agent_123", tenant_id: "tenant-a", model: "test", system: "", tools: [], version: 1 }) },
      } as never,
      apps: { isActive: async () => false },
      router: {} as never,
    }));

    const response = await app.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "agent_123", environment_id: "env_123", app_id: "app_foreign" }),
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "App is not active or does not belong to this tenant." });
  });

  it("binds a created session to its active app", async () => {
    let binding: { tenantId: string; appId: string; sessionId: string } | undefined;
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-a"); await next(); });
    app.route("/sessions", buildSessionRoutes({
      services: {
        agents: { get: async () => ({ id: "agent_123", tenant_id: "tenant-a", model: "test", system: "", tools: [], version: 1, runtime_binding: { runtime_id: "runtime", acp_agent_id: "agent" } }) },
        sessions: { create: async () => ({ session: { id: "sess_123", agent_id: "agent_123", environment_id: "env-local-runtime", title: "", vault_ids: [], status: "idle", created_at: "2026-07-30T00:00:00.000Z" }, resources: [] }) },
      } as never,
      apps: { isActive: async () => true, bindSession: async (input) => { binding = input; } },
      router: {} as never,
      lifecycle: { initLocalRuntimeSession: async () => {} },
    }));

    const response = await app.request("/sessions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "agent_123", app_id: "app_123" }),
    });
    expect(response.status).toBe(201);
    expect(binding).toEqual({ tenantId: "tenant-a", appId: "app_123", sessionId: "sess_123" });
  });

  it("removes the new session if the app becomes inactive before binding", async () => {
    let deleted = false;
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-a"); await next(); });
    app.route("/sessions", buildSessionRoutes({
      services: {
        agents: { get: async () => ({ id: "agent_123", tenant_id: "tenant-a", model: "test", system: "", tools: [], version: 1, runtime_binding: { runtime_id: "runtime", acp_agent_id: "agent" } }) },
        sessions: {
          create: async () => ({ session: { id: "sess_123", agent_id: "agent_123", environment_id: "env-local-runtime", title: "", vault_ids: [], status: "idle", created_at: "2026-07-30T00:00:00.000Z" }, resources: [] }),
          delete: async () => { deleted = true; },
        },
      } as never,
      apps: { isActive: async () => true, bindSession: async () => { throw new Error("archived"); } },
      router: {} as never,
      lifecycle: { initLocalRuntimeSession: async () => {} },
    }));
    const response = await app.request("/sessions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "agent_123", app_id: "app_123" }),
    });
    expect(response.status).toBe(409);
    expect(deleted).toBe(true);
  });
});

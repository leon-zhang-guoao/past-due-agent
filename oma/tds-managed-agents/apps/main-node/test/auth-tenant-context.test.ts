import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createAuthMiddleware } from "@open-managed-agents/auth";

describe("auth tenant context", () => {
  it("uses the tenant permanently bound to an API key", async () => {
    const app = makeApp({
      resolveApiKey: async () => ({ tenantId: "tenant-key", userId: "user-key" }),
    });

    const response = await app.request("/resource", {
      headers: { "x-api-key": "oma_test" },
    });

    await expect(response.json()).resolves.toEqual({
      tenant_id: "tenant-key",
      user_id: "user-key",
    });
  });

  it("rejects an active tenant without membership", async () => {
    const app = makeApp({ hasMembership: async () => false });

    const response = await app.request("/resource", {
      headers: { "x-active-tenant": "tenant-b" },
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { type: "not_a_member" },
    });
  });

  it("uses an explicitly selected tenant after membership validation", async () => {
    const app = makeApp({ hasMembership: async () => true });

    const response = await app.request("/resource", {
      headers: { "x-active-tenant": "tenant-b" },
    });

    await expect(response.json()).resolves.toMatchObject({
      tenant_id: "tenant-b",
      user_id: "user-1",
    });
  });
});

function makeApp(overrides: {
  resolveApiKey?: () => Promise<{ tenantId: string; userId?: string } | null>;
  hasMembership?: () => Promise<boolean>;
}) {
  const app = new Hono<{
    Variables: { tenant_id: string; user_id?: string };
  }>();
  app.use("*", createAuthMiddleware({
    disabled: false,
    resolveSession: async () => ({ userId: "user-1" }),
    resolveApiKey: overrides.resolveApiKey ?? (async () => null),
    defaultTenantForUser: async () => "tenant-default",
    hasMembership: overrides.hasMembership ?? (async () => true),
    ensureTenantForUser: async () => "tenant-created",
  }));
  app.get("/resource", (c) => c.json({
    tenant_id: c.get("tenant_id"),
    user_id: c.get("user_id"),
  }));
  return app;
}

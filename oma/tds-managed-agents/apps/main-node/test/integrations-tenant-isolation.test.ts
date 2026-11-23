import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { buildIntegrationsRoutes } from "@open-managed-agents/http-routes";

const installationA = {
  id: "install-a",
  tenantId: "tenant-a",
  userId: "user-1",
  providerId: "linear",
  workspaceId: "external-a",
  workspaceName: "External A",
  installKind: "dedicated",
  appId: null,
  botUserId: "bot-a",
  scopes: [],
  vaultId: null,
  createdAt: 1,
  revokedAt: null,
};

const publicationB = {
  id: "pub-b",
  tenantId: "tenant-b",
  userId: "user-1",
  agentId: "agent-b",
  installationId: "install-b",
  environmentId: "env-b",
  mode: "full",
  status: "live",
  persona: { name: "Bot B", avatarUrl: null },
  capabilities: new Set(),
  sessionGranularity: "per_issue",
  createdAt: 1,
  unpublishedAt: null,
};

describe("integration route tenant isolation", () => {
  it("filters a user's installations to the active tenant", async () => {
    const app = makeApp({
      installations: {
        listByUser: async () => [installationA, { ...installationA, id: "install-b", tenantId: "tenant-b" }],
      },
      publications: {},
    });

    const response = await app.request("/integrations/linear/installations");

    expect(response.status).toBe(200);
    const body = await response.json() as { data: Array<{ id: string }> };
    expect(body.data.map((row) => row.id)).toEqual(["install-a"]);
  });

  it("returns 404 for a same-user publication in another tenant", async () => {
    const app = makeApp({
      installations: {},
      publications: { get: async () => publicationB },
    });

    const response = await app.request("/integrations/linear/publications/pub-b");

    expect(response.status).toBe(404);
  });

  it("forwards the active tenant when starting an installation", async () => {
    let forwardedBody: unknown;
    let forwardedTenantId: unknown;
    const app = makeApp(
      { installations: {}, publications: {} },
      {
        forward: async ({ body, tenantId }: { body: unknown; tenantId?: string }) => {
          forwardedBody = body;
          forwardedTenantId = tenantId;
          return Response.json({ ok: true });
        },
      },
    );

    const response = await app.request("/integrations/github/start-a1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: "agent-a" }),
    });

    expect(response.status).toBe(200);
    expect(forwardedBody).toMatchObject({
      userId: "user-1",
      tenantId: "tenant-a",
      agentId: "agent-a",
    });
    expect(forwardedTenantId).toBe("tenant-a");
  });

  it("passes tenant id into the publication write predicate", async () => {
    let updateArgs: unknown[] = [];
    const app = makeApp({
      installations: {},
      publications: {
        get: async () => ({ ...publicationB, id: "pub-a", tenantId: "tenant-a" }),
        updatePersona: async (...args: unknown[]) => { updateArgs = args; },
      },
    });

    const response = await app.request("/integrations/linear/publications/pub-a", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ persona: { name: "Updated" } }),
    });

    expect(response.status).toBe(200);
    expect(updateArgs.slice(0, 2)).toEqual(["tenant-a", "pub-a"]);
  });
});

function makeApp(
  bag: { installations: object; publications: object },
  installProxy: { forward(input: never): Promise<Response> } | null = null,
) {
  const app = new Hono<{ Variables: { tenant_id: string; user_id?: string } }>();
  app.use("*", async (c, next) => {
    c.set("tenant_id", "tenant-a");
    c.set("user_id", "user-1");
    await next();
  });
  app.route("/integrations", buildIntegrationsRoutes({
    bags: () => ({
      linear: bag as never,
      github: null,
      slack: null,
    }),
    installProxy: installProxy as never,
  }));
  return app;
}

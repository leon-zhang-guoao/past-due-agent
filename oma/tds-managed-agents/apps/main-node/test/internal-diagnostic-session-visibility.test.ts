import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { buildSessionRoutes } from "@open-managed-agents/http-routes";

describe("internal diagnostic session visibility", () => {
  it("scans past ordinary sessions when listing only Ask OMA sessions", async () => {
    const pageCursors: Array<string | undefined> = [];
    const sessionBase = { agent_id: "agent", vault_ids: null, created_at: new Date().toISOString(), terminated_at: null };
    const sessions = {
      listPage: async ({ cursor }: { cursor?: string }) => {
        pageCursors.push(cursor);
        return cursor
          ? { items: [{ ...sessionBase, id: "sess_ask_oma", title: "Ask OMA diagnosis", metadata: { internal: true, ask_oma_diagnostic: true }, created_by_type: "system", created_by_id: "oma_platform" }], nextCursor: null }
          : { items: [{ ...sessionBase, id: "sess_regular", title: "Regular session", metadata: null }], nextCursor: "next-page" };
      },
      get: async () => null,
    };
    const routes = buildSessionRoutes({
      services: { sessions } as never,
      router: {} as never,
      canViewAskOmaSessions: async () => true,
    });
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_a"); await next(); });
    app.route("/sessions", routes as never);

    const response = await app.request("http://localhost/sessions?ask_oma_only=true&limit=1");

    expect(response.status).toBe(200);
    expect((await response.json()).data.map((item: { id: string }) => item.id)).toEqual(["sess_ask_oma"]);
    expect(pageCursors).toEqual([undefined, "next-page"]);
  });

  it("hides internal sessions from list and returns 404 for direct and nested public routes", async () => {
    const sessions = {
      listPage: async () => ({ items: [
        { id: "sess_public", agent_id: "agent", title: "public", vault_ids: null, metadata: null, created_at: new Date().toISOString(), terminated_at: null },
        { id: "sess_internal", agent_id: "agent", title: "internal", vault_ids: null, metadata: { internal: true }, created_at: new Date().toISOString(), terminated_at: null },
      ], nextCursor: null }),
      get: async () => null,
    };
    const routes = buildSessionRoutes({
      services: { sessions } as never,
      router: {} as never,
      isSessionVisible: async ({ sessionId }) => sessionId !== "sess_internal",
    });
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_a"); await next(); });
    app.route("/sessions", routes as never);

    const list = await app.request("http://localhost/sessions");
    expect(list.status).toBe(200);
    expect((await list.json()).data.map((item: { id: string }) => item.id)).toEqual(["sess_public"]);
    expect((await app.request("http://localhost/sessions/sess_internal")).status).toBe(404);
    expect((await app.request("http://localhost/sessions/sess_internal/events")).status).toBe(404);
  });
});

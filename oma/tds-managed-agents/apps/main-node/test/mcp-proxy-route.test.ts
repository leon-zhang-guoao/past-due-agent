import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { buildNodeMcpProxyRoutes } from "../src/routes/mcp-proxy.js";

describe("buildNodeMcpProxyRoutes", () => {
  it("denies an authenticated caller without Session use access before reaching the binding", async () => {
    const binding = { fetch: vi.fn(async () => new Response("private")) };
    const app = new Hono<{ Variables: { tenant_id: string; auth_actor?: { type: "user"; id: string } } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); c.set("auth_actor", { type: "user", id: "intruder" }); await next(); });
    app.route("/", buildNodeMcpProxyRoutes({ binding, authorizeSession: async () => false }));
    const response = await app.request("http://oma.test/session-1/paperless", { method: "POST", body: "{}" });
    expect(response.status).toBe(403);
    expect(binding.fetch).not.toHaveBeenCalled();
  });
  it("stamps authenticated tenant and path metadata for the outbound binding", async () => {
    const binding = { fetch: vi.fn(async (request: Request) => {
      expect(request.headers.get("x-oma-tenant")).toBe("tenant-1");
      expect(request.headers.get("x-oma-session")).toBe("session-1");
      expect(request.headers.get("x-oma-mcp-server")).toBe("open atlas");
      expect(request.headers.get("x-oma-mcp-proxy-route")).toBe("1");
      for (const header of ["cookie", "authorization", "x-api-key", "host"]) {
        expect(request.headers.get(header)).toBeNull();
      }
      // Node fetch has decoded this body but still exposes the original headers.
      return new Response("proxied", {
        headers: {
          "content-encoding": "gzip",
          "content-length": "999",
          "mcp-session-id": "upstream-session",
          "set-cookie": "upstream=value",
        },
      });
    }) };
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      await next();
    });
    app.route("/", buildNodeMcpProxyRoutes({ binding }));

    const response = await app.request("http://oma.test/session-1/open%20atlas", {
      method: "POST",
      headers: {
        cookie: "oma_session=test",
        authorization: "Bearer oma-test-token",
        "x-api-key": "oma-test-key",
        host: "oma.test",
      },
      body: "{}",
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("proxied");
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("mcp-session-id")).toBe("upstream-session");
    expect(binding.fetch).toHaveBeenCalledOnce();
  });
});

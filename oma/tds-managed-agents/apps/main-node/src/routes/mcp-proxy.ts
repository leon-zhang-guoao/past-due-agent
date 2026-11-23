import { Hono } from "hono";

type McpBinding = {
  fetch(request: Request): Promise<Response>;
};

/**
 * Authenticated public surface for clients that execute outside OMA's process
 * (notably ACP runtimes). The binding resolves the session snapshot, vault
 * credential, upstream URL, and tool policy; this route supplies only trusted
 * tenant identity plus the session/server path parameters.
 */
export function buildNodeMcpProxyRoutes(deps: {
  binding: McpBinding;
  authorizeSession?: (input: { tenantId: string; sessionId: string; actor?: { type: "user" | "api_key"; id: string } }) => Promise<boolean>;
}) {
  const app = new Hono<{ Variables: { tenant_id: string; auth_actor?: { type: "user" | "api_key"; id: string } } }>();

  app.all("/:sessionId/:serverName", async (c) => {
    if (deps.authorizeSession && !await deps.authorizeSession({ tenantId: c.var.tenant_id,
      sessionId: c.req.param("sessionId"), actor: c.var.auth_actor })) {
      return c.json({ error: "forbidden" }, 403);
    }
    const headers = new Headers(c.req.raw.headers);
    headers.delete("cookie");
    headers.delete("authorization");
    headers.delete("x-api-key");
    headers.delete("host");
    headers.set("x-oma-tenant", c.var.tenant_id);
    headers.set("x-oma-session", c.req.param("sessionId"));
    headers.set("x-oma-mcp-server", c.req.param("serverName"));
    headers.set("x-oma-mcp-proxy-route", "1");
    const response = await deps.binding.fetch(new Request(c.req.raw, { headers }));
    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete("set-cookie");
    // Node fetch exposes the decoded body with the upstream encoding headers.
    if (responseHeaders.has("content-encoding")) {
      responseHeaders.delete("content-encoding");
      responseHeaders.delete("content-length");
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: responseHeaders });
  });

  return app;
}

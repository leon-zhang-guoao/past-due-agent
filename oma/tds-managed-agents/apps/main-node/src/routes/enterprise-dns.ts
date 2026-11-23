import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import { EnterpriseDnsConflict, type EnterpriseDnsService, type EnterpriseDnsProfile } from "../lib/enterprise-dns.js";

export function buildEnterpriseDnsRoutes(deps: {
  dns: EnterpriseDnsService;
  resolveOrg(tenantId: string): Promise<string>;
  isSuperAdmin(actor: AuthActor | undefined): boolean;
  environmentExists(tenantId: string, environmentId: string): Promise<boolean>;
}) {
  const app = new Hono<{ Variables: { tenant_id: string; auth_actor?: AuthActor } }>();
  app.use("/*", async (c, next) => {
    if (!deps.isSuperAdmin(c.get("auth_actor"))) return c.json({ error: "Organization super administrator required" }, 403);
    return next();
  });
  app.onError((error, c) => c.json({ error: { type: "invalid_request_error", message: error.message } }, error instanceof EnterpriseDnsConflict ? 409 : 400));
  app.get("/", async (c) => {
    const state = await deps.dns.get(await deps.resolveOrg(c.get("tenant_id")));
    return c.json({ ...state, check: await deps.dns.checkStatus(state) });
  });
  app.put("/", async (c) => {
    const input = await c.req.json<{ expected_version: number; enabled: boolean; profiles: EnterpriseDnsProfile[] }>();
    return c.json(await deps.dns.save(await deps.resolveOrg(c.get("tenant_id")), c.get("auth_actor")!.id, input));
  });
  app.post("/verify", async (c) => {
    const input = await c.req.json<{ expected_version: number; profile_id: string; environment_id: string }>();
    if (!input || typeof input.environment_id !== "string" || !await deps.environmentExists(c.get("tenant_id"), input.environment_id)) {
      return c.json({ error: "Ready OpenSandbox Environment required in this workspace" }, 400);
    }
    return c.json(await deps.dns.verify(await deps.resolveOrg(c.get("tenant_id")), c.get("tenant_id"), c.get("auth_actor")!.id, input), 202);
  });
  app.post("/activate", async (c) => {
    const input = await c.req.json<{ expected_version: number; work_id: string }>();
    return c.json(await deps.dns.activate(await deps.resolveOrg(c.get("tenant_id")), c.get("auth_actor")!.id, input));
  });
  return app;
}

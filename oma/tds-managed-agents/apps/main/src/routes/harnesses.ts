import { Hono } from "hono";
import type { Env } from "@open-managed-agents/shared";
import { findHarnessManifest, listHarnessManifests } from "@open-managed-agents/shared";

const app = new Hono<{
  Bindings: Env;
  Variables: { tenant_id: string; user_id?: string };
}>();

app.get("/", (c) => {
  return c.json({ data: listHarnessManifests() });
});

app.get("/:id", (c) => {
  const manifest = findHarnessManifest(c.req.param("id"));
  if (!manifest) {
    return c.json({ error: `Unknown harness: ${c.req.param("id")}` }, 404);
  }
  return c.json(manifest);
});

export default app;

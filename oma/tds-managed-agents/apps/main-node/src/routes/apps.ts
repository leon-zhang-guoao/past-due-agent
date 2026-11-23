import { Hono } from "hono";
import type { AppCatalogService } from "../lib/app-catalog.js";

interface Vars { Variables: { tenant_id: string } }

export interface AppRoutesDeps {
  apps: Pick<AppCatalogService, "create" | "get" | "list" | "archive" | "update" | "overview" | "unattributedSessions">;
}

export function buildAppRoutes(deps: AppRoutesDeps) {
  const app = new Hono<Vars>();

  app.post("/", async (c) => {
    const body = await c.req.json<Record<string, unknown>>();
    const name = requiredString(body.name);
    const externalId = requiredString(body.external_id);
    const optional = optionalFields(body);
    if (!name || !externalId) return c.json({ error: "name and external_id are required" }, 400);
    if (optional.error) return c.json({ error: optional.error }, 400);

    try {
      const created = await deps.apps.create({ tenantId: c.var.tenant_id, name, externalId, ...optional.value });
      return c.json(created, 201);
    } catch (error) {
      if (String(error).toLowerCase().includes("unique")) return c.json({ error: "external_id already exists" }, 409);
      throw error;
    }
  });

  app.get("/", async (c) => c.json({ data: await deps.apps.list({ tenantId: c.var.tenant_id, includeArchived: c.req.query("include_archived") === "true" }) }));
  app.get("/unattributed/sessions", async (c) => c.json({ data: await deps.apps.unattributedSessions(c.var.tenant_id) }));

  app.get("/:id", async (c) => {
    const value = await deps.apps.get({ tenantId: c.var.tenant_id, appId: c.req.param("id") });
    return value ? c.json(value) : c.json({ error: "Application not found" }, 404);
  });

  app.patch("/:id", async (c) => {
    const body = await c.req.json<Record<string, unknown>>();
    const name = body.name === undefined ? undefined : requiredString(body.name);
    if (body.name !== undefined && !name) return c.json({ error: "name must be a non-empty string" }, 400);
    const optional = optionalFields(body);
    if (optional.error) return c.json({ error: optional.error }, 400);
    const value = await deps.apps.update({ tenantId: c.var.tenant_id, appId: c.req.param("id"), name, ...optional.value });
    return value ? c.json(value) : c.json({ error: "Application not found" }, 404);
  });

  app.get("/:id/overview", async (c) => {
    const value = await deps.apps.overview({ tenantId: c.var.tenant_id, appId: c.req.param("id") });
    return value ? c.json(value) : c.json({ error: "Application not found" }, 404);
  });

  app.post("/:id/archive", async (c) => {
    const value = await deps.apps.archive({ tenantId: c.var.tenant_id, appId: c.req.param("id") });
    return value ? c.json(value) : c.json({ error: "Application not found" }, 404);
  });
  return app;
}

function requiredString(value: unknown) { return typeof value === "string" ? value.trim() : ""; }

function optionalFields(body: Record<string, unknown>): { value: { description?: string | null; owner?: string | null; category?: string | null; tags?: string[]; metadata?: Record<string, unknown> }; error?: string } {
  const nullableString = (key: "description" | "owner" | "category") => {
    const value = body[key];
    if (value === undefined || value === null) return value;
    return typeof value === "string" ? value : Symbol("invalid");
  };
  const description = nullableString("description");
  const owner = nullableString("owner");
  const category = nullableString("category");
  if ([description, owner, category].some((value) => typeof value === "symbol")) return { value: {}, error: "description, owner, and category must be strings or null" };
  const tags = body.tags;
  if (tags !== undefined && (!Array.isArray(tags) || !tags.every((tag) => typeof tag === "string"))) return { value: {}, error: "tags must be an array of strings" };
  const metadata = body.metadata;
  if (metadata !== undefined && (!metadata || Array.isArray(metadata) || typeof metadata !== "object")) return { value: {}, error: "metadata must be an object" };
  return { value: {
    ...(description !== undefined ? { description: description as string | null } : {}),
    ...(owner !== undefined ? { owner: owner as string | null } : {}),
    ...(category !== undefined ? { category: category as string | null } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(metadata !== undefined ? { metadata: metadata as Record<string, unknown> } : {}),
  } };
}

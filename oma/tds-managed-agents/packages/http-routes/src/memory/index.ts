// Memory store routes — REST CRUD on memory_stores + memories. Wraps
// services.memory directly; identical behaviour on CF (R2 + D1) and
// Node (LocalFs/S3 + SqlClient).

import { Hono } from "hono";
import type { RouteServicesArg } from "../types";
import { resolveServices } from "../types";

interface Vars {
  Variables: { tenant_id: string; user_id?: string; auth_actor?: { type: "user" | "api_key"; id: string } };
}

export interface MemoryRoutesDeps {
  services: RouteServicesArg;
  authorizeMemory?: (input: {
    tenantId: string;
    actor: { type: "user" | "api_key"; id: string } | undefined;
    action:
      | "memory_store.create"
      | "memory_store.update"
      | "memory_store.archive"
      | "memory_store.delete"
      | "memory.create"
      | "memory.update"
      | "memory.delete";
    resource?: { type: "memory_store" | "memory"; createdBy: { type: string; id: string } };
  }) => Promise<boolean>;
}

export function buildMemoryRoutes(deps: MemoryRoutesDeps) {
  const app = new Hono<Vars>();

  app.post("/", async (c) => {
    const services = resolveServices(deps.services, c);
    const body = await c.req.json<{ name: string; description?: string }>();
    if (!body.name) return c.json({ error: "name is required" }, 400);
    if (deps.authorizeMemory && !(await deps.authorizeMemory({ tenantId: c.var.tenant_id, actor: c.var.auth_actor, action: "memory_store.create" }))) return c.json({ error: "Forbidden" }, 403);
    const row = await services.memory.createStore({
      tenantId: c.var.tenant_id,
      name: body.name,
      description: body.description,
      createdBy: c.var.auth_actor
        ? c.var.auth_actor
        : { type: "system", id: "legacy" },
    });
    return c.json(row, 201);
  });

  app.get("/", async (c) => {
    const services = resolveServices(deps.services, c);

    // status: enum filter on archive state. Whitelist strictly — any
    // unknown value is a 400, NOT a silent fallback to "any". Allowing
    // arbitrary strings here would mask client bugs (typo'd "active "
    // returning every row looks like a feature).
    const statusRaw = c.req.query("status");
    let status: "active" | "archived" | "any" | undefined;
    if (statusRaw !== undefined) {
      if (statusRaw === "active" || statusRaw === "archived" || statusRaw === "any") {
        status = statusRaw;
      } else {
        return c.json(
          {
            error: {
              type: "invalid_request_error",
              code: "invalid_status",
              message: `Invalid status '${statusRaw}'; expected one of active|archived|any.`,
            },
          },
          400,
        );
      }
    }

    // created_after / created_before: ISO timestamps → epoch ms. Reject
    // unparseable values explicitly so the client knows it's a malformed
    // request, not just "no results".
    const parseMs = (
      raw: string | undefined,
      field: string,
    ): { value: number | undefined; err?: Response } => {
      if (raw === undefined) return { value: undefined };
      const ms = Date.parse(raw);
      if (Number.isNaN(ms)) {
        return {
          value: undefined,
          err: c.json(
            {
              error: {
                type: "invalid_request_error",
                code: "invalid_timestamp",
                message: `Invalid ${field} '${raw}'; expected ISO-8601 timestamp.`,
              },
            },
            400,
          ),
        };
      }
      return { value: ms };
    };
    const createdAfterRes = parseMs(c.req.query("created_after"), "created_after");
    if (createdAfterRes.err) return createdAfterRes.err;
    const createdBeforeRes = parseMs(c.req.query("created_before"), "created_before");
    if (createdBeforeRes.err) return createdBeforeRes.err;

    // include_archived: legacy back-compat — older console builds sent
    // this checkbox boolean before the 3-way status chip existed.
    // Maps to status=any when the new `status` param isn't set. The
    // service layer keeps both for the same reason.
    const includeArchivedRaw = c.req.query("include_archived");
    const includeArchived = includeArchivedRaw === "true";

    const rows = await services.memory.listStores({
      tenantId: c.var.tenant_id,
      ...(status !== undefined ? { status } : {}),
      ...(includeArchivedRaw !== undefined ? { includeArchived } : {}),
      ...(createdAfterRes.value !== undefined
        ? { createdAfter: createdAfterRes.value }
        : {}),
      ...(createdBeforeRes.value !== undefined
        ? { createdBefore: createdBeforeRes.value }
        : {}),
    });
    return c.json({ data: rows });
  });

  app.get("/:id", async (c) => {
    const services = resolveServices(deps.services, c);
    const row = await services.memory.getStore({
      tenantId: c.var.tenant_id,
      storeId: c.req.param("id"),
    });
    if (!row) return c.json({ error: "Memory store not found" }, 404);
    return c.json(row);
  });

  app.patch("/:id", async (c) => {
    const services = resolveServices(deps.services, c);
    const tenantId = c.var.tenant_id;
    const storeId = c.req.param("id");
    const existing = await services.memory.getStore({ tenantId, storeId });
    if (!existing) return c.json({ error: "Memory store not found" }, 404);
    if (deps.authorizeMemory && !(await deps.authorizeMemory({
      tenantId,
      actor: c.var.auth_actor,
      action: "memory_store.update",
      resource: { type: "memory_store", createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" } },
    }))) return c.json({ error: "Forbidden" }, 403);
    const body = await c.req.json<{ name?: string; description?: string | null }>();
    try {
      return c.json(await services.memory.updateStore({ tenantId, storeId, name: body.name, description: body.description }));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post("/:id/archive", async (c) => {
    const services = resolveServices(deps.services, c);
    const tenantId = c.var.tenant_id;
    const storeId = c.req.param("id");
    const existing = await services.memory.getStore({ tenantId, storeId });
    if (!existing) return c.json({ error: "Memory store not found" }, 404);
    if (deps.authorizeMemory && !(await deps.authorizeMemory({ tenantId, actor: c.var.auth_actor, action: "memory_store.archive", resource: { type: "memory_store", createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" } } }))) return c.json({ error: "Forbidden" }, 403);
    try {
      return c.json(await services.memory.archiveStore({ tenantId, storeId }));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.delete("/:id", async (c) => {
    const services = resolveServices(deps.services, c);
    const tenantId = c.var.tenant_id;
    const storeId = c.req.param("id");
    const existing = await services.memory.getStore({ tenantId, storeId });
    if (!existing) return c.json({ error: "Memory store not found" }, 404);
    if (deps.authorizeMemory && !(await deps.authorizeMemory({ tenantId, actor: c.var.auth_actor, action: "memory_store.delete", resource: { type: "memory_store", createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" } } }))) return c.json({ error: "Forbidden" }, 403);
    try {
      await services.memory.deleteStore({ tenantId, storeId });
      return c.json({ type: "memory_store_deleted", id: storeId });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  // Memory version history is a store sub-resource. Keep the API shape
  // aligned with the SDK/Console contract and translate the storage row's
  // actor_type/actor_id columns into the public actor object.
  app.get("/:id/memory_versions", async (c) => {
    const services = resolveServices(deps.services, c);
    const limitRaw = c.req.query("limit");
    const parsedLimit = limitRaw === undefined ? undefined : Number(limitRaw);
    const rows = await services.memory.listVersions({
      tenantId: c.var.tenant_id,
      storeId: c.req.param("id"),
      memoryId: c.req.query("memory_id") ?? undefined,
      ...(parsedLimit !== undefined && Number.isFinite(parsedLimit) ? { limit: parsedLimit } : {}),
    });
    return c.json({ data: rows.map(toApiMemoryVersion) });
  });

  app.get("/:id/memory_versions/:versionId", async (c) => {
    const services = resolveServices(deps.services, c);
    const row = await services.memory.getVersion({
      tenantId: c.var.tenant_id,
      storeId: c.req.param("id"),
      versionId: c.req.param("versionId"),
    });
    if (!row) return c.json({ error: "Memory version not found" }, 404);
    return c.json(toApiMemoryVersion(row));
  });

  app.post("/:id/memory_versions/:versionId/redact", async (c) => {
    const services = resolveServices(deps.services, c);
    try {
      const row = await services.memory.redactVersion({
        tenantId: c.var.tenant_id,
        storeId: c.req.param("id"),
        versionId: c.req.param("versionId"),
      });
      return c.json(toApiMemoryVersion(row));
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post("/:id/memories", async (c) => {
    const services = resolveServices(deps.services, c);
    const body = await c.req.json<{
      path: string;
      content: string;
      precondition?:
        | { type: "content_sha256"; content_sha256: string }
        | { type: "not_exists" };
    }>();
    if (!body.path || body.content === undefined) {
      return c.json({ error: "path and content are required" }, 400);
    }
    try {
      const existing = await services.memory.readByPath({
        tenantId: c.var.tenant_id,
        storeId: c.req.param("id"),
        path: body.path,
      });
      const action = existing ? "memory.update" : "memory.create";
      if (deps.authorizeMemory && !(await deps.authorizeMemory({
        tenantId: c.var.tenant_id,
        actor: c.var.auth_actor,
        action,
        ...(existing ? { resource: { type: "memory" as const, createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" } } } : {}),
      }))) return c.json({ error: "Forbidden" }, 403);
      const row = await services.memory.writeByPath({
        tenantId: c.var.tenant_id,
        storeId: c.req.param("id"),
        path: body.path,
        content: body.content,
        precondition: body.precondition,
        actor: c.var.auth_actor ?? { type: "system", id: "legacy" },
      });
      return c.json(row, 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.get("/:id/memories", async (c) => {
    const services = resolveServices(deps.services, c);
    const rows = await services.memory.listMemories({
      tenantId: c.var.tenant_id,
      storeId: c.req.param("id"),
      pathPrefix: c.req.query("path_prefix") ?? undefined,
    });
    return c.json({ data: rows });
  });

  app.get("/:id/memories/:mid", async (c) => {
    const services = resolveServices(deps.services, c);
    const row = await services.memory.readById({
      tenantId: c.var.tenant_id,
      storeId: c.req.param("id"),
      memoryId: c.req.param("mid"),
    });
    if (!row) return c.json({ error: "Memory not found" }, 404);
    return c.json(row);
  });

  // Update by the stable memory id. The Console uses this endpoint when an
  // existing memory is edited (including path renames); the collection POST
  // above is intentionally the create/upsert-by-path endpoint.
  app.post("/:id/memories/:mid", async (c) => {
    const services = resolveServices(deps.services, c);
    const tenantId = c.var.tenant_id;
    const storeId = c.req.param("id");
    const memoryId = c.req.param("mid");
    const body = await c.req.json<{
      path?: string;
      content?: string;
      precondition?: { type: "content_sha256"; content_sha256: string };
    }>();
    if (body.path === undefined && body.content === undefined) {
      return c.json({ error: "path or content is required" }, 400);
    }
    const existing = await services.memory.readById({ tenantId, storeId, memoryId });
    if (!existing) return c.json({ error: "Memory not found" }, 404);
    if (deps.authorizeMemory && !(await deps.authorizeMemory({
      tenantId,
      actor: c.var.auth_actor,
      action: "memory.update",
      resource: {
        type: "memory",
        createdBy: {
          type: existing.created_by_type ?? "system",
          id: existing.created_by_id ?? "legacy",
        },
      },
    }))) return c.json({ error: "Forbidden" }, 403);
    try {
      const row = await services.memory.updateById({
        tenantId,
        storeId,
        memoryId,
        path: body.path,
        content: body.content,
        precondition: body.precondition,
        actor: c.var.auth_actor ?? { type: "system", id: "legacy" },
      });
      return c.json(row);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.delete("/:id/memories/:mid", async (c) => {
    const services = resolveServices(deps.services, c);
    const tenantId = c.var.tenant_id;
    const storeId = c.req.param("id");
    const memoryId = c.req.param("mid");
    const existing = await services.memory.readById({ tenantId, storeId, memoryId });
    if (!existing) return c.json({ error: "Memory not found" }, 404);
    if (deps.authorizeMemory && !(await deps.authorizeMemory({ tenantId, actor: c.var.auth_actor, action: "memory.delete", resource: { type: "memory", createdBy: { type: existing.created_by_type ?? "system", id: existing.created_by_id ?? "legacy" } } }))) return c.json({ error: "Forbidden" }, 403);
    try {
      await services.memory.deleteById({ tenantId, storeId, memoryId, actor: c.var.auth_actor ?? { type: "system", id: "legacy" } });
      return c.json({ type: "memory_deleted", id: memoryId });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  return app;
}

function toApiMemoryVersion(row: {
  id: string;
  memory_id: string;
  store_id: string;
  operation: "created" | "modified" | "deleted";
  path: string | null;
  content: string | null;
  content_sha256: string | null;
  size_bytes: number | null;
  actor_type: string;
  actor_id: string;
  created_at: string;
  redacted: boolean;
}) {
  return {
    id: row.id,
    memory_id: row.memory_id,
    store_id: row.store_id,
    operation: row.operation,
    ...(row.path === null ? {} : { path: row.path }),
    ...(row.content === null ? {} : { content: row.content }),
    ...(row.content_sha256 === null ? {} : { content_sha256: row.content_sha256 }),
    ...(row.size_bytes === null ? {} : { size_bytes: row.size_bytes }),
    actor: { type: row.actor_type, id: row.actor_id },
    created_at: row.created_at,
    ...(row.redacted ? { redacted: true } : {}),
  };
}

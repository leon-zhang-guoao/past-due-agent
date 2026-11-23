import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import { decideResourceAccess, type ResourceAccessContext } from "@open-managed-agents/authorization";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { AccessAuditRecord, ResourceAccessStore, ResourceType } from "../lib/resource-access-store.js";

export interface ResourceAccessRoutesDeps {
  /** Local single-user development only; never synthesizes a workspace member. */
  authDisabled?: boolean;
  store: ResourceAccessStore;
  sql: SqlClient;
  context(tenantId: string, actor: AuthActor | undefined): Promise<ResourceAccessContext | null>;
}

type Variables = {
  tenant_id: string;
  auth_actor?: AuthActor;
  access: ResourceAccessContext | null;
};

const tables = { agent: "agents", session: "sessions", file: "files", artifact: "saved_artifacts", memory_store: "memory_stores", vault: "vaults" } as const;
const isType = (type: string): type is ResourceType => type === "skill" || Object.hasOwn(tables, type);
const isId = (id: unknown): id is string => typeof id === "string" && id.length > 0
  && id.length <= 512 && id.trim() === id && !/[\s\x00-\x1f\x7f/\\]/.test(id);
const humanAdmin = (access: ResourceAccessContext | null) => access?.principal.type === "user"
  && (access.role === "admin" || access.role === "owner");

async function bodyObject(req: { json(): Promise<unknown> }): Promise<Record<string, unknown> | null> {
  const body = await req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
}

/** Mount with app.route('/v1/oma/access', buildResourceAccessRoutes(deps)). */
export function buildResourceAccessRoutes(deps: ResourceAccessRoutesDeps) {
  const { store, sql } = deps;
  const app = new Hono<{ Variables: Variables }>();

  app.use("*", async (c, next) => {
    if (deps.authDisabled && c.req.method === "GET" && c.req.path.endsWith("/self")) {
      return c.json({ role: null, principal: { type: "system", id: "auth-disabled" }, mode: "legacy", auth_disabled: true });
    }
    const actor = c.get("auth_actor");
    const tenantId = c.get("tenant_id");
    if (!actor || !isId(actor.id) || !tenantId) return c.json({ error: "Authentication required" }, 401);
    const access = await deps.context(tenantId, actor);
    if (access && (access.tenantId !== tenantId || access.principal.type !== actor.type || access.principal.id !== actor.id)) {
      return c.json({ error: "Invalid access context" }, 403);
    }
    c.set("access", access);
    return next();
  });

  const keys = async (tenantId: string) => {
    // Explicit projection: hashes and other credential material never leave SQL.
    const { results = [] } = await sql.prepare(`SELECT id, name, prefix, created_at FROM api_keys
      WHERE tenant_id = ? AND revoked_at IS NULL ORDER BY created_at DESC, id`).bind(tenantId)
      .all<{ id: string; name: string; prefix: string; created_at: number }>();
    return Promise.all(results.map(async (key) => ({ ...key, role: await store.getKeyRole(tenantId, key.id) })));
  };
  const audit = (tenantId: string, actor: AuthActor, operation: string, details: unknown) => store.audit({
    tenant_id: tenantId, actor_type: actor.type, actor_id: actor.id, operation, details,
  });
  const exists = async (tenantId: string, type: ResourceType, id: string) => {
    if (type === "skill") {
      // Node's shared SqlKvStore uses the default partition and tenant-prefixed keys.
      return !!await sql.prepare(`SELECT key FROM kv_entries WHERE tenant_id = 'default' AND key = ?
        AND (expires_at IS NULL OR expires_at > ?)`)
        .bind(`t:${tenantId}:skill:${id}`, Date.now()).first();
    }
    if (type === "artifact") {
      return !!await sql.prepare("SELECT id FROM saved_artifacts WHERE tenant_id = ? AND id = ?")
        .bind(tenantId, id).first();
    }
    if (type === "agent_package") {
      return !!await sql.prepare(`SELECT key FROM kv_entries WHERE tenant_id = 'default' AND key = ?
        AND (expires_at IS NULL OR expires_at > ?)`)
        .bind(`t:${tenantId}:agent-package:${id}`, Date.now()).first();
    }
    return !!await sql.prepare(`SELECT id FROM ${tables[type]} WHERE tenant_id = ? AND id = ?`)
      .bind(tenantId, id).first();
  };

  app.get("/self", async (c) => c.json({
    role: c.get("access")?.role ?? null,
    principal: { type: c.get("auth_actor")!.type, id: c.get("auth_actor")!.id },
    mode: await store.getMode(c.get("tenant_id")),
  }));

  app.get("/", async (c) => {
    const access = c.get("access");
    if (!humanAdmin(access)) return c.json({ error: "Human workspace administrator required" }, 403);
    const tenantId = c.get("tenant_id");
    const [mode, report, keyList] = await Promise.all([store.getMode(tenantId), store.report(tenantId), keys(tenantId)]);
    // The migration UI only needs unresolved entries. Returning every resolved
    // record turns this operational endpoint into an unbounded resource catalog.
    const pending = report.records.filter((record) => record.migration_state === "needs_review" || !record.owner_id);
    const summary = { tenant_id: report.tenant_id, unresolved: report.unresolved, counts: report.counts };
    return c.json({ mode, role: access!.role, principal: access!.principal, resources: pending, report: summary, keys: keyList });
  });

  /** Exact resource lookup for daily permission administration; never list the whole registry. */
  app.get("/resources/:type/:id", async (c) => {
    if (!humanAdmin(c.get("access"))) return c.json({ error: "Human workspace administrator required" }, 403);
    const type = c.req.param("type");
    const id = c.req.param("id");
    if (!isType(type) || !isId(id)) return c.json({ error: "Invalid resource type or ID" }, 400);
    const tenantId = c.get("tenant_id");
    if (!await exists(tenantId, type, id)) return c.json({ error: "Resource not found" }, 404);
    const resource = await store.get(tenantId, type, id);
    if (!resource) return c.json({ error: "Resource has not been inventoried" }, 404);
    return c.json(resource);
  });

  app.get("/audit", async (c) => {
    if (!humanAdmin(c.get("access"))) return c.json({ error: "Human workspace administrator required" }, 403);
    const { results = [] } = await sql.prepare(`SELECT id, tenant_id, actor_type, actor_id, operation, details_json, created_at
      FROM access_audit WHERE tenant_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`)
      .bind(c.get("tenant_id")).all<AccessAuditRecord>();
    return c.json({ data: results.map(({ details_json, ...entry }) => ({ ...entry, details: JSON.parse(details_json) })) });
  });

  app.post("/migrate", async (c) => {
    if (!humanAdmin(c.get("access"))) return c.json({ error: "Human workspace administrator required" }, 403);
    const tenantId = c.get("tenant_id");
    if (c.req.query("dry_run") === "true") {
      // Inventory only: do not invoke backfill, schema creation, or registration.
      const inventory: { resource_type: ResourceType; resource_id: string }[] = [];
      for (const [type, table] of Object.entries(tables)) {
        const { results = [] } = await sql.prepare(`SELECT id FROM ${table} WHERE tenant_id = ?`)
          .bind(tenantId).all<{ id: string }>();
        inventory.push(...results.map(({ id }) => ({ resource_type: type as ResourceType, resource_id: id })));
      }
      const prefix = `t:${tenantId}:skill:`;
      const { results = [] } = await sql.prepare(`SELECT key FROM kv_entries WHERE tenant_id = 'default'
        AND (expires_at IS NULL OR expires_at > ?)`)
        .bind(Date.now()).all<{ key: string }>();
      inventory.push(...results.filter(({ key }) => key.startsWith(prefix) && key.length > prefix.length)
        .map(({ key }) => ({ resource_type: "skill" as const, resource_id: key.slice(prefix.length) })));
      const registered = await Promise.all(inventory.map(({ resource_type, resource_id }) => store.get(tenantId, resource_type, resource_id)));
      const existing = registered.filter(Boolean).length;
      return c.json({ dry_run: true, scanned: inventory.length, existing, pending: inventory.length - existing });
    }
    const report = await store.backfill(tenantId);
    await audit(tenantId, c.get("auth_actor")!, "access.migrate", {
      scanned: report.scanned, inserted: report.inserted, existing: report.existing, counts: report.counts,
    });
    return c.json(report);
  });

  app.post("/migrate/defaults", async (c) => {
    if (!humanAdmin(c.get("access"))) return c.json({ error: "Human workspace administrator required" }, 403);
    const body = await bodyObject(c.req);
    if (!body || body.policy !== "legacy_compatible" || (body.dry_run !== undefined && typeof body.dry_run !== "boolean")) {
      return c.json({ error: "policy must be legacy_compatible and dry_run must be boolean" }, 400);
    }
    const tenantId = c.get("tenant_id");
    const result = await store.resolveLegacyDefaults(tenantId, body.dry_run === true);
    if (!result.dry_run && result.resolved > 0) {
      await audit(tenantId, c.get("auth_actor")!, "access.migrate_defaults", {
        policy: result.policy, candidates: result.candidates, resolved: result.resolved,
        remaining: result.remaining, counts: result.report.counts,
      });
    }
    return c.json(result);
  });

  app.put("/mode", async (c) => {
    if (!humanAdmin(c.get("access"))) return c.json({ error: "Human workspace administrator required" }, 403);
    const body = await bodyObject(c.req);
    if (!body || Object.keys(body).some((key) => key !== "mode") || !["legacy", "shadow", "enforce"].includes(body.mode as string)) {
      return c.json({ error: "mode must be legacy, shadow, or enforce" }, 400);
    }
    const mode = body.mode as "legacy" | "shadow" | "enforce";
    const tenantId = c.get("tenant_id");
    const before = await store.getMode(tenantId);
    if (mode === "enforce") {
      const report = await store.backfill(tenantId);
      await audit(tenantId, c.get("auth_actor")!, "access.migrate", {
        reason: "enforce", scanned: report.scanned, inserted: report.inserted, existing: report.existing, counts: report.counts,
      });
      const unassigned = (await keys(tenantId)).filter((key) => key.role === null).map((key) => key.id);
      if (report.counts.needs_review > 0 || unassigned.length > 0 || report.warnings.length > 0) {
        await audit(tenantId, c.get("auth_actor")!, "access.mode_blocked", {
          before, requested: mode, unresolved: report.counts.needs_review, unassigned_api_keys: unassigned,
          warning_count: report.warnings.length,
        });
        return c.json({ error: "Resolve migration issues and assign all active API key roles before enforcement",
          unresolved: report.counts.needs_review, unassigned_api_keys: unassigned, warnings: report.warnings }, 409);
      }
    }
    await store.setMode(tenantId, mode);
    await audit(tenantId, c.get("auth_actor")!, "access.mode", { before, after: mode });
    return c.json({ mode });
  });

  app.patch("/resources/:type/:id", async (c) => {
    const type = c.req.param("type");
    const id = c.req.param("id");
    if (!isType(type) || !isId(id)) return c.json({ error: "Invalid resource type or ID" }, 400);
    const access = c.get("access");
    if (!access) return c.json({ error: "Resource access required" }, 403);
    const body = await bodyObject(c.req);
    if (!body || Object.keys(body).length === 0 || Object.keys(body).some((key) => !["visibility", "owner_type", "owner_id"].includes(key))) {
      return c.json({ error: "Only visibility, owner_type, and owner_id may be changed" }, 400);
    }
    const transfer = "owner_type" in body || "owner_id" in body;
    if (transfer && !humanAdmin(access)) return c.json({ error: "Human workspace administrator required for ownership transfer" }, 403);
    // Visibility defines workspace sharing scope. It is deliberately managed by
    // human workspace administrators, rather than by individual resource owners.
    if ("visibility" in body && !humanAdmin(access)) {
      return c.json({ error: "Human workspace administrator required for visibility changes" }, 403);
    }
    if ("visibility" in body && (body.visibility !== "private" && body.visibility !== "workspace")) {
      return c.json({ error: "visibility must be private or workspace" }, 400);
    }
    const tenantId = c.get("tenant_id");
    if (transfer && body.owner_type === "system") {
      if ("owner_id" in body && body.owner_id !== tenantId) {
        return c.json({ error: "Workspace-managed custody requires this workspace's ID" }, 400);
      }
      body.owner_id = tenantId;
    } else if (transfer && ((body.owner_type !== "user" && body.owner_type !== "api_key") || !isId(body.owner_id))) {
      return c.json({ error: "Transfer requires user, api_key, or workspace-managed system custody" }, 400);
    }
    if (!await exists(tenantId, type, id)) return c.json({ error: "Resource not found" }, 404);
    const before = await store.get(tenantId, type, id);
    if (!humanAdmin(access) && (!before || before.migration_state !== "resolved"
      || before.owner_type !== access.principal.type || before.owner_id !== access.principal.id
      || !decideResourceAccess(access, "update", type, {
        tenantId: before.tenant_id, type, id,
        ownerType: before.owner_type, ownerId: before.owner_id,
        visibility: before.visibility, migrationState: before.migration_state,
      }))) {
      return c.json({ error: "Resource ownership and update permission required" }, 403);
    }
    if (type === "session" && body.visibility === "workspace" && await store.getMode(tenantId) !== "enforce") {
      return c.json({ error: "Session sharing requires workspace access enforcement" }, 409);
    }
    if (!before && !transfer) return c.json({ error: "Resource ownership must be migrated or assigned first" }, 409);
    if (transfer && body.owner_type !== "system") {
      const target = body.owner_type === "user"
        ? await sql.prepare("SELECT user_id FROM membership WHERE tenant_id = ? AND user_id = ?").bind(tenantId, body.owner_id).first()
        : await sql.prepare("SELECT id FROM api_keys WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL").bind(tenantId, body.owner_id).first();
      if (!target) return c.json({ error: "Owner must be an active principal in this workspace" }, 400);
    }
    const after = {
      ...(before ?? { tenant_id: tenantId, resource_type: type, resource_id: id,
        owner_type: null, owner_id: null, visibility: "private" as const, migration_state: "needs_review" as const }),
      ...(transfer ? { owner_type: body.owner_type as "user" | "api_key" | "system", owner_id: body.owner_id as string, migration_state: "resolved" as const } : {}),
      ...("visibility" in body ? { visibility: body.visibility as "private" | "workspace" } : {}),
    };
    // The source resource's immutable created_by fields are never rewritten.
    await store.put(after);
    await audit(tenantId, c.get("auth_actor")!, "access.resource", { resource_type: type, resource_id: id, before, after });
    return c.json(after);
  });

  app.patch("/keys/:id", async (c) => {
    if (!humanAdmin(c.get("access"))) return c.json({ error: "Human workspace administrator required" }, 403);
    const id = c.req.param("id");
    const body = await bodyObject(c.req);
    if (!isId(id) || !body || Object.keys(body).some((key) => key !== "role") || !["member", "operator", "admin"].includes(body.role as string)) {
      return c.json({ error: "A valid key ID and role member, operator, or admin are required" }, 400);
    }
    const tenantId = c.get("tenant_id");
    if (!await sql.prepare("SELECT id FROM api_keys WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL").bind(tenantId, id).first()) {
      return c.json({ error: "Active API key not found" }, 404);
    }
    const before = await store.getKeyRole(tenantId, id);
    const role = body.role as "member" | "operator" | "admin";
    await store.setKeyRole(tenantId, id, role);
    await audit(tenantId, c.get("auth_actor")!, "access.key_role", { key_id: id, before, after: role });
    return c.json({ id, role });
  });

  return app;
}

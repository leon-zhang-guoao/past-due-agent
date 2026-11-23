import type { Context, MiddlewareHandler } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import { decideResourceAccess, type ResourceAccessContext, type ResourceRecord } from "@open-managed-agents/authorization";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { KvStore } from "@open-managed-agents/kv-store";
import type { RouteServices } from "@open-managed-agents/http-routes";
import { ResourceAccessStore, ownershipFromCreator, type ResourceType, type ResourceAccessRecord } from "./resource-access-store.js";
import { isBuiltinSkillId } from "../routes/skills.js";
import { experimentalFeatureForPath } from "./experimental-features.js";

const resourcePaths: Record<string, ResourceType> = {
  agents: "agent", "agent-packages": "agent_package", sessions: "session", files: "file", artifacts: "artifact", skills: "skill", memory_stores: "memory_store", vaults: "vault",
};
const tables: Record<Exclude<ResourceType, "skill" | "agent_package">, string> = {
  agent: "agents", session: "sessions", file: "files", artifact: "saved_artifacts", memory_store: "memory_stores", vault: "vaults",
};
const roles = ["member", "operator", "admin", "owner"] as const;
type Actor = Pick<AuthActor, "type" | "id">;
type Json = Record<string, any>;

function sharedSessionSummary(session: Json): Json {
  const { id, type, title, status, agent_id, agent, environment_id, created_at, updated_at,
    archived_at, terminated_at, stats } = session;
  return {
    id, type, title, status, agent_id, environment_id, created_at, updated_at, archived_at, terminated_at, stats,
    agent: agent && {
      type: agent.type, id: agent.id, version: agent.version, name: agent.name, model: agent.model,
      description: null, system: null, tools: [], skills: [], mcp_servers: [], multiagent: null,
    },
    resources: [], outcome_evaluations: [], usage: {}, read_only: true,
  };
}

export function accessPath(path: string): string {
  return path.replace(/^\/v1(?=\/|$)/, "").replace(/^\/oma(?=\/|$)/, "").replace(/\/+$/, "") || "/";
}

/** The Node boundary resolves live membership/Key roles on every request. The
 * persisted access record owns visibility; historical created_by stays audit-only. */
export class NodeResourceAccess {
  constructor(readonly store: ResourceAccessStore, private sql: SqlClient, private kv: KvStore, private authDisabled = false) {}

  async context(tenantId: string, actor?: Actor): Promise<ResourceAccessContext | null> {
    if (!actor) return null;
    if (actor.type === "api_key") {
      const key = await this.sql.prepare("SELECT id FROM api_keys WHERE tenant_id = ? AND id = ? AND revoked_at IS NULL")
        .bind(tenantId, actor.id).first();
      if (!key) return null;
      const role = await this.store.getKeyRole(tenantId, actor.id);
      return role ? { tenantId, principal: actor, role } : null;
    }
    const member = await this.sql.prepare("SELECT role FROM membership WHERE tenant_id = ? AND user_id = ?")
      .bind(tenantId, actor.id).first<{ role: string }>();
    return member && roles.includes(member.role as typeof roles[number])
      ? { tenantId, principal: actor, role: member.role as ResourceAccessContext["role"] } : null;
  }

  async humanAdmin(tenantId: string, actor?: Actor): Promise<boolean> {
    if (actor?.type !== "user") return false;
    const ctx = await this.context(tenantId, actor);
    return ctx?.role === "admin" || ctx?.role === "owner";
  }

  async source(tenantId: string, type: ResourceType, id: string): Promise<Json | null> {
    if (type === "skill" || type === "agent_package") {
      const raw = await this.kv.get(type === "skill" ? `t:${tenantId}:skill:${id}` : `t:${tenantId}:agent-package:${id}`);
      if (!raw) return null;
      try { return JSON.parse(raw); } catch { return null; }
    }
    return this.sql.prepare(`SELECT * FROM ${tables[type]} WHERE tenant_id = ? AND id = ?`)
      .bind(tenantId, id).first<Json>();
  }

  async record(tenantId: string, type: ResourceType, id: string): Promise<ResourceAccessRecord | null> {
    // Immutable product catalog entries are shared capabilities, not legacy
    // tenant-owned KV resources. Custom IDs never inherit this exception.
    if (type === "skill" && isBuiltinSkillId(id)) return {
      tenant_id: tenantId, resource_type: type, resource_id: id,
      owner_type: "system", owner_id: "builtin", visibility: "workspace", migration_state: "resolved",
    };
    // Always verify the business resource, including its tenant, before using an
    // access record. A failed deletion cannot leave a reusable authorization grant.
    const source = await this.source(tenantId, type, id);
    if (!source) return null;
    const saved = await this.store.get(tenantId, type, id);
    if (saved) return saved;
    const record: ResourceAccessRecord = {
      tenant_id: tenantId, resource_type: type, resource_id: id,
      visibility: "private", ...ownershipFromCreator(source),
    };
    await this.store.register(record);
    return await this.store.get(tenantId, type, id);
  }

  permitted(ctx: ResourceAccessContext | null, action: string, type: string, row?: ResourceAccessRecord | null): boolean {
    if (!ctx) return false;
    if (row === null) return false;
    if (row?.migration_state === "needs_review" && ctx.role !== "admin" && ctx.role !== "owner") return false;
    const resource: ResourceRecord | undefined = row ? {
      tenantId: row.tenant_id, type: row.resource_type, id: row.resource_id,
      ownerType: row.owner_type ?? "system", ownerId: row.owner_id ?? "unresolved",
      visibility: row.visibility, migrationState: row.migration_state,
    } : undefined;
    return decideResourceAccess(ctx, action, type, resource);
  }

  /** Reusable resource check for ancillary routes that operate on a Vault
   * without being mounted below `/v1/vaults/:id`. */
  async can(tenantId: string, actor: Actor | undefined, action: string, type: ResourceType, id: string): Promise<boolean> {
    const ctx = await this.context(tenantId, actor);
    return this.permitted(ctx, action, type, await this.record(tenantId, type, id));
  }

  /** Keep evidence access at the same boundary as Session detail and output routes. */
  async sessionEvidenceScope(tenantId: string, actor: Actor, sessionId: string): Promise<"text" | "detail" | null> {
    if (this.authDisabled) return "detail";
    const [context, record, mode] = await Promise.all([
      this.context(tenantId, actor), this.record(tenantId, "session", sessionId), this.store.getMode(tenantId),
    ]);
    if (this.permitted(context, "update", "session", record)) return "detail";
    if (record?.visibility === "workspace") {
      return mode === "enforce" && this.permitted(context, "read", "session", record) ? "text" : null;
    }
    if (this.permitted(context, "read", "session", record)) return "detail";
    if (context && record && mode === "enforce" && await this.canReadScheduledSession(tenantId, actor, sessionId)) return "detail";
    return null;
  }

  private async canReadScheduledSession(tenantId: string, actor: Actor | undefined, sessionId: string): Promise<boolean> {
    if (actor?.type !== "user") return false;
    const session = await this.source(tenantId, "session", sessionId);
    const agentId = typeof session?.agent_id === "string" ? session.agent_id : null;
    if (!agentId) return false;
    const scheduledRun = await this.sql.prepare(
      `SELECT 1 AS one FROM agent_schedule_runs r
        JOIN agent_schedules s ON s.id = r.schedule_id AND s.tenant_id = r.tenant_id
        WHERE r.tenant_id = ? AND r.session_id = ? AND s.agent_id = ? LIMIT 1`,
    ).bind(tenantId, sessionId, agentId).first();
    return !!scheduledRun && this.can(tenantId, actor, "update", "agent", agentId);
  }

  async skillReferenceReader(tenantId: string, actor: Actor | undefined) {
    const mode = await this.store.getMode(tenantId);
    const context = await this.context(tenantId, actor);
    return async (kind: "agent" | "session", id: string): Promise<boolean> => {
      if (this.authDisabled || (mode !== "enforce" && kind === "agent")) return true;
      const record = await this.record(tenantId, kind, id);
      // Shared Session summaries omit Skill bindings.
      if (kind === "session" && record?.visibility === "workspace"
        && !this.permitted(context, "update", kind, record)) return false;
      return mode !== "enforce" || this.permitted(context, "read", kind, record)
        || (kind === "session" && !!record && await this.canReadScheduledSession(tenantId, actor, id));
    };
  }

  async allowedIds(c: Context, type: ResourceType): Promise<string[] | undefined> {
    return this.permittedIds(c.get("tenant_id"), c.get("auth_actor"), "read", type);
  }

  async permittedIds(tenantId: string, actor: Actor | undefined, action: "read" | "use", type: ResourceType): Promise<string[] | undefined> {
    if (this.authDisabled || !tenantId || await this.store.getMode(tenantId) !== "enforce") return undefined;
    const ctx = await this.context(tenantId, actor);
    if (!ctx) return [];
    if (ctx.role === "admin" || ctx.role === "owner") return undefined;
    const report = await this.store.report(tenantId);
    return report.records.filter((row) => row.resource_type === type && this.permitted(ctx, action, type, row)).map((row) => row.resource_id);
  }

  /** Request-local service facade applies authorization before DB pagination.
   * Internal runtime service calls keep their already-authorized Session binding. */
  services(c: Context, services: RouteServices): RouteServices {
    const scope = <T extends object>(target: T, type: ResourceType): T => new Proxy(target, {
      get: (object, key, receiver) => {
        const value = Reflect.get(object, key, receiver);
        if (key === "listPage" && typeof value === "function") return async (input: Json) => value.call(object, { ...input, permittedIds: await this.allowedIds(c, type) });
        return typeof value === "function" ? value.bind(object) : value;
      },
    });
    return {
      ...services,
      agents: scope(services.agents, "agent"),
      sessions: scope(services.sessions, "session"),
    };
  }

  middleware(): MiddlewareHandler {
    return async (c, next) => {
      if (this.authDisabled) return next();
      const tenantId = c.get("tenant_id") as string | undefined;
      const actor = c.get("auth_actor") as Actor | undefined;
      // Runtime worker/MCP proxy paths have their own credential boundary.
      if (!tenantId) return next();
      const path = accessPath(c.req.path);
      const parts = path.split("/").filter(Boolean);
      const mode = await this.store.getMode(tenantId);
      const ctx = await this.context(tenantId, actor);
      const method = c.req.method;
      const read = method === "GET" || method === "HEAD";
      const deny = (status: 403 | 404 = 403) => c.json({ error: { code: status === 404 ? "resource_not_found" : "resource_access_denied", message: status === 404 ? "Resource not found" : "This principal is not permitted to perform this action" } }, status);
      // Key management is always human-admin-only; keys never impersonate their
      // creator on account, organization, runtime pairing or membership endpoints.
      if (parts[0] === "api_keys" || (parts[0] === "me" && parts[1] === "cli-tokens")) {
        if (!await this.humanAdmin(tenantId, actor)) return deny();
      }
      if (actor?.type === "api_key" && ["me", "tenants", "org"].includes(parts[0])) return deny();
      if (parts[0] === "access") return next();
      // An unresolved/revoked principal has no resource capability, including on
      // ancillary routes that do not map to one of the five owned resource types.
      if (mode === "enforce" && !ctx) return deny(read && parts[1] ? 404 : 403);
      let type = resourcePaths[parts[0]];
      let id = parts[1];
      const specialCreate = type === "skill" && method === "POST" && (id === "upload" || (id === "github" && ["preview", "install"].includes(parts[2])));
      if (specialCreate) id = undefined!;
      // Feedback belongs to the caller. Both operations require read access
      // to the source Session, including for readers of shared Sessions.
      const sessionFeedback = type === "session" && parts[2] === "response-feedback"
        && ((read && parts.length === 3) || (method === "PUT" && parts.length === 4));
      const bodylessSessionRead = type === "session" && (parts[2] === "evaluation_case_draft" ||
        (parts[2] === "outputs" && parts[3] === "artifacts" && ["save", "preview"].includes(parts[5])));
      const artifactPreviewRead = type === "artifact" && method === "POST" && parts[2] === "preview";
      const action = read || sessionFeedback || bodylessSessionRead || artifactPreviewRead ? "read" : !id ? "create" : method === "DELETE" && parts.length === 2 ? "delete"
        // Ask OMA inspection is a non-mutating read operation even though it
        // uses POST to carry a natural-language question. It must never turn a
        // read-only Agent viewer into an Agent editor.
        : type === "agent" && parts[2] === "ask_oma" ? "read"
        : type === "session" && ["events", "messages", "exec", "interrupt"].includes(parts[2]) ? "use" : "update";
      let row: ResourceAccessRecord | null | undefined;
      let body: Json = {};
      const inspectBody = !!type || (parts[0] === "me" && parts[1] === "cli-tokens");
      if (inspectBody && !read && !bodylessSessionRead && !artifactPreviewRead && method !== "DELETE") {
        if (c.req.header("content-type")?.includes("multipart/form-data")) {
          const form = await c.req.formData();
          body = { visibility: form.get("visibility") ?? undefined, scope_id: form.get("scope_id") ?? undefined };
        } else if (c.req.raw.body !== null) {
          // Match Hono's JSON handlers regardless of content-type. Otherwise a
          // text/plain request could bind a private dependency without checking it.
          try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
          if (!body || typeof body !== "object" || Array.isArray(body)) return c.json({ error: "Expected a JSON object" }, 400);
        }
        if (body.visibility !== undefined && body.visibility !== "private" && body.visibility !== "workspace") return c.json({ error: "visibility must be private or workspace" }, 400);
        if (type === "session" && body.visibility === "workspace") return c.json({ error: "Change Session visibility in workspace Permissions after creation" }, 400);
        if (!id && type === "memory_store" && body.visibility === "workspace" && !await this.humanAdmin(tenantId, actor) &&
          (ctx?.role !== "operator")) return deny();
        if (!id && type === "vault" && body.visibility === "workspace" && !await this.humanAdmin(tenantId, actor)) return deny();
      }
      if (parts[0] === "me" && parts[1] === "cli-tokens" && body.tenant_id !== undefined &&
        (typeof body.tenant_id !== "string" || !await this.humanAdmin(body.tenant_id, actor))) return deny();
      if (type && id && !(type === "agent" && id === "ask_oma")) row = await this.record(tenantId, type, id);
      // A create request has no stored access row yet. Give the centralized
      // policy a candidate owned by the caller so it can enforce the requested
      // visibility (for example, members may create private Agents/Skills but
      // never workspace-scoped ones) before the route performs its write.
      const candidate = type && !id && actor ? {
        tenant_id: tenantId, resource_type: type, resource_id: "__new__",
        owner_type: actor.type, owner_id: actor.id,
        visibility: body.visibility ?? "private", migration_state: "resolved",
      } satisfies ResourceAccessRecord : row;
      let allowed = type ? this.permitted(ctx, action, type, candidate) : true;
      const sharedSessionViewer = type === "session" && !!id && row?.visibility === "workspace"
        && !this.permitted(ctx, "update", "session", row);
      const sharedSessionProjection = read && (parts.length === 2
        || (parts.length === 3 && parts[2] === "events" && !c.req.header("accept")?.includes("text/event-stream")));
      if (sharedSessionViewer && (!allowed || mode !== "enforce" || !(sessionFeedback || sharedSessionProjection))) {
        return deny(read || sessionFeedback || bodylessSessionRead || artifactPreviewRead ? 404 : 403);
      }
      // Sharing scope is governed centrally. Resource owners can update their
      // own content, but only human workspace admins/owners can change an
      // existing resource's visibility.
      if (body.visibility !== undefined && id && !await this.humanAdmin(tenantId, actor)) return deny();
      // Surfaces carrying workspace-wide operations or credential configuration.
      if (["model_cards", "sandboxes", "dreams", "runtimes", "apps", "webhook_subscriptions"].includes(parts[0])) {
        allowed = ctx?.role === "admin" || ctx?.role === "owner";
      }
      // Credential metadata is deliberately not workspace-readable. A Vault
      // owner (or admin/owner) can maintain its credentials; other members
      // may only consume a workspace Vault through a Session binding.
      if (type === "vault" && parts[2] === "credentials") allowed = this.permitted(ctx, "update", "vault", row);
      if (parts[0] === "model_cards" && read && parts.length <= 2) allowed = !!ctx;
      if (parts[0] === "environments") allowed = read && parts.length <= 2 ? !!ctx : ctx?.role === "admin" || ctx?.role === "owner";
      if (actor?.type === "api_key" && parts[0] === "runtimes") allowed = false;
      // Cron Sessions are created by the system actor. Their Agent owner may
      // inspect the run result even though the Session's creator is not a user.
      if (!allowed && mode === "enforce" && type === "session" && action === "read" && id) {
        allowed = await this.canReadScheduledSession(tenantId, actor, id);
      }
      // Experimental aggregate services still have tenant-wide internal access.
      // Entitlement alone must not expose those services to ordinary principals.
      if (experimentalFeatureForPath(path)) allowed = ctx?.role === "admin" || ctx?.role === "owner";

      const checkBinding = async (resourceType: ResourceType, resourceId: unknown, writable = false) => {
        if (typeof resourceId !== "string" || !resourceId) { allowed = false; return; }
        const resource = await this.record(tenantId, resourceType, resourceId);
        if (!this.permitted(ctx, "use", resourceType, resource) || (writable && !this.permitted(ctx, "update", resourceType, resource))) allowed = false;
      };
      const checkManagedBinding = async (table: "environments" | "model_cards", resourceId: unknown) => {
        if (typeof resourceId !== "string" || !resourceId) { allowed = false; return; }
        if (table === "environments" && resourceId === "env-local-runtime") {
          allowed &&= ctx?.role === "admin" || ctx?.role === "owner"; return;
        }
        if (!await this.sql.prepare(`SELECT id FROM ${table} WHERE tenant_id = ? AND id = ?`)
          .bind(tenantId, resourceId).first()) allowed = false;
      };
      if (!read && method !== "DELETE") {
        if (type === "agent") {
          for (const skill of Array.isArray(body.skills) ? body.skills : []) await checkBinding("skill", skill.skill_id);
          for (const agent of Array.isArray(body.callable_agents) ? body.callable_agents : []) await checkBinding("agent", agent.id);
          for (const agent of Array.isArray(body.multiagent?.agents) ? body.multiagent.agents : []) await checkBinding("agent", typeof agent === "string" ? agent : agent.id);
          if (body.runtime_binding || body._oma?.runtime_binding) allowed &&= ctx?.role === "admin" || ctx?.role === "owner";
          for (const card of [body.model_card_id, body.aux_model_card_id, body._oma?.model_card_id]) {
            if (card !== undefined && card !== null) await checkManagedBinding("model_cards", card);
          }
        }
        if (type === "agent_package" && parts[2] === "assets") {
          await checkBinding("file", body.file_id);
        }
        if (type === "session") {
          if (!id) await checkBinding("agent", typeof body.agent === "string" ? body.agent : body.agent?.id);
          if (!id) {
            const environment = body.environment_id ?? (typeof body.environment === "string" ? body.environment : body.environment?.id);
            if (environment !== undefined) await checkManagedBinding("environments", environment);
            for (const vault of Array.isArray(body.vault_ids) ? body.vault_ids : []) await checkBinding("vault", vault);
          }
          const bindings = !id ? body.resources : parts[2] === "resources" ? [body] : [];
          for (const resource of Array.isArray(bindings) ? bindings : []) {
            if (resource.type === "file") await checkBinding("file", resource.file_id);
            if (resource.type === "memory_store") await checkBinding("memory_store", resource.memory_store_id, resource.access !== "read_only");
          }
          // This endpoint persists store_id, unlike /resources' memory_store_id.
          if (parts[2] === "memory_stores") await checkBinding("memory_store", body.store_id, body.access !== "read_only");
          if (parts[2] === "events" || parts[2] === "messages") {
            // Content can include nested tool-result blocks. Validate references
            // before the event is appended, resolved, mounted, or streamed.
            const pending: unknown[] = parts[2] === "events" ? [body.events] : [body.content];
            const fileIds = new Set<unknown>();
            while (pending.length) {
              const value = pending.pop();
              if (Array.isArray(value)) { for (const child of value) pending.push(child); continue; }
              if (!value || typeof value !== "object") continue;
              const block = value as Record<string, unknown>;
              if (block.type === "file" && "file_id" in block) fileIds.add(block.file_id);
              if (Array.isArray(block._mount_file_ids)) for (const fileId of block._mount_file_ids) fileIds.add(fileId);
              for (const child of Object.values(block)) pending.push(child);
            }
            for (const fileId of fileIds) await checkBinding("file", fileId);
          }
        }
        if (type === "file" && body.scope_id) {
          const parent = await this.record(tenantId, "session", body.scope_id);
          allowed &&= this.permitted(ctx, "update", "session", parent);
        }
      }
      if (!allowed && mode === "shadow") await this.store.audit({ tenant_id: tenantId, actor_type: actor?.type ?? "system", actor_id: actor?.id ?? null, operation: "shadow.denied", details: { method, type, id, action } });
      if (!allowed && (mode === "enforce" || (sessionFeedback && !this.authDisabled))) {
        return deny((read || sessionFeedback || bodylessSessionRead || artifactPreviewRead) && id ? 404 : 403);
      }
      await next();
      if (c.res.ok && !read && parts[0] === "api_keys") {
        const result = await c.res.clone().json() as Json;
        await this.store.audit({ tenant_id: tenantId, actor_type: actor?.type ?? "system", actor_id: actor?.id ?? null,
          operation: "api_key." + (method === "POST" ? "create" : method === "DELETE" ? "revoke" : "role"),
          details: { key_id: result.id, role: result.role } });
      }
      if (!c.res.ok || (!type && !["model_cards", "environments"].includes(parts[0])) || !c.res.headers.get("content-type")?.includes("application/json")) return;
      let payload = await c.res.clone().json() as Json;
      if (!type) {
        if (mode === "enforce" && ctx?.role !== "admin" && ctx?.role !== "owner" && read) {
          const metadata = (value: Json) => Object.fromEntries(["id", "name", "model_id", "model", "provider", "is_default", "status", "created_at", "updated_at", "archived_at"].filter(key => key in value).map(key => [key, value[key]]));
          const safe = Array.isArray(payload.data) ? { ...payload, data: payload.data.map(metadata) } : metadata(payload);
          c.res = c.json(safe);
          c.res.headers.set("cache-control", "private, no-store");
        }
        return;
      }
      if (sharedSessionViewer && parts[2] === "events" && Array.isArray(payload.data)) {
        payload.data = payload.data.flatMap((entry: Json) => {
          const event = entry.data ?? entry;
          if (event.type !== "user.message" && event.type !== "agent.message") return [];
          const content = Array.isArray(event.content)
            ? event.content.flatMap((block: Json) => block.type === "text" && typeof block.text === "string"
              ? [{ type: "text", text: block.text }] : [])
            : [];
          return content.length ? [{ seq: entry.seq, ts: entry.ts, type: event.type, data: { type: event.type, content } }] : [];
        });
      } else if (sharedSessionViewer && !sessionFeedback) {
        payload = sharedSessionSummary(payload);
      }
      const created = !read && (!id || (type === "session" && parts[2] === "files")) && c.res.status === 201;
      const createdType = type === "session" && parts[2] === "files" ? "file" : type;
      if (created && typeof payload.id === "string" && actor) {
        // Replay must preserve the first creator and visibility.
        const replay = c.res.headers.has("Idempotency-Replayed");
        const existing = await this.store.get(tenantId, createdType, payload.id)
          ?? (replay ? await this.record(tenantId, createdType, payload.id) : null);
        if (replay && !existing) { c.res = deny(404); return; }
        if (existing && mode === "enforce" && !this.permitted(ctx, "read", createdType, existing)) {
          c.res = deny(404); return;
        }
        await this.store.register({ tenant_id: tenantId, resource_type: createdType, resource_id: payload.id,
          owner_type: actor.type, owner_id: actor.id, visibility: body.visibility ?? "private", migration_state: "resolved" });
      }
      if (id && body.visibility !== undefined && !read && row) {
        await this.store.put({ ...row, visibility: body.visibility });
      }
      if (method === "DELETE" && parts.length === 2 && id) await this.store.remove(tenantId, type, id);
      // Unpaginated Skill/Memory listings are scoped here. Paginated SQL resource
      // lists are additionally scoped in services, before LIMIT/cursor generation.
      if (Array.isArray(payload.data) && !id) {
        const visible: Json[] = [];
        for (const item of payload.data) {
          const itemRow = typeof item.id === "string" ? await this.record(tenantId, type, item.id) : null;
          if (mode === "enforce" && !this.permitted(ctx, "read", type, itemRow)) continue;
          const sharedViewer = type === "session" && itemRow?.visibility === "workspace"
            && !this.permitted(ctx, "update", "session", itemRow);
          if (sharedViewer && (mode !== "enforce" || !this.permitted(ctx, "read", type, itemRow))) continue;
          visible.push({ ...(sharedViewer ? sharedSessionSummary(item) : item), ...(itemRow ? { visibility: itemRow.visibility, migration_state: itemRow.migration_state, owner: { type: itemRow.owner_type, id: itemRow.owner_id } } : {}) });
        }
        payload.data = visible;
      } else if (typeof payload.id === "string" && (parts.length <= 2 || created)) {
        const access = await this.store.get(tenantId, createdType, payload.id) ?? await this.record(tenantId, createdType, payload.id);
        if (access) Object.assign(payload, { visibility: access.visibility, migration_state: access.migration_state, owner: { type: access.owner_type, id: access.owner_id } });
      }
      const headers = new Headers(c.res.headers);
      headers.delete("content-length");
      headers.set("cache-control", "private, no-store");
      c.res = new Response(JSON.stringify(payload), { status: c.res.status, headers });
    };
  }
}

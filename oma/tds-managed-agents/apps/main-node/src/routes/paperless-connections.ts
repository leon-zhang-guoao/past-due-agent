import { resolvePaperlessCredential } from "../lib/paperless-authority.js";
import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import type { CredentialService } from "@open-managed-agents/credentials-store";
import type { VaultService } from "@open-managed-agents/vaults-store";
import {
  PaperlessConnectionStore, paperlessConnectionUsable, type PaperlessConnection, type PaperlessHealth,
  type PaperlessPrincipal,
} from "../lib/paperless-connection-store.js";
import { PaperlessDocumentService } from "../lib/paperless-document.js";

type Input = Omit<PaperlessConnection, "id" | "health">;
type Access = { role: string } | null;
type Vars = { Variables: { tenant_id: string; auth_actor?: AuthActor } };

export function parsePaperlessConnectionInput(raw: unknown, allowedOrigins: readonly string[]): Input | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "Expected an object";
  const body = raw as Record<string, unknown>;
  if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 120) return "name is required (max 120 characters)";
  if (typeof body.url !== "string") return "url is required";
  let url: URL;
  try { url = new URL(body.url); } catch { return "Invalid Paperless URL"; }
  if (!allowedOrigins.includes(url.origin) || !["http:", "https:"].includes(url.protocol) ||
    url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    return "Paperless URL must be an approved origin without a path, credentials, query or fragment";
  }
  if (typeof body.approved_scope !== "string" || !body.approved_scope.trim() || body.approved_scope.length > 1000) return "approved_scope is required (max 1000 characters)";
  if (typeof body.vault_id !== "string" || !body.vault_id.trim() || typeof body.credential_id !== "string" || !body.credential_id.trim()) return "vault_id and credential_id are required";
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") return "enabled must be boolean";
  if (!Array.isArray(body.allowed_principals) || body.allowed_principals.length > 100 ||
    !body.allowed_principals.every((value): value is PaperlessPrincipal => !!value && typeof value === "object" &&
      (value.type === "user" || value.type === "api_key") && typeof value.id === "string" && value.id.length > 0 && value.id.length <= 200)) {
    return "allowed_principals must list at most 100 User Accounts or API Keys";
  }
  return {
    name: body.name.trim(), url: url.origin, approved_scope: body.approved_scope.trim(),
    vault_id: body.vault_id, credential_id: body.credential_id,
    allowed_principals: body.allowed_principals, enabled: body.enabled !== false,
  };
}

/** The allowlist is deployment controlled; a record cannot choose a new outbound host. */
export function buildPaperlessConnectionRoutes(deps: {
  store: PaperlessConnectionStore;
  credentials: CredentialService;
  vaults: VaultService;
  context(tenantId: string, actor?: AuthActor): Promise<Access>;
  allowedOrigins: readonly string[];
  fetcher?: typeof fetch;
  documents?: PaperlessDocumentService;
}) {
  const app = new Hono<Vars>();
  const fetcher = deps.fetcher ?? fetch;
  const credential = (tenantId: string, entry: Pick<Input, "vault_id" | "credential_id" | "url">) =>
    resolvePaperlessCredential(deps, tenantId, entry);
  app.get("/available", async (c) => {
    const actor = c.var.auth_actor;
    if (!actor || !await deps.context(c.var.tenant_id, actor)) return c.json({ error: "Workspace membership required" }, 403);
    const entries = await deps.store.list(c.var.tenant_id);
    const available = await Promise.all(entries.map(async (entry) =>
      paperlessConnectionUsable(entry, actor) && deps.allowedOrigins.includes(entry.url) && await credential(c.var.tenant_id, entry).catch(() => null)
        ? { id: entry.id, name: entry.name, url: entry.url, approved_scope: entry.approved_scope,
            enabled: entry.enabled, health: entry.health }
        : null));
    return c.json({ data: available.filter((entry) => entry !== null) });
  });
  const browseError = (error: unknown) => {
    const message = error instanceof Error ? error.message : "Paperless request failed";
    if (message.includes("not authorized") || message.includes("credential unavailable")) return { status: 403 as const, message };
    if (message.includes("request failed (401)") || message.includes("request failed (403)"))
      return { status: 403 as const, message: "Paperless document access denied for the connection identity" };
    if (message.startsWith("Invalid ") || message.includes("are required")) return { status: 400 as const, message };
    if (message.includes("version is unavailable") || message.includes("request failed (404)")) return { status: 404 as const, message };
    return { status: 502 as const, message: "Paperless document service unavailable" };
  };
  app.get("/:id/documents", async (c) => {
    const actor = c.var.auth_actor;
    if (!actor || !await deps.context(c.var.tenant_id, actor)) return c.json({ error: "Workspace membership required" }, 403);
    if (!deps.documents) return c.json({ error: "Paperless browsing unavailable" }, 503);
    const options = Object.fromEntries(["page", "page_size", "text", "title_search", "query"]
      .map((key) => [key, c.req.query(key)]));
    try {
      return c.json(await deps.documents.browse(c.var.tenant_id, actor, c.req.param("id"), {
        page: options.page === undefined ? undefined : Number(options.page),
        page_size: options.page_size === undefined ? undefined : Number(options.page_size),
        text: options.text, title_search: options.title_search, query: options.query,
      }));
    } catch (error) { const failure = browseError(error); return c.json({ error: failure.message }, failure.status); }
  });
  app.get("/:id/documents/:documentId", async (c) => {
    const actor = c.var.auth_actor;
    if (!actor || !await deps.context(c.var.tenant_id, actor)) return c.json({ error: "Workspace membership required" }, 403);
    if (!deps.documents) return c.json({ error: "Paperless browsing unavailable" }, 503);
    try {
      return c.json(await deps.documents.detail(c.var.tenant_id, actor, c.req.param("id"),
        Number(c.req.param("documentId")), Number(c.req.query("version"))));
    } catch (error) { const failure = browseError(error); return c.json({ error: failure.message }, failure.status); }
  });
  app.use("/*", async (c, next) => {
    const actor = c.var.auth_actor;
    const access = await deps.context(c.var.tenant_id, actor);
    if (!actor || (access?.role !== "admin" && access?.role !== "owner")) return c.json({ error: "Workspace administrator required" }, 403);
    return next();
  });
  app.get("/", async (c) => c.json({ data: await deps.store.list(c.var.tenant_id) }));
  app.get("/:id", async (c) => {
    const entry = await deps.store.get(c.var.tenant_id, c.req.param("id"));
    return entry ? c.json(entry) : c.json({ error: "Connection not found" }, 404);
  });
  app.post("/", async (c) => {
    const input = parsePaperlessConnectionInput(await c.req.json().catch(() => null), deps.allowedOrigins);
    if (typeof input === "string") return c.json({ error: input }, 400);
    if (!await credential(c.var.tenant_id, input)) return c.json({ error: "Active static bearer credential required" }, 400);
    try { return c.json(await deps.store.create(c.var.tenant_id, input), 201); }
    catch (error) { if (/unique|duplicate/i.test(String(error))) return c.json({ error: "Connection URL already registered" }, 409); throw error; }
  });
  app.put("/:id", async (c) => {
    const old = await deps.store.get(c.var.tenant_id, c.req.param("id"));
    if (!old) return c.json({ error: "Connection not found" }, 404);
    const input = parsePaperlessConnectionInput(await c.req.json().catch(() => null), deps.allowedOrigins);
    if (typeof input === "string") return c.json({ error: input }, 400);
    if (!await credential(c.var.tenant_id, input)) return c.json({ error: "Active static bearer credential required" }, 400);
    return c.json(await deps.store.update(c.var.tenant_id, old.id, input));
  });
  app.post("/:id/disable", async (c) => {
    const old = await deps.store.get(c.var.tenant_id, c.req.param("id"));
    if (!old) return c.json({ error: "Connection not found" }, 404);
    return c.json(await deps.store.update(c.var.tenant_id, old.id, {
      name: old.name, url: old.url, approved_scope: old.approved_scope,
      vault_id: old.vault_id, credential_id: old.credential_id,
      allowed_principals: old.allowed_principals, enabled: false,
    }));
  });
  app.post("/:id/verify", async (c) => {
    const entry = await deps.store.get(c.var.tenant_id, c.req.param("id"));
    if (!entry) return c.json({ error: "Connection not found" }, 404);
    if (!entry.enabled) return c.json({ error: "Connection is disabled" }, 409);
    const token = await credential(c.var.tenant_id, entry).catch(() => null);
    const health: PaperlessHealth = { state: "failed", api_version: null, server_version: null, documents: false, tasks: false, publication: "unknown",
      checked_at: Date.now(), message: null };
    if (!token) {
      health.message = "Credential revoked or unavailable";
    } else {
      health.state = "authorized";
      const origin = new URL(entry.url).origin;
      if (!deps.allowedOrigins.includes(origin)) {
        health.state = "failed";
        health.message = "Connection origin is no longer approved";
      } else {
        try {
          const headers = { authorization: `Token ${token}`, accept: "application/json; version=10" };
          const get = (path: string) => fetcher(`${origin}${path}`, {
            method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(5000),
          });
          const documents = await get("/api/documents/?page_size=1");
          const rawVersion = documents.headers.get("x-api-version");
          const version = rawVersion && /^\d+$/.test(rawVersion) ? Number(rawVersion) : null;
          health.api_version = version;
          health.server_version = documents.headers.get("x-version")?.slice(0, 100) ?? null;
          health.documents = documents.ok;
          if (documents.status === 406 || documents.ok && version !== 10) {
            health.state = "failed";
            health.message = "Unsupported or unknown Paperless API version";
          } else if (!documents.ok) {
            health.state = "failed";
            health.message = `Document access failed (${documents.status})`;
          }
          else {
            const tasks = await get("/api/tasks/?page_size=1");
            health.tasks = tasks.ok;
            health.state = "authorized";
            if (!tasks.ok) health.message = `Task access failed (${tasks.status})`;
            else {
              // Paperless UI settings exposes effective global permissions.
              // Its response may contain profile secrets: inspect only this
              // field and never return or log the response body.
              const settings = await get("/api/ui_settings/");
              if (!settings.ok) health.message = `Publication permission unavailable (${settings.status})`;
              else {
                const body: unknown = await settings.json().catch(() => null);
                const permissions = body && typeof body === "object" && "permissions" in body
                  ? (body as { permissions: unknown }).permissions : null;
                if (!Array.isArray(permissions) || !permissions.every((item) => typeof item === "string")) {
                  health.message = "Publication permission unknown";
                } else {
                  health.publication = permissions.includes("add_document") ? "granted" : "denied";
                  health.state = health.publication === "granted" ? "reachable" : "authorized";
                  health.message = health.publication === "granted" ? null : "Document upload permission denied";
                }
              }
            }
          }
        } catch {
          health.state = "failed";
          health.message = "Paperless instance unreachable";
        }
      }
    }
    return c.json(await deps.store.setHealth(c.var.tenant_id, entry, health));
  });
  return app;
}

import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import { McpRegistryStore, type RegisteredMcpServer } from "../lib/mcp-registry-store.js";
import { PAPERLESS_MCP_HOST } from "../lib/paperless-mcp.js";

interface Vars { Variables: { tenant_id: string; auth_actor?: AuthActor } }
type Access = { role: string } | null;
type Input = Pick<RegisteredMcpServer, "name" | "url" | "type" | "description" | "systems" | "data" | "visibility">;

export function parseMcpRegistryInput(raw: unknown): Input | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "Expected an object";
  const body = raw as Record<string, unknown>;
  if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 120) return "name is required (max 120 characters)";
  if (typeof body.url !== "string" || body.url.length > 2048) return "A server URL is required";
  let url: URL;
  try { url = new URL(body.url); } catch { return "Invalid server URL"; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return "Use an HTTP(S) server URL without embedded credentials, query parameters, or a fragment";
  if (body.type !== "http" && body.type !== "sse") return "type must be http or sse";
  if (body.visibility !== undefined && body.visibility !== "workspace" && body.visibility !== "private") return "visibility must be workspace or private";
  if (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 1000)) return "description must be at most 1000 characters";
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 20 && value.every((item) => typeof item === "string" && item.trim().length > 0 && item.length <= 120);
  if (body.systems !== undefined && !strings(body.systems)) return "systems must be a list of up to 20 names";
  if (body.data !== undefined && !strings(body.data)) return "data must be a list of up to 20 names";
  return {
    name: body.name.trim(), url: url.toString(), type: body.type,
    description: (body.description as string | undefined)?.trim() ?? "",
    systems: (body.systems as string[] | undefined)?.map((item) => item.trim()) ?? [],
    data: (body.data as string[] | undefined)?.map((item) => item.trim()) ?? [],
    visibility: body.visibility === "private" ? "private" : "workspace",
  };
}

export function buildMcpRegistryRoutes(deps: {
  store: McpRegistryStore;
  context: (tenantId: string, actor?: AuthActor) => Promise<Access>;
  authDisabled?: boolean;
  managedEntries?: (tenantId: string, actor: { type: "user" | "api_key"; id: string }) => Promise<RegisteredMcpServer[]>;
}) {
  const app = new Hono<Vars>();
  const identity = async (tenantId: string, actor?: AuthActor) => {
    if (deps.authDisabled) return { actor: { type: "user" as const, id: "auth-disabled-local" }, access: { role: "owner" } };
    return { actor, access: await deps.context(tenantId, actor) };
  };
  const isAdmin = (access: Access) => access?.role === "admin" || access?.role === "owner";
  const owns = (entry: RegisteredMcpServer, actor: AuthActor | undefined) => !!actor && entry.owner_type === actor.type && entry.owner_id === actor.id;

  app.get("/", async (c) => {
    const { actor, access } = await identity(c.var.tenant_id, c.var.auth_actor);
    if (!actor || !access) return c.json({ error: "Workspace membership required" }, 403);
    const [registered, managed] = await Promise.all([
      deps.store.list(c.var.tenant_id, actor, isAdmin(access)), deps.managedEntries?.(c.var.tenant_id, actor) ?? [],
    ]);
    return c.json({ data: [...registered, ...managed] });
  });

  app.post("/", async (c) => {
    const { actor, access } = await identity(c.var.tenant_id, c.var.auth_actor);
    if (!actor || !access) return c.json({ error: "Workspace membership required" }, 403);
    let raw: unknown;
    try { raw = await c.req.json(); } catch { return c.json({ error: "Invalid JSON" }, 400); }
    const input = parseMcpRegistryInput(raw);
    if (typeof input === "string") return c.json({ error: input }, 400);
    if (new URL(input.url).hostname === PAPERLESS_MCP_HOST) return c.json({ error: "Paperless MCP entries are managed by OMA" }, 409);
    const existing = await deps.store.getByUrl(c.var.tenant_id, input.url);
    if (existing) {
      if (!owns(existing, actor) && !isAdmin(access)) return c.json({ error: "This server is already registered by another owner" }, 409);
      await deps.store.update(c.var.tenant_id, existing.id, input);
      return c.json({ ...existing, ...input });
    }
    try {
      return c.json(await deps.store.create(c.var.tenant_id, {
        ...input, owner_type: actor.type, owner_id: actor.id,
      }), 201);
    } catch (error) {
      if (/unique|duplicate/i.test(String(error))) return c.json({ error: "This server is already registered" }, 409);
      throw error;
    }
  });

  app.delete("/:id", async (c) => {
    const { actor, access } = await identity(c.var.tenant_id, c.var.auth_actor);
    const entry = await deps.store.get(c.var.tenant_id, c.req.param("id"));
    if (!entry || !actor || !access || (!owns(entry, actor) && !isAdmin(access))) return c.json({ error: "Registry entry not found" }, 404);
    await deps.store.remove(c.var.tenant_id, entry.id);
    return c.json({ ok: true });
  });
  return app;
}

import { Hono } from "hono";
import type { SqlClient } from "@open-managed-agents/sql-client";

interface Vars {
  Variables: { tenant_id: string };
}

export interface SessionMemoryStoreRoutesDeps {
  sql: SqlClient;
  memoryStoreExists(input: { tenantId: string; storeId: string }): Promise<boolean>;
}

export function buildSessionMemoryStoreRoutes(deps: SessionMemoryStoreRoutesDeps) {
  const app = new Hono<Vars>();

  app.post("/:id/memory_stores", async (c) => {
    const tenantId = c.get("tenant_id");
    const sessionId = c.req.param("id");
    if (!(await sessionExists(deps.sql, tenantId, sessionId))) {
      return c.json({ error: "Session not found" }, 404);
    }

    const body = await c.req.json<{
      store_id: string;
      access?: string;
      /** Relative to the sandbox work directory, or an absolute path inside it. */
      mount_path?: string;
      instructions?: string;
    }>();
    if (!body.store_id) return c.json({ error: "store_id is required" }, 400);
    if (body.access !== undefined && body.access !== "read_only" && body.access !== "read_write") {
      return c.json({ error: "access must be read_only or read_write" }, 400);
    }
    const mountPath = validateMountPath(body.mount_path);
    if (mountPath.error) return c.json({ error: mountPath.error }, 400);
    if (body.instructions !== undefined && body.instructions.length > 4096) {
      return c.json({ error: "instructions must be at most 4096 characters" }, 400);
    }
    if (!(await deps.memoryStoreExists({ tenantId, storeId: body.store_id }))) {
      return c.json({ error: "Memory store not found" }, 404);
    }

    const access = body.access ?? "read_write";
    await deps.sql
      .prepare(
        `INSERT INTO session_memory_stores
           (session_id, store_id, access, mount_path, instructions, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, store_id) DO UPDATE SET
           access = excluded.access,
           mount_path = excluded.mount_path,
           instructions = excluded.instructions`,
      )
      .bind(sessionId, body.store_id, access, mountPath.value, body.instructions ?? null, Date.now())
      .run();
    return c.json({
      session_id: sessionId,
      store_id: body.store_id,
      access,
      ...(mountPath.value ? { mount_path: mountPath.value } : {}),
      ...(body.instructions !== undefined ? { instructions: body.instructions } : {}),
    }, 201);
  });

  app.get("/:id/memory_stores", async (c) => {
    const tenantId = c.get("tenant_id");
    const sessionId = c.req.param("id");
    if (!(await sessionExists(deps.sql, tenantId, sessionId))) {
      return c.json({ error: "Session not found" }, 404);
    }

    const result = await deps.sql
      .prepare(
        `SELECT sms.store_id, sms.access, sms.mount_path, sms.instructions, sms.created_at
           FROM session_memory_stores sms
           JOIN memory_stores ms ON ms.id = sms.store_id
          WHERE sms.session_id = ? AND ms.tenant_id = ?`,
      )
      .bind(sessionId, tenantId)
      .all<{
        store_id: string;
        access: string;
        mount_path: string | null;
        instructions: string | null;
        created_at: number;
      }>();
    return c.json({ data: result.results ?? [] });
  });

  return app;
}

function validateMountPath(input: string | undefined): { value: string | null; error?: string } {
  if (input === undefined || input === "") return { value: null };
  if (input.includes("\\") || input.includes("\0")) {
    return { value: null, error: "mount_path must be a POSIX path" };
  }
  const parts = input.split("/");
  if (parts.some((part) => part === "." || part === "..")) {
    return { value: null, error: "mount_path must not contain . or .. path segments" };
  }
  if (input.length > 512) return { value: null, error: "mount_path must be at most 512 characters" };
  return { value: input };
}

async function sessionExists(sql: SqlClient, tenantId: string, sessionId: string) {
  const session = await sql
    .prepare(`SELECT id FROM sessions WHERE tenant_id = ? AND id = ?`)
    .bind(tenantId, sessionId)
    .first<{ id: string }>();
  return session !== null;
}

import type { KvStore } from "@open-managed-agents/kv-store";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { TenantOwnershipAdmin, TransferableResourceType } from "@open-managed-agents/http-routes";
import type { ResourceAccessStore, ResourceType } from "./resource-access-store.js";

export function createNodeResourceOwnershipAdmin(sql: SqlClient, kv: KvStore, store?: ResourceAccessStore): TenantOwnershipAdmin {
  let ready: Promise<void> | undefined;
  const ensure = () => ready ??= sql.exec(`CREATE TABLE IF NOT EXISTS resource_ownership_audit (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT NOT NULL, actor_user_id TEXT NOT NULL, previous_owner_type TEXT, previous_owner_id TEXT, new_owner_user_id TEXT NOT NULL, created_at BIGINT NOT NULL)`);
  return { async transfer(input) {
    if (store && await store.getMode(input.tenantId) === "enforce") {
      // Individual memories inherit their store's custody.
      if (input.resourceType === "memory") return "forbidden";
      const actor = await sql.prepare("SELECT role FROM membership WHERE tenant_id = ? AND user_id = ?")
        .bind(input.tenantId, input.actorUserId).first<{ role: string }>();
      const target = await sql.prepare("SELECT user_id FROM membership WHERE tenant_id = ? AND user_id = ?")
        .bind(input.tenantId, input.targetUserId).first();
      if (!actor || !["admin", "owner"].includes(actor.role) || !target) return "forbidden";
      if (!await resourceExists(sql, kv, input.tenantId, input.resourceType, input.resourceId)) return "not_found";
      const before = await store.get(input.tenantId, input.resourceType, input.resourceId);
      const after = { tenant_id: input.tenantId, resource_type: input.resourceType, resource_id: input.resourceId,
        owner_type: "user" as const, owner_id: input.targetUserId,
        visibility: input.resourceType === "session" ? "private" as const : before?.visibility ?? "private",
        migration_state: "resolved" as const };
      await store.put(after);
      await store.audit({ tenant_id: input.tenantId, actor_type: "user", actor_id: input.actorUserId,
        operation: "access.resource", details: { resource_type: input.resourceType, resource_id: input.resourceId, before, after } });
      return "transferred";
    }
    await ensure();
    const previous = input.resourceType === "skill" ? await transferSkill(kv, input)
      : await transferSql(sql, { ...input, resourceType: input.resourceType });
    if (!previous) return "not_found";
    // Backfill is deliberately insert-only. Keep an already-inventoried row in
    // sync during compatibility mode, or enforcement would resurrect its old owner.
    if (store && input.resourceType !== "memory") {
      const projected = await store.get(input.tenantId, input.resourceType, input.resourceId);
      if (projected) await store.put({ ...projected, owner_type: "user", owner_id: input.targetUserId,
        migration_state: "resolved", ...(input.resourceType === "session" ? { visibility: "private" as const } : {}) });
    }
    await sql.prepare(`INSERT INTO resource_ownership_audit VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(`audit_${crypto.randomUUID()}`, input.tenantId, input.resourceType, input.resourceId, input.actorUserId, previous.type, previous.id, input.targetUserId, Date.now()).run();
    return "transferred";
  }, async listAudit(tenantId) { await ensure(); return (await sql.prepare(`SELECT id, resource_type, resource_id, actor_user_id, previous_owner_id, new_owner_user_id, created_at FROM resource_ownership_audit WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`).bind(tenantId).all()).results as Array<{ id: string; resource_type: string; resource_id: string; actor_user_id: string; previous_owner_id: string | null; new_owner_user_id: string; created_at: number }>; }, async countOwned(tenantId, userId) {
    if (store && await store.getMode(tenantId) === "enforce") {
      const records = (await store.report(tenantId)).records.filter(row => row.owner_type === "user" && row.owner_id === userId);
      const existing = await Promise.all(records.map(row => resourceExists(sql, kv, tenantId, row.resource_type, row.resource_id)));
      return existing.filter(Boolean).length;
    }
    const tables = ["agents", "sessions", "memory_stores", "files"];
    let count = 0; for (const table of tables) { const row = await sql.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE tenant_id = ? AND created_by_type = 'user' AND created_by_id = ?`).bind(tenantId, userId).first<{ count: number }>(); count += Number(row?.count ?? 0); }
    const memory = await sql.prepare(`SELECT COUNT(*) AS count FROM memories m JOIN memory_stores s ON s.id=m.store_id WHERE s.tenant_id=? AND m.created_by_type='user' AND m.created_by_id=?`).bind(tenantId, userId).first<{ count: number }>(); return count + Number(memory?.count ?? 0);
  }};
}

async function resourceExists(sql: SqlClient, kv: KvStore, tenantId: string, type: ResourceType, id: string): Promise<boolean> {
  if (type === "skill") return await kv.get(`t:${tenantId}:skill:${id}`) !== null;
  if (type === "agent_package") return await kv.get(`t:${tenantId}:agent-package:${id}`) !== null;
  const tables = { agent: "agents", session: "sessions", memory_store: "memory_stores", file: "files", artifact: "saved_artifacts", vault: "vaults" };
  return !!await sql.prepare(`SELECT id FROM ${tables[type]} WHERE tenant_id = ? AND id = ?`).bind(tenantId, id).first();
}

async function transferSql(sql: SqlClient, input: { tenantId: string; resourceType: Exclude<TransferableResourceType, "skill">; resourceId: string; targetUserId: string }) {
  const table = input.resourceType === "agent" ? "agents" : input.resourceType === "session" ? "sessions" : input.resourceType === "memory_store" ? "memory_stores" : input.resourceType === "file" ? "files" : "memories";
  const where = input.resourceType === "memory" ? `id = ? AND store_id IN (SELECT id FROM memory_stores WHERE tenant_id = ?)` : `id = ? AND tenant_id = ?`;
  const row = await sql.prepare(`SELECT created_by_type, created_by_id FROM ${table} WHERE ${where}`).bind(input.resourceId, input.tenantId).first<{ created_by_type: string | null; created_by_id: string | null }>();
  if (!row) return null;
  await sql.prepare(`UPDATE ${table} SET created_by_type = 'user', created_by_id = ? WHERE ${where}`).bind(input.targetUserId, input.resourceId, input.tenantId).run();
  return { type: row.created_by_type ?? "system", id: row.created_by_id ?? "legacy" };
}

async function transferSkill(kv: KvStore, input: { tenantId: string; resourceId: string; targetUserId: string }) {
  const key = `t:${input.tenantId}:skill:${input.resourceId}`;
  const raw = await kv.get(key); if (!raw) return null;
  const skill = JSON.parse(raw) as Record<string, unknown>;
  const previous = { type: typeof skill.created_by_type === "string" ? skill.created_by_type : "system", id: typeof skill.created_by_id === "string" ? skill.created_by_id : "legacy" };
  skill.created_by_type = "user"; skill.created_by_id = input.targetUserId;
  await kv.put(key, JSON.stringify(skill)); return previous;
}

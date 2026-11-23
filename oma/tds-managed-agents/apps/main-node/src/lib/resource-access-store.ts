import { randomUUID } from "node:crypto";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { KvStore } from "@open-managed-agents/kv-store";

export type AccessMode = "legacy" | "shadow" | "enforce";
export type ResourceType = "agent" | "agent_package" | "session" | "file" | "artifact" | "memory_store" | "skill" | "vault";
export type OwnerType = "user" | "api_key" | "system";
export type ResourceVisibility = "private" | "workspace";
export type MigrationState = "resolved" | "needs_review";
export type ApiKeyRole = "member" | "operator" | "admin";

export interface ResourceAccessRecord {
  tenant_id: string;
  resource_type: ResourceType;
  resource_id: string;
  owner_type: OwnerType | null;
  owner_id: string | null;
  visibility: ResourceVisibility;
  migration_state: MigrationState;
}

export interface AccessAuditRecord {
  id: string;
  tenant_id: string;
  actor_type: string;
  actor_id: string | null;
  operation: string;
  details_json: string;
  created_at: number;
}

export type AccessAuditInput = Pick<AccessAuditRecord, "tenant_id" | "actor_type" | "actor_id" | "operation"> & {
  id?: string;
  created_at?: number;
  details?: unknown;
  details_json?: string;
};

export interface ResourceAccessReport {
  tenant_id: string;
  resources: ResourceAccessRecord[];
  unresolved: number;
  records: ResourceAccessRecord[];
  counts: {
    total: number;
    resolved: number;
    needs_review: number;
    by_type: Record<ResourceType, number>;
  };
}

export interface ResourceAccessMigrationReport extends ResourceAccessReport {
  scanned: number;
  inserted: number;
  existing: number;
  /** KV omitted or corrupt metadata must remain visible to operators. */
  warnings: string[];
}

export interface LegacyDefaultMigrationResult {
  policy: "legacy_compatible";
  dry_run: boolean;
  candidates: number;
  resolved: number;
  remaining: number;
  report: ResourceAccessReport;
}

const columns = "tenant_id, resource_type, resource_id, owner_type, owner_id, visibility, migration_state";
const sourceTables = [
  ["agents", "agent"], ["sessions", "session"],
  ["files", "file"], ["memory_stores", "memory_store"],
  ["vaults", "vault"],
] as const;

/** One creator interpretation for both lazy discovery and explicit backfill. */
export function ownershipFromCreator(source: Record<string, unknown>): Pick<ResourceAccessRecord, "owner_type" | "owner_id" | "migration_state"> {
  const nested = source.created_by && typeof source.created_by === "object" && !Array.isArray(source.created_by)
    ? source.created_by as Record<string, unknown> : {};
  const flat = source.created_by_type != null || source.created_by_id != null;
  const owner = flat ? source.created_by_type : nested.type;
  const id = flat ? source.created_by_id : nested.id;
  const owner_type = owner === "user" || owner === "api_key" || owner === "system" ? owner : null;
  const owner_id = typeof id === "string" && id.trim() ? id : null;
  return { owner_type, owner_id, migration_state: (owner_type === "user" || owner_type === "api_key") && owner_id ? "resolved" : "needs_review" };
}

/** Node-only persistence. Call ensureSchema after the Node base schema is ready.
 * Ownership records are not grants: callers must still validate active principals
 * and tenant membership. In particular, migration never populates api_key_roles.
 */
export class ResourceAccessStore {
  constructor(private readonly sql: SqlClient, private readonly kv?: KvStore) {}

  async ensureSchema(): Promise<void> {
    await this.sql.exec(`
      CREATE TABLE IF NOT EXISTS workspace_access_policy (
        tenant_id TEXT PRIMARY KEY NOT NULL,
        mode TEXT NOT NULL DEFAULT 'legacy' CHECK (mode IN ('legacy', 'shadow', 'enforce')),
        updated_at BIGINT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS resource_access (
        tenant_id TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        owner_type TEXT CHECK (owner_type IN ('user', 'api_key', 'system')),
        owner_id TEXT,
        visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'workspace')),
        migration_state TEXT NOT NULL DEFAULT 'needs_review' CHECK (migration_state IN ('resolved', 'needs_review')),
        PRIMARY KEY (tenant_id, resource_type, resource_id)
      );
      CREATE TABLE IF NOT EXISTS api_key_roles (
        tenant_id TEXT NOT NULL,
        key_id TEXT NOT NULL,
        role TEXT CHECK (role IN ('member', 'operator', 'admin')),
        PRIMARY KEY (tenant_id, key_id)
      );
      CREATE TABLE IF NOT EXISTS access_audit (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        actor_type TEXT NOT NULL,
        actor_id TEXT,
        operation TEXT NOT NULL,
        details_json TEXT NOT NULL,
        created_at BIGINT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_access_audit_tenant_created ON access_audit (tenant_id, created_at);
      CREATE TABLE IF NOT EXISTS resource_access_migrations (
        version TEXT PRIMARY KEY NOT NULL,
        run_id TEXT NOT NULL,
        applied_at BIGINT NOT NULL
      );
    `);
    const runId = randomUUID();
    const now = Date.now();
    // Claim and seed in one transaction. The unique run ID makes concurrent
    // boot attempts no-ops after the winner commits, including on PostgreSQL.
    // If seeding fails, the claim rolls back too, allowing a complete retry.
    await this.sql.batch([
      this.sql.prepare(`INSERT INTO resource_access_migrations (version, run_id, applied_at)
        VALUES ('legacy-workspaces-v1', ?, ?) ON CONFLICT (version) DO NOTHING`).bind(runId, now),
      this.sql.prepare(`INSERT INTO workspace_access_policy (tenant_id, mode, updated_at)
        SELECT id, 'legacy', ? FROM tenant
        WHERE EXISTS (SELECT 1 FROM resource_access_migrations
          WHERE version = 'legacy-workspaces-v1' AND run_id = ?)
        ON CONFLICT (tenant_id) DO NOTHING`).bind(now, runId),
    ]);
  }

  async getMode(tenantId: string): Promise<AccessMode> {
    const row = await this.sql.prepare("SELECT mode FROM workspace_access_policy WHERE tenant_id = ?")
      .bind(tenantId).first<{ mode: AccessMode }>();
    return row?.mode ?? "enforce";
  }

  async setMode(tenantId: string, mode: AccessMode): Promise<void> {
    await this.sql.prepare(`INSERT INTO workspace_access_policy (tenant_id, mode, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (tenant_id) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at`)
      .bind(tenantId, mode, Date.now()).run();
  }

  async get(tenantId: string, type: ResourceType, id: string): Promise<ResourceAccessRecord | null> {
    return this.sql.prepare(`SELECT ${columns} FROM resource_access
      WHERE tenant_id = ? AND resource_type = ? AND resource_id = ?`)
      .bind(tenantId, type, id).first<ResourceAccessRecord>();
  }

  /** Explicit administrative replacement; registration/backfill must use register. */
  async put(record: ResourceAccessRecord): Promise<void> {
    await this.insert(record, `DO UPDATE SET owner_type = excluded.owner_type, owner_id = excluded.owner_id,
      visibility = excluded.visibility, migration_state = excluded.migration_state`);
  }

  /** Returns true only when this call inserted a new row, including under races. */
  async register(record: ResourceAccessRecord): Promise<boolean> {
    return this.insert(record, "DO NOTHING");
  }

  /** Call only after successful resource deletion, before its ID can be reused. */
  async remove(tenantId: string, type: ResourceType, id: string): Promise<void> {
    await this.sql.prepare(`DELETE FROM resource_access
      WHERE tenant_id = ? AND resource_type = ? AND resource_id = ?`)
      .bind(tenantId, type, id).run();
  }

  private async insert(record: ResourceAccessRecord, conflict: string): Promise<boolean> {
    const result = await this.sql.prepare(`INSERT INTO resource_access (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (tenant_id, resource_type, resource_id) ${conflict}`)
      .bind(record.tenant_id, record.resource_type, record.resource_id, record.owner_type,
        record.owner_id, record.visibility, record.migration_state).run();
    return result.meta.changes > 0;
  }

  async getKeyRole(tenantId: string, keyId: string): Promise<ApiKeyRole | null> {
    const row = await this.sql.prepare("SELECT role FROM api_key_roles WHERE tenant_id = ? AND key_id = ?")
      .bind(tenantId, keyId).first<{ role: ApiKeyRole | null }>();
    return row?.role ?? null;
  }

  async setKeyRole(tenantId: string, keyId: string, role: ApiKeyRole | null): Promise<void> {
    await this.sql.prepare(`INSERT INTO api_key_roles (tenant_id, key_id, role) VALUES (?, ?, ?)
      ON CONFLICT (tenant_id, key_id) DO UPDATE SET role = excluded.role`)
      .bind(tenantId, keyId, role).run();
  }

  async audit(input: AccessAuditInput): Promise<AccessAuditRecord> {
    const record: AccessAuditRecord = {
      id: input.id ?? randomUUID(), tenant_id: input.tenant_id,
      actor_type: input.actor_type, actor_id: input.actor_id, operation: input.operation,
      details_json: input.details_json ?? JSON.stringify(input.details ?? null),
      created_at: input.created_at ?? Date.now(),
    };
    JSON.parse(record.details_json); // Refuse invalid audit JSON before writing.
    await this.sql.prepare(`INSERT INTO access_audit
      (id, tenant_id, actor_type, actor_id, operation, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(record.id, record.tenant_id, record.actor_type, record.actor_id,
        record.operation, record.details_json, record.created_at).run();
    return record;
  }

  async report(tenantId: string): Promise<ResourceAccessReport> {
    const { results = [] } = await this.sql.prepare(`SELECT ${columns} FROM resource_access
      WHERE tenant_id = ? ORDER BY resource_type, resource_id`).bind(tenantId).all<ResourceAccessRecord>();
    const counts: ResourceAccessReport["counts"] = {
      total: results.length, resolved: 0, needs_review: 0,
      by_type: { agent: 0, agent_package: 0, session: 0, file: 0, artifact: 0, memory_store: 0, skill: 0, vault: 0 },
    };
    for (const record of results) {
      counts[record.migration_state]++;
      counts.by_type[record.resource_type]++;
    }
    return { tenant_id: tenantId, resources: results, unresolved: counts.needs_review, records: results, counts };
  }

  /** Resumable, insert-only backfill. No ownership is inferred from config,
   * metadata, parent sessions, names, email addresses, or the current operator.
   * Retains archived resources and inactive/deleted creator IDs without creating
   * memberships or roles. A failed run may be rerun safely.
   */
  async backfill(tenantId: string): Promise<ResourceAccessMigrationReport> {
    await this.ensureSchema();
    let scanned = 0;
    let inserted = 0;
    const warnings: string[] = [];
    const register = async (type: ResourceType, id: string, source: Record<string, unknown>) => {
      scanned++;
      if (await this.register({
        tenant_id: tenantId, resource_type: type, resource_id: id,
        visibility: "private", ...ownershipFromCreator(source),
      })) inserted++;
    };
    for (const [table, type] of sourceTables) {
      // SELECT * tolerates older Node schemas without creator columns. The
      // fixed allowlist is the only source of interpolated table names.
      const { results = [] } = await this.sql.prepare(`SELECT * FROM ${table} WHERE tenant_id = ?`)
        .bind(tenantId).all<Record<string, unknown> & { id: string }>();
      for (const row of results) await register(type, row.id, row);
    }
    if (this.kv) {
      const prefix = `t:${tenantId}:skill:`;
      let cursor: string | undefined;
      const cursors = new Set<string>();
      do {
        const page = await this.kv.list({ prefix, cursor });
        for (const key of page.keys) {
          if (!key.name.startsWith(prefix) || !key.name.slice(prefix.length)) continue;
          const raw = await this.kv.get(key.name);
          if (raw === null) continue; // Deleted between list and get.
          let source: Record<string, unknown> = {};
          try {
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid metadata");
            source = parsed as Record<string, unknown>;
          } catch {
            warnings.push(`Invalid skill metadata: ${key.name}`);
          }
          // Identity comes from the tenant-scoped key, never the JSON payload.
          await register("skill", key.name.slice(prefix.length), source);
        }
        if (page.list_complete) break;
        if (!page.cursor || cursors.has(page.cursor)) throw new Error("Skill listing did not advance its cursor");
        cursor = page.cursor;
        cursors.add(cursor);
      } while (true);
    } else {
      warnings.push("KV not supplied; skills were not scanned");
    }
    return { ...await this.report(tenantId), scanned, inserted, existing: scanned - inserted, warnings };
  }

  async migrate(tenantId: string): Promise<ResourceAccessMigrationReport> {
    return this.backfill(tenantId);
  }

  /**
   * Resolve only records whose ownership is genuinely absent or carries the
   * inventory sentinel. Never overwrite a recorded user/API-key owner: those
   * rows still need an explicit administrative decision.
   *
   * The compatibility default gives non-session resources workspace scope so
   * existing shared resources keep working. Sessions remain private because
   * session history must never become workspace-visible as a migration side
   * effect; workspace-managed legacy sessions are therefore admin/owner-only
   * after enforcement unless an owner can be recovered from source metadata.
   */
  async resolveLegacyDefaults(tenantId: string, dryRun = false): Promise<LegacyDefaultMigrationResult> {
    await this.ensureSchema();
    const candidateWhere = `tenant_id = ? AND migration_state = 'needs_review'
      AND (owner_type IS NULL OR (owner_type = 'system' AND (owner_id IS NULL OR owner_id = 'legacy')))`;
    const candidate = await this.sql.prepare(`SELECT COUNT(*) AS count FROM resource_access WHERE ${candidateWhere}`)
      .bind(tenantId).first<{ count: number | string }>();
    const candidates = Number(candidate?.count ?? 0);
    let resolved = 0;
    if (!dryRun && candidates > 0) {
      const result = await this.sql.prepare(`UPDATE resource_access
        SET owner_type = 'system', owner_id = ?,
            visibility = CASE WHEN resource_type = 'session' THEN 'private' ELSE 'workspace' END,
            migration_state = 'resolved'
        WHERE ${candidateWhere}`)
        .bind(tenantId, tenantId).run();
      resolved = result.meta.changes;
    }
    const report = await this.report(tenantId);
    return { policy: "legacy_compatible", dry_run: dryRun, candidates, resolved, remaining: report.unresolved, report };
  }
}

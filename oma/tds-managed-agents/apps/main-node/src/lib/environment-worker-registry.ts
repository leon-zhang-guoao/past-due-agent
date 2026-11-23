import type { SqlClient } from "@open-managed-agents/sql-client";
import { isEnvironmentWorkDataType as isKnownWorkType, type EnvironmentWorkDataType } from "@open-managed-agents/execution-plane";

export interface EnvironmentWorkerHeartbeat {
  tenant_id: string;
  environment_id: string;
  worker_id: string;
  first_seen_at: string;
  last_seen_at: string;
  last_poll_at: string | null;
  last_work_id: string | null;
  work_types: EnvironmentWorkDataType[];
  status: "online" | "stale";
  age_ms: number;
  stale_after_ms: number;
  server_now_at: string;
  source_address: string | null;
  user_agent: string | null;
  capability_fingerprint: string | null;
  capabilities: Record<string, unknown> | null;
  dns_declaration: import("@open-managed-agents/execution-plane").SandboxDnsIdentity | null;
}

const DEFAULT_TOMBSTONE_TTL_MS = 60 * 60_000;

export async function ensureEnvironmentWorkerRegistrySchema(
  sql: SqlClient,
): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS environment_worker_heartbeats (
      tenant_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      first_seen_at BIGINT NOT NULL,
      last_seen_at BIGINT NOT NULL,
      last_poll_at BIGINT,
      last_work_id TEXT,
      work_types_json TEXT NOT NULL,
      source_address TEXT,
      user_agent TEXT,
      capability_fingerprint TEXT,
      capability_json TEXT,
      PRIMARY KEY (tenant_id, environment_id, worker_id)
    );
    CREATE INDEX IF NOT EXISTS idx_environment_worker_heartbeats_environment
      ON environment_worker_heartbeats (tenant_id, environment_id, last_seen_at);
    CREATE TABLE IF NOT EXISTS environment_worker_tombstones (
      tenant_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      removed_at BIGINT NOT NULL,
      expires_at BIGINT NOT NULL,
      PRIMARY KEY (tenant_id, environment_id, worker_id)
    );
    CREATE INDEX IF NOT EXISTS idx_environment_worker_tombstones_expires
      ON environment_worker_tombstones (expires_at);
    CREATE TABLE IF NOT EXISTS environment_runtime_bindings (
      tenant_id TEXT NOT NULL, environment_id TEXT NOT NULL,
      provider TEXT NOT NULL, capability_fingerprint TEXT NOT NULL,
      capabilities_json TEXT NOT NULL, bound_at BIGINT NOT NULL,
      PRIMARY KEY (tenant_id, environment_id)
    );
  `);
  await ensureOptionalColumn(sql, "source_address");
  await ensureOptionalColumn(sql, "user_agent");
  await ensureOptionalColumn(sql, "capability_fingerprint");
  await ensureOptionalColumn(sql, "capability_json");
  await ensureOptionalColumn(sql, "dns_declaration_json");
}

export class SqlEnvironmentWorkerRegistry {
  constructor(private readonly sql: SqlClient) {}

  async touch(input: {
    tenantId: string;
    environmentId: string;
    workerId: string;
    workTypes?: readonly EnvironmentWorkDataType[];
    polled?: boolean;
    workId?: string | null;
    sourceAddress?: string | null;
    userAgent?: string | null;
    capabilityFingerprint?: string | null;
    capabilityJson?: string | null;
    dnsDeclarationJson?: string | null;
  }): Promise<boolean> {
    const now = Date.now();
    await this.pruneTombstones(now);
    if (
      await this.isBlocked({
        tenantId: input.tenantId,
        environmentId: input.environmentId,
        workerId: input.workerId,
        now,
      })
    ) {
      return false;
    }
    const workTypesJson = JSON.stringify(input.workTypes ?? []);
    await this.sql
      .prepare(
        `INSERT INTO environment_worker_heartbeats
          (tenant_id, environment_id, worker_id, first_seen_at, last_seen_at,
           last_poll_at, last_work_id, work_types_json, source_address, user_agent,
           capability_fingerprint, capability_json, dns_declaration_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, environment_id, worker_id) DO UPDATE SET
           last_seen_at = excluded.last_seen_at,
           last_poll_at = COALESCE(excluded.last_poll_at, environment_worker_heartbeats.last_poll_at),
           last_work_id = COALESCE(excluded.last_work_id, environment_worker_heartbeats.last_work_id),
           work_types_json = CASE WHEN excluded.last_poll_at IS NOT NULL
             THEN excluded.work_types_json ELSE environment_worker_heartbeats.work_types_json END,
           source_address = COALESCE(excluded.source_address, environment_worker_heartbeats.source_address),
           user_agent = COALESCE(excluded.user_agent, environment_worker_heartbeats.user_agent),
           capability_fingerprint = COALESCE(excluded.capability_fingerprint, environment_worker_heartbeats.capability_fingerprint),
           capability_json = COALESCE(excluded.capability_json, environment_worker_heartbeats.capability_json),
           dns_declaration_json = CASE WHEN excluded.last_poll_at IS NOT NULL
             THEN excluded.dns_declaration_json ELSE environment_worker_heartbeats.dns_declaration_json END`,
      )
      .bind(
        input.tenantId,
        input.environmentId,
        input.workerId,
        now,
        now,
        input.polled ? now : null,
        input.workId ?? null,
        workTypesJson,
        input.sourceAddress ?? null,
        input.userAgent ?? null,
        input.capabilityFingerprint ?? null,
        input.capabilityJson ?? null,
        input.dnsDeclarationJson ?? null,
      )
      .run();
    return true;
  }

  async bindRuntime(input: { tenantId: string; environmentId: string; provider: string; fingerprint: string; capabilities: Record<string, unknown> }): Promise<{ ok: boolean; provider: string; reason?: string }> {
    const now = Date.now();
    const existing = await this.getRuntimeBinding(input);
    if (existing) {
      if (existing.provider !== input.provider) {
        return { ok: false, provider: existing.provider, reason: "provider_mismatch" };
      }
      if (existing.capability_fingerprint === input.fingerprint) {
        return { ok: true, provider: existing.provider };
      }
      // Capability reports evolve over time. Accept a strictly additive
      // schema upgrade (for example workspace/skills/output declarations)
      // while preserving the binding's provider and every pre-existing value.
      // This avoids stranding an environment after a worker upgrade, without
      // allowing image, policy, or other established runtime facts to drift.
      if (isCompatibleCapabilityAddition(existing.capabilities, input.capabilities)) {
        await this.sql.prepare(
          `UPDATE environment_runtime_bindings
              SET capability_fingerprint = ?, capabilities_json = ?, bound_at = ?
            WHERE tenant_id = ? AND environment_id = ?
              AND provider = ? AND capability_fingerprint = ?`,
        ).bind(
          input.fingerprint,
          JSON.stringify(input.capabilities),
          now,
          input.tenantId,
          input.environmentId,
          existing.provider,
          existing.capability_fingerprint,
        ).run();
        const upgraded = await this.getRuntimeBinding(input);
        return {
          ok: upgraded?.provider === input.provider && upgraded.capability_fingerprint === input.fingerprint,
          provider: upgraded?.provider ?? existing.provider,
          reason: upgraded?.capability_fingerprint === input.fingerprint ? undefined : "concurrent_binding_update",
        };
      }
      // Keep earlier workers eligible for their existing work during a rolling
      // upgrade. Bundle admission checks each live collector's own report.
      const { session_outputs_bundle: bundleCapability, ...previousCapabilities } = existing.capabilities;
      if (bundleCapability === "1" && !Object.hasOwn(input.capabilities, "session_outputs_bundle") &&
          isCompatibleCapabilityAddition(previousCapabilities, input.capabilities) &&
          Object.keys(previousCapabilities).length === Object.keys(input.capabilities).length) {
        return { ok: true, provider: existing.provider };
      }
      return { ok: false, provider: existing.provider, reason: "capability_fingerprint_mismatch" };
    }
    await this.sql.prepare(`INSERT INTO environment_runtime_bindings (tenant_id, environment_id, provider, capability_fingerprint, capabilities_json, bound_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, environment_id) DO NOTHING`)
      .bind(input.tenantId, input.environmentId, input.provider, input.fingerprint, JSON.stringify(input.capabilities), now).run();
    const bound = await this.getRuntimeBinding(input);
    return {
      ok: !!bound && bound.provider === input.provider && bound.capability_fingerprint === input.fingerprint,
      provider: bound?.provider ?? input.provider,
      reason: bound && bound.provider === input.provider ? "concurrent_binding_update" : "provider_mismatch",
    };
  }

  async getRuntimeBinding(input: { tenantId: string; environmentId: string }): Promise<{ provider: string; capability_fingerprint: string; capabilities: Record<string, unknown> } | null> {
    const row = await this.sql.prepare(`SELECT provider, capability_fingerprint, capabilities_json FROM environment_runtime_bindings WHERE tenant_id = ? AND environment_id = ?`)
      .bind(input.tenantId, input.environmentId).first<{ provider: string; capability_fingerprint: string; capabilities_json: string }>();
    if (!row) return null;
    return { provider: row.provider, capability_fingerprint: row.capability_fingerprint, capabilities: parseCapabilities(row.capabilities_json) ?? {} };
  }

  /** Deliberately accept a new worker capability on its next poll. */
  async resetRuntimeBinding(input: { tenantId: string; environmentId: string }): Promise<boolean> {
    const result = await this.sql.prepare(
      "DELETE FROM environment_runtime_bindings WHERE tenant_id = ? AND environment_id = ?",
    ).bind(input.tenantId, input.environmentId).run();
    return Number(result.meta?.changes ?? 0) > 0;
  }

  async list(input: {
    tenantId: string;
    environmentId: string;
    staleAfterMs?: number;
  }): Promise<EnvironmentWorkerHeartbeat[]> {
    const staleAfterMs = input.staleAfterMs ?? 2 * 60_000;
    const now = Date.now();
    const rows = await this.sql
      .prepare(
        `SELECT tenant_id, environment_id, worker_id, first_seen_at,
                last_seen_at, last_poll_at, last_work_id, work_types_json,
                source_address, user_agent, capability_fingerprint,
                capability_json, dns_declaration_json
           FROM environment_worker_heartbeats
          WHERE tenant_id = ? AND environment_id = ?
          ORDER BY last_seen_at DESC, worker_id ASC`,
      )
      .bind(input.tenantId, input.environmentId)
      .all<{
        tenant_id: string;
        environment_id: string;
        worker_id: string;
        first_seen_at: number;
        last_seen_at: number;
        last_poll_at: number | null;
        last_work_id: string | null;
        work_types_json: string;
        source_address: string | null;
        user_agent: string | null;
        capability_fingerprint: string | null;
        capability_json: string | null;
        dns_declaration_json: string | null;
      }>();
    return (rows.results ?? []).map((row) => {
      const lastSeen = Number(row.last_seen_at);
      const ageMs = Math.max(0, now - lastSeen);
      return {
        tenant_id: row.tenant_id,
        environment_id: row.environment_id,
        worker_id: row.worker_id,
        first_seen_at: new Date(Number(row.first_seen_at)).toISOString(),
        last_seen_at: new Date(lastSeen).toISOString(),
        last_poll_at: row.last_poll_at === null
          ? null
          : new Date(Number(row.last_poll_at)).toISOString(),
        last_work_id: row.last_work_id,
        work_types: parseWorkTypes(row.work_types_json),
        status: ageMs <= staleAfterMs ? "online" : "stale",
        age_ms: ageMs,
        stale_after_ms: staleAfterMs,
        server_now_at: new Date(now).toISOString(),
        source_address: row.source_address,
        user_agent: row.user_agent,
        capability_fingerprint: row.capability_fingerprint,
        capabilities: parseCapabilities(row.capability_json),
        dns_declaration: parseCapabilities(row.dns_declaration_json) as EnvironmentWorkerHeartbeat["dns_declaration"],
      };
    });
  }

  async delete(input: {
    tenantId: string;
    environmentId: string;
    workerId: string;
    tombstoneTtlMs?: number;
  }): Promise<boolean> {
    const now = Date.now();
    await this.pruneTombstones(now);
    const ttl = Math.max(1_000, input.tombstoneTtlMs ?? DEFAULT_TOMBSTONE_TTL_MS);
    await this.sql
      .prepare(
        `INSERT INTO environment_worker_tombstones
          (tenant_id, environment_id, worker_id, removed_at, expires_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, environment_id, worker_id) DO UPDATE SET
           removed_at = excluded.removed_at,
           expires_at = excluded.expires_at`,
      )
      .bind(
        input.tenantId,
        input.environmentId,
        input.workerId,
        now,
        now + ttl,
      )
      .run();
    const result = await this.sql
      .prepare(
        `DELETE FROM environment_worker_heartbeats
          WHERE tenant_id = ? AND environment_id = ? AND worker_id = ?`,
      )
      .bind(input.tenantId, input.environmentId, input.workerId)
      .run();
    return Number(result.meta?.changes ?? 0) > 0;
  }

  async isBlocked(input: {
    tenantId: string;
    environmentId: string;
    workerId: string;
    now?: number;
  }): Promise<boolean> {
    const now = input.now ?? Date.now();
    const row = await this.sql
      .prepare(
        `SELECT 1 AS one FROM environment_worker_tombstones
          WHERE tenant_id = ? AND environment_id = ? AND worker_id = ?
            AND expires_at > ?
          LIMIT 1`,
      )
      .bind(input.tenantId, input.environmentId, input.workerId, now)
      .first<{ one: number }>();
    return !!row;
  }

  private async pruneTombstones(now: number): Promise<void> {
    await this.sql
      .prepare(`DELETE FROM environment_worker_tombstones WHERE expires_at <= ?`)
      .bind(now)
      .run();
  }
}

const ADDITIVE_CAPABILITY_KEYS = new Set([
  "sandbox_work_dir",
  "sandbox_skills_dir",
  "session_outputs_mode",
  "session_outputs_path",
  "session_outputs_workspace",
  "session_outputs_bundle",
  "image_capabilities",
  "sandbox_dns_contract",
]);

/** True only when all established runtime facts are unchanged and the worker
 * adds known descriptive filesystem capabilities. */
export function isCompatibleCapabilityAddition(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): boolean {
  for (const [key, value] of Object.entries(existing)) {
    if (!Object.hasOwn(incoming, key) || JSON.stringify(incoming[key]) !== JSON.stringify(value)) {
      return false;
    }
  }
  return Object.keys(incoming).every(
    (key) => Object.hasOwn(existing, key) || ADDITIVE_CAPABILITY_KEYS.has(key),
  );
}

async function ensureOptionalColumn(
  sql: SqlClient,
  name:
    | "source_address"
    | "user_agent"
    | "capability_fingerprint"
    | "capability_json"
    | "dns_declaration_json",
): Promise<void> {
  try {
    await sql.exec(
      `ALTER TABLE environment_worker_heartbeats ADD COLUMN ${name} TEXT`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    if (
      message.includes("duplicate column") ||
      message.includes("already exists")
    ) {
      return;
    }
    throw error;
  }
}

function parseCapabilities(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function parseWorkTypes(raw: string): EnvironmentWorkDataType[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEnvironmentWorkDataType);
  } catch {
    return [];
  }
}

function isEnvironmentWorkDataType(value: unknown): value is EnvironmentWorkDataType {
  return typeof value === "string" && isKnownWorkType(value);
}

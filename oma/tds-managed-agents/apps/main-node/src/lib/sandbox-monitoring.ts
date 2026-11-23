import { randomUUID } from "node:crypto";
import type { EnvironmentWorkService } from "@open-managed-agents/execution-plane";
import type { OutputCollectionScope } from "./node-output-collections.js";
import type { SqlClient } from "@open-managed-agents/sql-client";

export interface SandboxMonitoringRecord {
  id: string;
  name: string;
  session_id: string;
  environment_id: string;
  status: "spawning" | "running" | "exited" | "failed";
  provider: string;
  image: string;
  created_at: string;
  observed_at: string;
}

export interface LocalSandboxMonitoringRecord {
  id: string;
  tenant_id: string;
  name: string;
  session_id: string;
  status: "spawning" | "running" | "exited" | "failed";
  provider: string;
  image: string;
  created_at: string;
  exited_at?: string;
}

export function listLocalSandboxRecords(
  records: Iterable<LocalSandboxMonitoringRecord>,
  tenantId: string,
): Array<Omit<LocalSandboxMonitoringRecord, "tenant_id">> {
  return [...records]
    .filter((record) => record.tenant_id === tenantId)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .map(({ tenant_id: _tenantId, ...record }) => record);
}

export function deleteInactiveLocalSandboxRecords(
  records: Map<string, LocalSandboxMonitoringRecord>,
  input: { tenantId: string; sandboxIds: string[] },
): number {
  let deleted = 0;
  for (const id of new Set(input.sandboxIds.map((value) => value.trim()).filter(Boolean))) {
    const record = records.get(id);
    if (
      !record ||
      record.tenant_id !== input.tenantId ||
      (record.status !== "exited" && record.status !== "failed")
    ) {
      continue;
    }
    records.delete(id);
    deleted += 1;
  }
  return deleted;
}

export interface ExternalSandboxReport {
  sandboxId: string;
  sandboxName?: string;
  sessionId: string;
  provider: string;
  image: string;
  generation: number;
  status: SandboxMonitoringRecord["status"];
}

interface DbSandboxRow {
  sandbox_id: string;
  sandbox_name: string;
  session_id: string;
  environment_id: string;
  provider: string;
  image: string;
  generation: number;
  status: SandboxMonitoringRecord["status"];
  created_at: number;
  observed_at: number;
}

export async function ensureExternalSandboxMonitoringSchema(sql: SqlClient): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS external_sandbox_records (
      sandbox_id TEXT PRIMARY KEY NOT NULL,
      sandbox_name TEXT NOT NULL DEFAULT '',
      tenant_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      image TEXT NOT NULL,
      generation BIGINT NOT NULL,
      status TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      observed_at BIGINT NOT NULL,
      output_collection_gate TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_external_sandbox_tenant
      ON external_sandbox_records (tenant_id, observed_at DESC);
  `);
  // Older deployments may be missing either column. The duplicate-column
  // error is harmless on both SQLite and PostgreSQL.
  for (const column of ["sandbox_name TEXT NOT NULL DEFAULT ''", "output_collection_gate TEXT NOT NULL DEFAULT '{}'"]) {
    try {
      await sql.exec(`ALTER TABLE external_sandbox_records ADD COLUMN ${column}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/duplicate column|already exists/i.test(message)) throw error;
    }
  }
}

/** Stores a provider-side observation. main-node never needs gateway access. */
export async function reportExternalSandbox(
  sql: SqlClient,
  input: ExternalSandboxReport & { tenantId: string; environmentId: string },
): Promise<void> {
  const now = Date.now();
  await sql.prepare(
    `INSERT INTO external_sandbox_records (
       sandbox_id, sandbox_name, tenant_id, environment_id, session_id, provider, image,
       generation, status, created_at, observed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(sandbox_id) DO UPDATE SET
       tenant_id = excluded.tenant_id,
       sandbox_name = excluded.sandbox_name,
       environment_id = excluded.environment_id,
       session_id = excluded.session_id,
       provider = excluded.provider,
       image = excluded.image,
       generation = excluded.generation,
       status = excluded.status,
       observed_at = excluded.observed_at,
       output_collection_gate = CASE
         WHEN external_sandbox_records.generation = excluded.generation
          AND external_sandbox_records.tenant_id = excluded.tenant_id
          AND external_sandbox_records.environment_id = excluded.environment_id
          AND external_sandbox_records.session_id = excluded.session_id
         THEN external_sandbox_records.output_collection_gate ELSE '{}' END`,
  ).bind(
    input.sandboxId, input.sandboxName ?? input.sandboxId, input.tenantId, input.environmentId, input.sessionId,
    input.provider, input.image, input.generation, input.status, now, now,
  ).run();
}

export async function listExternalSandboxRecords(
  sql: SqlClient,
  tenantId: string,
): Promise<SandboxMonitoringRecord[]> {
  const rows = await sql.prepare(
    `SELECT sandbox_id, sandbox_name, session_id, environment_id, provider, image, generation,
            status, created_at, observed_at
       FROM external_sandbox_records
      WHERE tenant_id = ?
      ORDER BY observed_at DESC`,
  ).bind(tenantId).all<DbSandboxRow>();
  return (rows.results ?? []).map((row) => ({
    id: row.sandbox_id,
    name: row.sandbox_name || row.sandbox_id,
    session_id: row.session_id,
    environment_id: row.environment_id,
    status: row.status,
    provider: row.provider,
    image: row.image,
    created_at: new Date(Number(row.created_at)).toISOString(),
    observed_at: new Date(Number(row.observed_at)).toISOString(),
  }));
}

export async function markOrphanedExternalSandboxesExited(
  sql: SqlClient,
  tenantId: string,
): Promise<number> {
  const result = await sql.prepare(
    `UPDATE external_sandbox_records
        SET status = 'exited', observed_at = ?
      WHERE tenant_id = ?
        AND status IN ('spawning', 'running')
        AND NOT EXISTS (
          SELECT 1
            FROM sessions
           WHERE sessions.id = external_sandbox_records.session_id
             AND sessions.tenant_id = external_sandbox_records.tenant_id
        )`,
  ).bind(Date.now(), tenantId).run();
  return Number(result.meta?.changes ?? 0);
}

export async function deleteInactiveExternalSandboxRecords(
  sql: SqlClient,
  input: { tenantId: string; sandboxIds: string[] },
): Promise<number> {
  const ids = [...new Set(input.sandboxIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return 0;
  const placeholders = ids.map(() => "?").join(", ");
  const result = await sql.prepare(
    `DELETE FROM external_sandbox_records
      WHERE tenant_id = ?
        AND sandbox_id IN (${placeholders})
        AND status IN ('exited', 'failed')`,
  ).bind(input.tenantId, ...ids).run();
  return Number(result.meta?.changes ?? 0);
}

export async function externalSandboxRecordExists(
  sql: SqlClient,
  input: { tenantId: string; sandboxId: string },
): Promise<boolean> {
  const row = await sql.prepare(
    `SELECT sandbox_id
       FROM external_sandbox_records
      WHERE tenant_id = ? AND sandbox_id = ?`,
  ).bind(input.tenantId, input.sandboxId).first<{ sandbox_id: string }>();
  return row !== null;
}

export async function findLatestExternalSandboxForSession(
  sql: SqlClient,
  input: { tenantId: string; environmentId: string; sessionId: string; excludeIdleDestroy?: boolean },
): Promise<ExternalSandboxReport | null> {
  const row = await sql.prepare(
    `SELECT sandbox_id, session_id, provider, image, generation, status, output_collection_gate
       FROM external_sandbox_records
      WHERE tenant_id = ? AND environment_id = ? AND session_id = ?
        AND status IN ('spawning', 'running')
      ORDER BY generation DESC, observed_at DESC
      LIMIT 1`,
  ).bind(input.tenantId, input.environmentId, input.sessionId).first<{
    sandbox_id: string;
    session_id: string;
    provider: string;
    image: string;
    generation: number;
    status: SandboxMonitoringRecord["status"];
    output_collection_gate: string;
  }>();
  if (!row || (input.excludeIdleDestroy && row.output_collection_gate === DESTROYING)) return null;
  return {
    sandboxId: row.sandbox_id,
    sessionId: row.session_id,
    provider: row.provider,
    image: row.image,
    generation: Number(row.generation),
    status: row.status,
  };
}

const sandboxScopeCondition = `tenant_id = ? AND environment_id = ? AND session_id = ?
  AND sandbox_id = ? AND generation = ?`;

function sandboxScopeParams(scope: OutputCollectionScope) {
  return [scope.tenantId, scope.environmentId, scope.sessionId, scope.sandboxId, scope.generation];
}

const idleSessionCondition = `
  EXISTS (
    SELECT 1 FROM sessions s
     WHERE s.id = r.session_id
       AND s.tenant_id = r.tenant_id
       AND s.environment_id = r.environment_id
       AND s.status = 'idle'
  )
  AND NOT EXISTS (
    SELECT 1 FROM environment_work_items w
     WHERE w.tenant_id = r.tenant_id
       AND w.environment_id = r.environment_id
       AND w.session_id = r.session_id
       AND w.active_key IS NOT NULL
       AND w.state IN ('queued', 'starting', 'active', 'stopping')
       AND w.metadata_json NOT LIKE '%"oma.work.type":"sandbox.destroy"%'
       AND (w.metadata_json NOT LIKE '%"oma.work.type":"sandbox.collect_output"%'
         OR (w.metadata_json NOT LIKE '%"oma.output.collection_id"%'
           AND w.created_at > ?
           AND w.metadata_json LIKE '%"oma.sandbox.generation":"' || CAST(r.generation AS TEXT) || '"%'
           AND w.metadata_json LIKE '%"oma.sandbox.id":"' ||
             REPLACE(REPLACE(REPLACE(r.sandbox_id, '!', '!!'), '%', '!%'), '_', '!_') || '"%' ESCAPE '!'))
  )`;

const DESTROYING = "destroying";
const LEGACY_COLLECTION_GRACE_MS = 10 * 60_000;

function activeCollections(gate: string, now: number): Record<string, number> {
  if (gate === DESTROYING) return {};
  const collections = JSON.parse(gate) as Record<string, number>;
  return Object.fromEntries(Object.entries(collections).filter(([, deadline]) => deadline > now));
}

/**
 * Admission and idle destroy compare-and-swap the same durable cell. Each
 * request owns an expiring token, including when its worker has no work item
 * queued. A destroy claim survives a host restart between claim and enqueue.
 */
export class SandboxOutputProtection {
  constructor(private readonly sql: SqlClient, private readonly now: () => number = Date.now) {}

  async run<T>(
    scope: OutputCollectionScope,
    timeoutMs: number,
    operation: (collectionId: string) => Promise<T>,
  ): Promise<T> {
    const collectionId = randomUUID();
    while (true) {
      const row = await this.read(scope);
      if (row?.output_collection_gate === DESTROYING) {
        throw new SandboxCollectionUnavailableError("Session has no live sandbox because idle cleanup has started");
      }
      if (row?.status !== "running") throw new SandboxCollectionUnavailableError();
      const now = this.now();
      const collections = activeCollections(row.output_collection_gate, now);
      collections[collectionId] = now + timeoutMs;
      if (await this.update(scope, row.output_collection_gate, JSON.stringify(collections))) break;
    }
    try {
      return await operation(collectionId);
    } finally {
      // A database outage must not mask the collection result. The durable
      // deadline bounds how long an abandoned admission can block idle work.
      await this.release(scope, collectionId).catch(() => undefined);
    }
  }

  async isActive(scope: OutputCollectionScope, collectionId: string): Promise<boolean> {
    const row = await this.read(scope);
    return row?.status === "running" &&
      Object.hasOwn(activeCollections(row.output_collection_gate, this.now()), collectionId);
  }

  async enqueueIdleDestroy(
    work: Pick<EnvironmentWorkService, "enqueueSandboxDestroy">,
    scope: OutputCollectionScope & { provider: string },
    reason: "idle-timer" | "idle-reconcile",
  ): Promise<boolean> {
    if (!await this.claimIdleDestroy(scope)) return false;
    await work.enqueueSandboxDestroy({
      ...scope,
      operationId: `idle-destroy-${scope.sandboxId}-${scope.generation}`,
      metadata: { reason },
    });
    return true;
  }

  async authorizeTransfer({ tenantId, environmentId, workId, workerId, leaseEpoch }: {
    tenantId: string; environmentId: string; workId: string; workerId: string; leaseEpoch: number;
  }) {
    const row = await this.sql.prepare(
      `SELECT w.session_id, w.metadata_json FROM environment_work_items w
         JOIN sessions s ON s.id = w.session_id AND s.tenant_id = w.tenant_id AND s.environment_id = w.environment_id
        WHERE w.id = ? AND w.tenant_id = ? AND w.environment_id = ?
          AND w.lease_owner = ? AND w.lease_epoch = ? AND w.state = 'active'
          AND w.lease_expires_at > ?`,
    ).bind(workId, tenantId, environmentId, workerId, leaseEpoch, this.now()).first<{ session_id: string; metadata_json: string }>();
    if (!row) return null;
    const metadata = JSON.parse(row.metadata_json) as Record<string, string>;
    if (metadata["oma.work.type"] !== "sandbox.collect_output") return null;
    const generation = Number(metadata["oma.sandbox.generation"]);
    const sandboxId = metadata["oma.sandbox.id"];
    const relativePath = metadata["oma.sandbox.relative_path"];
    if (!Number.isSafeInteger(generation) || generation < 1 || !sandboxId || !relativePath) return null;
    const live = await findLatestExternalSandboxForSession(this.sql, { tenantId, environmentId, sessionId: row.session_id, excludeIdleDestroy: true });
    if (!live || live.sandboxId !== sandboxId || live.generation !== generation || live.status !== "running") return null;
    const collectionId = metadata["oma.output.collection_id"];
    if (collectionId && !await this.isActive({ tenantId, environmentId, sessionId: row.session_id, sandboxId, generation }, collectionId)) return null;
    const maxBytes = metadata["oma.output.max_bytes"] === undefined ? undefined : Number(metadata["oma.output.max_bytes"]);
    if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) return null;
    return { sessionId: row.session_id, sandboxId, generation, relativePath, maxBytes, bundlePlan: metadata["oma.output.bundle"] };
  }

  private async claimIdleDestroy(scope: OutputCollectionScope): Promise<boolean> {
    while (true) {
      const row = await this.read(scope);
      if (!row) return false;
      if (row.output_collection_gate === DESTROYING) return true;
      const now = this.now();
      if (Object.keys(activeCollections(row.output_collection_gate, now)).length) return false;
      const result = await this.sql.prepare(`
        UPDATE external_sandbox_records AS r SET output_collection_gate = ?
        WHERE ${sandboxScopeCondition} AND output_collection_gate = ?
          AND status IN ('spawning', 'running') AND ${idleSessionCondition}
      `).bind(DESTROYING, ...sandboxScopeParams(scope), row.output_collection_gate, now - LEGACY_COLLECTION_GRACE_MS).run();
      if (result.meta.changes) return true;
      // A concurrent collection admission/release may have won the CAS.
      // If the gate is unchanged, this Session is no longer idle.
      const current = await this.read(scope);
      if (current?.output_collection_gate === row.output_collection_gate) return false;
    }
  }

  private async release(scope: OutputCollectionScope, collectionId: string): Promise<void> {
    while (true) {
      const row = await this.read(scope);
      if (!row || row.output_collection_gate === DESTROYING) return;
      const collections = activeCollections(row.output_collection_gate, this.now());
      if (!Object.hasOwn(collections, collectionId)) return;
      delete collections[collectionId];
      if (await this.update(scope, row.output_collection_gate, JSON.stringify(collections))) return;
    }
  }

  private read(scope: OutputCollectionScope) {
    return this.sql.prepare(`SELECT output_collection_gate, status FROM external_sandbox_records
      WHERE ${sandboxScopeCondition} AND status IN ('spawning', 'running')`)
      .bind(...sandboxScopeParams(scope)).first<{ output_collection_gate: string; status: string }>();
  }

  private async update(scope: OutputCollectionScope, previous: string, next: string): Promise<boolean> {
    const result = await this.sql.prepare(`UPDATE external_sandbox_records SET output_collection_gate = ?
      WHERE ${sandboxScopeCondition} AND output_collection_gate = ? AND status = 'running'`)
      .bind(next, ...sandboxScopeParams(scope), previous).run();
    return result.meta.changes > 0;
  }
}

export class SandboxCollectionUnavailableError extends Error {
  constructor(message = "Session has no live sandbox available for output collection") {
    super(message);
  }
}

/**
 * Return live isolated sandboxes whose session has remained idle beyond the
 * configured grace period. This is intentionally database-backed so an OMA
 * Server restart cannot lose the in-memory idle-reaper timer and leak the
 * sandbox indefinitely.
 */
export async function listIdleExternalSandboxesDueForDestroy(
  sql: SqlClient,
  input: { nowMs: number; graceMs: number },
): Promise<Array<ExternalSandboxReport & { tenantId: string; environmentId: string }>> {
  const cutoff = input.nowMs - Math.max(0, input.graceMs);
  const rows = await sql.prepare(
    `SELECT r.sandbox_id, r.sandbox_name, r.session_id, r.provider, r.image,
            r.generation, r.status, r.tenant_id, r.environment_id, r.output_collection_gate
       FROM external_sandbox_records r
      WHERE r.status IN ('spawning', 'running')
        AND (r.output_collection_gate = ? OR (r.observed_at <= ? AND ${idleSessionCondition}))
      ORDER BY r.observed_at ASC`,
  ).bind(DESTROYING, cutoff, input.nowMs - LEGACY_COLLECTION_GRACE_MS)
    .all<DbSandboxRow & { tenant_id: string; output_collection_gate: string }>();
  return (rows.results ?? []).filter((row) =>
    Object.keys(activeCollections(row.output_collection_gate, input.nowMs)).length === 0).map((row) => ({
    tenantId: row.tenant_id,
    environmentId: row.environment_id,
    sandboxId: row.sandbox_id,
    sandboxName: row.sandbox_name || row.sandbox_id,
    sessionId: row.session_id,
    provider: row.provider,
    image: row.image,
    generation: Number(row.generation),
    status: row.status,
  }));
}

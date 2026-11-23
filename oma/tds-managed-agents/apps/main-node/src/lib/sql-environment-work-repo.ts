import type {
  EnvironmentWorkRepo,
  EnvironmentWorkDataType,
  EnvironmentWorkRow,
  EnvironmentWorkState,
} from "@open-managed-agents/execution-plane";
import type { SqlClient } from "@open-managed-agents/sql-client";

export type WorkSqlDialect = "sqlite" | "postgres";

export interface WorkSecretCrypto {
  encrypt(plaintext: string): Promise<string>;
  decrypt(ciphertext: string): Promise<string>;
}

const COMMAND_KEY = "oma.sandbox.command";
const COMMAND_CIPHER_KEY = "oma.sandbox.command_cipher";

export async function ensureEnvironmentWorkSchema(
  sql: SqlClient,
  dialect: WorkSqlDialect,
): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS environment_work_items (
      id TEXT PRIMARY KEY NOT NULL,
      tenant_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      active_key TEXT UNIQUE,
      state TEXT NOT NULL,
      metadata_json TEXT NOT NULL,
      secret TEXT NOT NULL,
      lease_owner TEXT,
      lease_epoch BIGINT NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      acknowledged_at BIGINT,
      started_at BIGINT,
      latest_heartbeat_at BIGINT,
      lease_expires_at BIGINT,
      stop_requested_at BIGINT,
      stopped_at BIGINT
    );
    CREATE INDEX IF NOT EXISTS idx_environment_work_poll
      ON environment_work_items (tenant_id, environment_id, state, created_at);
    CREATE INDEX IF NOT EXISTS idx_environment_work_lease
      ON environment_work_items (state, lease_expires_at);
    CREATE INDEX IF NOT EXISTS idx_environment_work_session
      ON environment_work_items (tenant_id, session_id, created_at);
  `);
  await ensureLeaseEpochColumn(sql, dialect);
}

type DbWorkRow = {
  id: string;
  tenant_id: string;
  environment_id: string;
  session_id: string;
  state: string;
  metadata_json: string;
  secret: string;
  lease_owner: string | null;
  lease_epoch: number;
  created_at: number;
  acknowledged_at: number | null;
  started_at: number | null;
  latest_heartbeat_at: number | null;
  lease_expires_at: number | null;
  stop_requested_at: number | null;
  stopped_at: number | null;
};

export class SqlEnvironmentWorkRepo implements EnvironmentWorkRepo {
  constructor(
    private readonly sql: SqlClient,
    private readonly secrets: WorkSecretCrypto,
    private readonly commands: WorkSecretCrypto,
  ) {}

  async enqueueSessionOnce(input: EnvironmentWorkRow): Promise<EnvironmentWorkRow> {
    const activeKey = activeWorkKey(
      input.tenantId,
      input.environmentId,
      input.sessionId,
      input.metadata,
    );
    const secretCipher = await this.secrets.encrypt(input.secret);
    const storedMetadata = await this.encryptCommand(input.metadata, input);
    await this.sql
      .prepare(
        `INSERT INTO environment_work_items (
          id, tenant_id, environment_id, session_id, active_key, state,
          metadata_json, secret, lease_owner, lease_epoch, created_at, acknowledged_at,
          started_at, latest_heartbeat_at, lease_expires_at,
          stop_requested_at, stopped_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(active_key) DO NOTHING`,
      )
      .bind(
        input.id,
        input.tenantId,
        input.environmentId,
        input.sessionId,
        activeKey,
        input.state,
        JSON.stringify(storedMetadata),
        secretCipher,
        input.leaseOwner,
        input.leaseEpoch,
        input.createdAtMs,
        input.acknowledgedAtMs,
        input.startedAtMs,
        input.latestHeartbeatAtMs,
        input.leaseExpiresAtMs,
        input.stopRequestedAtMs,
        input.stoppedAtMs,
      )
      .run();
    const row = await this.sql
      .prepare(`SELECT * FROM environment_work_items WHERE active_key = ?`)
      .bind(activeKey)
      .first<DbWorkRow>();
    if (!row) throw new Error(`Active work row vanished for ${input.sessionId}`);
    return this.fromDb(row);
  }

  async pollCandidate(input: {
    tenantId: string;
    environmentId: string;
    nowMs: number;
    reclaimOlderThanMs: number;
    workTypes?: readonly EnvironmentWorkDataType[];
  }): Promise<EnvironmentWorkRow | null> {
    const staleAckAt = input.nowMs - input.reclaimOlderThanMs;
    await this.sql
      .prepare(
        `UPDATE environment_work_items
            SET state = 'queued', lease_owner = NULL, acknowledged_at = NULL,
                started_at = NULL, latest_heartbeat_at = NULL,
                lease_expires_at = NULL
          WHERE tenant_id = ? AND environment_id = ?
            AND (
              (state = 'starting' AND latest_heartbeat_at IS NULL AND acknowledged_at <= ?)
              OR
              (state = 'active' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
            )`,
      )
      .bind(input.tenantId, input.environmentId, staleAckAt, input.nowMs)
      .run();

    await this.sql
      .prepare(
        `UPDATE environment_work_items
            SET state = 'stopped', stopped_at = ?, active_key = NULL,
                lease_expires_at = NULL
          WHERE tenant_id = ? AND environment_id = ? AND state = 'stopping'
            AND (
              (lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
              OR
              (lease_expires_at IS NULL AND acknowledged_at IS NOT NULL AND acknowledged_at <= ?)
            )`,
      )
      .bind(input.nowMs, input.tenantId, input.environmentId, input.nowMs, staleAckAt)
      .run();

    const workTypeCondition = queuedWorkTypeCondition(input.workTypes);
    const row = await this.sql
      .prepare(
        `SELECT * FROM environment_work_items
          WHERE tenant_id = ? AND environment_id = ? AND state = 'queued'
          ${workTypeCondition}
          ORDER BY created_at ASC, id ASC LIMIT 1`,
      )
      .bind(input.tenantId, input.environmentId)
      .first<DbWorkRow>();
    return row ? this.fromDb(row) : null;
  }

  async acknowledge(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId: string;
    nowMs: number;
  }): Promise<EnvironmentWorkRow | null> {
    const result = await this.sql
      .prepare(
        `UPDATE environment_work_items
            SET state = 'starting', lease_owner = ?, acknowledged_at = ?,
                lease_epoch = lease_epoch + 1
          WHERE id = ? AND tenant_id = ? AND environment_id = ?
            AND state = 'queued'`,
      )
      .bind(
        input.workerId,
        input.nowMs,
        input.workId,
        input.tenantId,
        input.environmentId,
      )
      .run();
    if (result.meta.changes !== 1) return null;
    return this.getScoped(input);
  }

  async heartbeat(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId: string;
    leaseEpoch: number;
    expectedLastHeartbeatMs: number | null;
    nowMs: number;
    leaseExpiresAtMs: number;
  }): Promise<EnvironmentWorkRow | null> {
    const expectedSql = input.expectedLastHeartbeatMs === null
      ? "latest_heartbeat_at IS NULL"
      : "latest_heartbeat_at = ?";
    const params: unknown[] = [
      input.nowMs,
      input.nowMs,
      input.leaseExpiresAtMs,
      input.workId,
      input.tenantId,
      input.environmentId,
      input.workerId,
      input.leaseEpoch,
    ];
    if (input.expectedLastHeartbeatMs !== null) {
      params.push(input.expectedLastHeartbeatMs);
    }
    const result = await this.sql
      .prepare(
        `UPDATE environment_work_items
            SET state = CASE WHEN state = 'stopping' THEN 'stopping' ELSE 'active' END,
                started_at = CASE WHEN state = 'stopping' THEN started_at ELSE COALESCE(started_at, ?) END,
                latest_heartbeat_at = ?,
                lease_expires_at = CASE WHEN state = 'stopping' THEN lease_expires_at ELSE ? END
          WHERE id = ? AND tenant_id = ? AND environment_id = ?
            AND lease_owner = ? AND lease_epoch = ?
            AND state IN ('starting', 'active', 'stopping')
            AND ${expectedSql}`,
      )
      .bind(...params)
      .run();
    if (result.meta.changes !== 1) return null;
    return this.getScoped(input);
  }

  async stop(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId?: string;
    leaseEpoch?: number;
    force: boolean;
    nowMs: number;
  }): Promise<EnvironmentWorkRow | null> {
    const force = input.force ? 1 : 0;
    const ownerCondition = input.workerId === undefined
      ? ""
      : " AND lease_owner = ? AND lease_epoch = ?";
    const ownerParams = input.workerId === undefined
      ? []
      : [input.workerId, input.leaseEpoch];
    const result = await this.sql
      .prepare(
        `UPDATE environment_work_items
            SET stop_requested_at = COALESCE(stop_requested_at, ?),
                state = CASE
                  WHEN ? = 1 OR state IN ('queued', 'stopped') THEN 'stopped'
                  ELSE 'stopping'
                END,
                stopped_at = CASE
                  WHEN ? = 1 OR state IN ('queued', 'stopped') THEN COALESCE(stopped_at, ?)
                  ELSE stopped_at
                END,
                active_key = CASE
                  WHEN ? = 1 OR state IN ('queued', 'stopped') THEN NULL
                  ELSE active_key
                END,
                lease_expires_at = CASE
                  WHEN ? = 1 OR state IN ('queued', 'stopped') THEN NULL
                  ELSE lease_expires_at
                END
          WHERE id = ? AND tenant_id = ? AND environment_id = ?${ownerCondition}`,
      )
      .bind(
        input.nowMs,
        force,
        force,
        input.nowMs,
        force,
        force,
        input.workId,
        input.tenantId,
        input.environmentId,
        ...ownerParams,
      )
      .run();
    if (result.meta.changes !== 1) return null;
    return this.getScoped(input);
  }

  async stopSession(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    force: boolean;
    nowMs: number;
  }): Promise<EnvironmentWorkRow | null> {
    const row = await this.sql
      .prepare(
        `SELECT id FROM environment_work_items
          WHERE tenant_id = ? AND environment_id = ? AND session_id = ?
            AND active_key IS NOT NULL
            AND metadata_json NOT LIKE '%"oma.work.type":"sandbox.destroy"%'
          LIMIT 1`,
      )
      .bind(input.tenantId, input.environmentId, input.sessionId)
      .first<{ id: string }>();
    if (!row) return null;
    // A session can own one execution assignment plus several outstanding
    // sandbox operations.  Stopping only the first matching row leaves the
    // rest runnable after the session record has been deleted, which then
    // produces repeated "Session ... not found" worker errors. Keep a
    // sandbox.destroy assignment alive for resource cleanup, but fence every
    // other active assignment atomically.
    const force = input.force ? 1 : 0;
    await this.sql
      .prepare(
        `UPDATE environment_work_items
            SET stop_requested_at = COALESCE(stop_requested_at, ?),
                state = CASE
                  WHEN ? = 1 OR state IN ('queued', 'stopped') THEN 'stopped'
                  ELSE 'stopping'
                END,
                stopped_at = CASE
                  WHEN ? = 1 OR state IN ('queued', 'stopped') THEN COALESCE(stopped_at, ?)
                  ELSE stopped_at
                END,
                active_key = CASE
                  WHEN ? = 1 OR state IN ('queued', 'stopped') THEN NULL
                  ELSE active_key
                END,
                lease_expires_at = CASE
                  WHEN ? = 1 OR state IN ('queued', 'stopped') THEN NULL
                  ELSE lease_expires_at
                END
          WHERE tenant_id = ? AND environment_id = ? AND session_id = ?
            AND active_key IS NOT NULL
            AND metadata_json NOT LIKE '%"oma.work.type":"sandbox.destroy"%'`,
      )
      .bind(
        input.nowMs,
        force,
        force,
        input.nowMs,
        force,
        force,
        input.tenantId,
        input.environmentId,
        input.sessionId,
      )
      .run();
    return this.getScoped({
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      workId: row.id,
    });
  }

  async releaseWorkerLeases(input: {
    tenantId: string;
    environmentId: string;
    workerId: string;
  }): Promise<number> {
    const result = await this.sql
      .prepare(
        `UPDATE environment_work_items
            SET state = 'queued',
                lease_owner = NULL,
                acknowledged_at = NULL,
                started_at = NULL,
                latest_heartbeat_at = NULL,
                lease_expires_at = NULL
          WHERE tenant_id = ? AND environment_id = ? AND lease_owner = ?
            AND state IN ('starting', 'active')`,
      )
      .bind(input.tenantId, input.environmentId, input.workerId)
      .run();
    return Number(result.meta?.changes ?? 0);
  }

  private async getScoped(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
  }): Promise<EnvironmentWorkRow | null> {
    const row = await this.sql
      .prepare(
        `SELECT * FROM environment_work_items
          WHERE id = ? AND tenant_id = ? AND environment_id = ?`,
      )
      .bind(input.workId, input.tenantId, input.environmentId)
      .first<DbWorkRow>();
    return row ? this.fromDb(row) : null;
  }

  /** Explicit, resumable maintenance pass; never prints command contents. */
  async encryptLegacyCommands(batchSize = 100): Promise<{ encrypted: number }> {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
      throw new Error("Invalid command encryption batch size");
    }
    let afterId = "";
    let encrypted = 0;
    for (;;) {
      const batch = await this.sql.prepare(
        `SELECT id, tenant_id, environment_id, session_id, metadata_json
           FROM environment_work_items
          WHERE id > ? AND metadata_json LIKE '%"oma.sandbox.command"%'
          ORDER BY id LIMIT ?`,
      ).bind(afterId, batchSize).all<Pick<DbWorkRow,
        "id" | "tenant_id" | "environment_id" | "session_id" | "metadata_json"
      >>();
      const rows = batch.results ?? [];
      if (!rows.length) return { encrypted };
      for (const row of rows) {
        afterId = row.id;
        const metadata = JSON.parse(row.metadata_json) as Record<string, string>;
        if (!Object.hasOwn(metadata, COMMAND_KEY)) continue;
        const protectedMetadata = await this.encryptCommand(metadata, {
          id: row.id, tenantId: row.tenant_id,
          environmentId: row.environment_id, sessionId: row.session_id,
        });
        const result = await this.sql.prepare(
          `UPDATE environment_work_items SET metadata_json = ?
            WHERE id = ? AND tenant_id = ? AND environment_id = ? AND metadata_json = ?`,
        ).bind(JSON.stringify(protectedMetadata), row.id, row.tenant_id,
          row.environment_id, row.metadata_json).run();
        encrypted += Number(result.meta?.changes ?? 0);
      }
    }
  }

  private async encryptCommand(
    metadata: Record<string, string>,
    scope: { id: string; tenantId: string; environmentId: string; sessionId: string },
  ): Promise<Record<string, string>> {
    if (Object.hasOwn(metadata, COMMAND_CIPHER_KEY)) {
      throw new Error("Reserved sandbox command metadata field");
    }
    const stored = { ...metadata };
    if (!Object.hasOwn(stored, COMMAND_KEY)) return stored;
    if (typeof stored[COMMAND_KEY] !== "string") {
      throw new Error("Invalid sandbox command metadata");
    }
    // Authenticated payload binds the ciphertext to its work and tenant scope.
    stored[COMMAND_CIPHER_KEY] = "v1:" + await this.commands.encrypt(JSON.stringify({
      ...scope, command: stored[COMMAND_KEY],
    }));
    delete stored[COMMAND_KEY];
    return stored;
  }

  private async readMetadata(row: DbWorkRow): Promise<Record<string, string>> {
    const metadata = JSON.parse(row.metadata_json) as Record<string, string>;
    if (!Object.hasOwn(metadata, COMMAND_CIPHER_KEY)) return metadata; // Legacy rows.
    try {
      const cipher = metadata[COMMAND_CIPHER_KEY];
      if (Object.hasOwn(metadata, COMMAND_KEY) || typeof cipher !== "string" || !cipher.startsWith("v1:")) {
        throw new Error("Invalid encrypted command");
      }
      const payload = JSON.parse(await this.commands.decrypt(cipher.slice(3)));
      if (payload?.id !== row.id || payload?.tenantId !== row.tenant_id ||
          payload?.environmentId !== row.environment_id || payload?.sessionId !== row.session_id ||
          typeof payload?.command !== "string") {
        throw new Error("Sandbox command scope mismatch");
      }
      metadata[COMMAND_KEY] = payload.command;
      delete metadata[COMMAND_CIPHER_KEY];
      return metadata;
    } catch {
      // Do not include ciphertext or decrypted data in errors/logs.
      throw new Error("Unable to decrypt sandbox work command");
    }
  }

  private async fromDb(row: DbWorkRow): Promise<EnvironmentWorkRow> {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      environmentId: row.environment_id,
      sessionId: row.session_id,
      state: row.state as EnvironmentWorkState,
      metadata: await this.readMetadata(row),
      secret: await this.secrets.decrypt(row.secret),
      leaseOwner: row.lease_owner,
      leaseEpoch: Number(row.lease_epoch ?? 0),
      createdAtMs: Number(row.created_at),
      acknowledgedAtMs: nullableNumber(row.acknowledged_at),
      startedAtMs: nullableNumber(row.started_at),
      latestHeartbeatAtMs: nullableNumber(row.latest_heartbeat_at),
      leaseExpiresAtMs: nullableNumber(row.lease_expires_at),
      stopRequestedAtMs: nullableNumber(row.stop_requested_at),
      stoppedAtMs: nullableNumber(row.stopped_at),
    };
  }
}

function activeWorkKey(
  tenantId: string,
  environmentId: string,
  sessionId: string,
  metadata?: Record<string, string>,
): string {
  const workType = metadata?.["oma.work.type"] ?? "session.run";
  if (workType === "session.run") return `${tenantId}\u0000${environmentId}\u0000${sessionId}`;
  const operationId = metadata?.["oma.operation.id"];
  if (operationId) {
    return `${tenantId}\u0000${environmentId}\u0000${sessionId}\u0000${workType}\u0000${operationId}`;
  }
  return `${tenantId}\u0000${environmentId}\u0000${sessionId}\u0000${workType}`;
}

function queuedWorkTypeCondition(
  workTypes: readonly EnvironmentWorkDataType[] | undefined,
): string {
  if (!workTypes?.length) return "";
  const unique = [...new Set(workTypes)];
  const clauses = unique.map((workType) =>
    workType === "session"
      ? `metadata_json NOT LIKE '%"oma.work.type":"sandbox.%'`
      : `metadata_json LIKE '%"oma.work.type":"${workType}"%'`
  );
  if (clauses.length === 0) {
    return "";
  }
  return `AND (${clauses.join(" OR ")})`;
}

function nullableNumber(value: number | null): number | null {
  return value === null ? null : Number(value);
}

async function ensureLeaseEpochColumn(
  sql: SqlClient,
  dialect: WorkSqlDialect,
): Promise<void> {
  if (dialect === "postgres") {
    await sql.exec(
      `ALTER TABLE environment_work_items ADD COLUMN IF NOT EXISTS lease_epoch BIGINT NOT NULL DEFAULT 0`,
    );
    return;
  }
  const info = await sql
    .prepare(`PRAGMA table_info(environment_work_items)`)
    .all<{ name: string }>();
  if ((info.results ?? []).some((column) => column.name === "lease_epoch")) {
    return;
  }
  await sql.exec(
    `ALTER TABLE environment_work_items ADD COLUMN lease_epoch BIGINT NOT NULL DEFAULT 0`,
  );
}

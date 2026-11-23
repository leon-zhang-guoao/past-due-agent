import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import type {
  SqlClient,
  SqlRunResult,
  SqlSelectResult,
  SqlStatement,
} from "@open-managed-agents/sql-client";
import {
  deleteInactiveLocalSandboxRecords,
  deleteInactiveExternalSandboxRecords,
  ensureExternalSandboxMonitoringSchema,
  externalSandboxRecordExists,
  findLatestExternalSandboxForSession,
  listIdleExternalSandboxesDueForDestroy,
  listExternalSandboxRecords,
  listLocalSandboxRecords,
  markOrphanedExternalSandboxesExited,
  reportExternalSandbox,
} from "../src/lib/sandbox-monitoring.js";

describe("local sandbox monitoring", () => {
  const records = new Map([
    ["sandbox-a", {
      id: "sandbox-a",
      tenant_id: "tenant-a",
      name: "sandbox-a",
      session_id: "session-a",
      status: "exited" as const,
      provider: "subprocess",
      image: "local",
      created_at: "2026-07-16T00:00:00.000Z",
    }],
    ["sandbox-b", {
      id: "sandbox-b",
      tenant_id: "tenant-b",
      name: "sandbox-b",
      session_id: "session-b",
      status: "failed" as const,
      provider: "subprocess",
      image: "local",
      created_at: "2026-07-16T00:00:00.000Z",
    }],
  ]);

  it("lists only records owned by the requesting tenant", () => {
    expect(listLocalSandboxRecords(records.values(), "tenant-a")).toEqual([
      expect.objectContaining({ id: "sandbox-a", session_id: "session-a" }),
    ]);
  });

  it("cannot delete another tenant's inactive record", () => {
    const copy = new Map(records);
    expect(deleteInactiveLocalSandboxRecords(copy, {
      tenantId: "tenant-a",
      sandboxIds: ["sandbox-b"],
    })).toBe(0);
    expect(copy.has("sandbox-b")).toBe(true);
  });
});

describe("external sandbox monitoring", () => {
  it("checks ownership without revealing another tenant's sandbox", async () => {
    const sql = new NodeSqliteTestClient();
    await ensureExternalSandboxMonitoringSchema(sql);
    await reportExternalSandbox(sql, {
      tenantId: "tenant-b", environmentId: "env-b", sandboxId: "sandbox-b",
      sessionId: "session-b", provider: "openshell", image: "image:1",
      generation: 1, status: "failed",
    });

    await expect(externalSandboxRecordExists(sql, {
      tenantId: "tenant-a",
      sandboxId: "sandbox-b",
    })).resolves.toBe(false);
  });

  it("lists only worker-reported sandboxes in the requesting tenant", async () => {
    const sql = new NodeSqliteTestClient();
    await ensureExternalSandboxMonitoringSchema(sql);
    await reportExternalSandbox(sql, {
      tenantId: "tenant-a", environmentId: "env-a", sandboxId: "osbx-provider-id",
      sandboxName: "oma-sess-ready-g2",
      sessionId: "sess_ready", provider: "openshell", image: "ant-worker:1.9.2",
      generation: 2, status: "running",
    });
    await reportExternalSandbox(sql, {
      tenantId: "tenant-b", environmentId: "env-b", sandboxId: "oma-other-g1",
      sandboxName: "oma-other-g1",
      sessionId: "sess_other", provider: "openshell", image: "other:1", generation: 1,
      status: "running",
    });

    await expect(listExternalSandboxRecords(sql, "tenant-a")).resolves.toEqual([
      expect.objectContaining({
        id: "osbx-provider-id",
        name: "oma-sess-ready-g2",
        session_id: "sess_ready",
        environment_id: "env-a",
        status: "running",
        provider: "openshell",
      }),
    ]);
  });

  it("updates an existing provider observation without duplicating it", async () => {
    const sql = new NodeSqliteTestClient();
    await ensureExternalSandboxMonitoringSchema(sql);
    const base = {
      tenantId: "tenant-a", environmentId: "env-a", sandboxId: "oma-sess-ready-g1",
      sessionId: "sess_ready", provider: "openshell", image: "ant-worker:1.9.2", generation: 1,
    };
    await reportExternalSandbox(sql, { ...base, status: "running" });
    await reportExternalSandbox(sql, { ...base, status: "exited" });
    await expect(listExternalSandboxRecords(sql, "tenant-a")).resolves.toEqual([
      expect.objectContaining({ id: base.sandboxId, status: "exited" }),
    ]);
  });

  it("finds the latest live sandbox for a session", async () => {
    const sql = new NodeSqliteTestClient();
    await ensureExternalSandboxMonitoringSchema(sql);
    const base = {
      tenantId: "tenant-a", environmentId: "env-a", sessionId: "sess_ready",
      provider: "openshell", image: "ant-worker:1.9.2",
    };
    await reportExternalSandbox(sql, {
      ...base, sandboxId: "oma-sess-ready-g1", generation: 1, status: "exited",
    });
    await reportExternalSandbox(sql, {
      ...base, sandboxId: "oma-sess-ready-g2", generation: 2, status: "running",
    });

    await expect(findLatestExternalSandboxForSession(sql, {
      tenantId: "tenant-a",
      environmentId: "env-a",
      sessionId: "sess_ready",
    })).resolves.toMatchObject({
      sandboxId: "oma-sess-ready-g2",
      generation: 2,
      status: "running",
    });
  });

  it("marks running records exited when their session no longer exists", async () => {
    const sql = new NodeSqliteTestClient();
    await ensureExternalSandboxMonitoringSchema(sql);
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        environment_id TEXT NOT NULL
      );
      INSERT INTO sessions (id, tenant_id, environment_id)
      VALUES ('sess_live', 'tenant-a', 'env-a');
    `);
    const base = {
      tenantId: "tenant-a", environmentId: "env-a",
      provider: "openshell", image: "ant-worker:1.9.2", generation: 1,
    };
    await reportExternalSandbox(sql, {
      ...base, sandboxId: "oma-sess-live-g1", sessionId: "sess_live", status: "running",
    });
    await reportExternalSandbox(sql, {
      ...base, sandboxId: "oma-sess-orphan-g1", sessionId: "sess_orphan", status: "running",
    });

    await expect(markOrphanedExternalSandboxesExited(sql, "tenant-a")).resolves.toBe(1);
    await expect(listExternalSandboxRecords(sql, "tenant-a")).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "oma-sess-live-g1", status: "running" }),
        expect.objectContaining({ id: "oma-sess-orphan-g1", status: "exited" }),
      ]),
    );
  });

  it("finds idle sandboxes that outlived the destroy grace period", async () => {
    const sql = new NodeSqliteTestClient();
    await ensureExternalSandboxMonitoringSchema(sql);
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY NOT NULL,
        tenant_id TEXT NOT NULL,
        environment_id TEXT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE TABLE environment_work_items (
        tenant_id TEXT NOT NULL,
        environment_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        active_key TEXT,
        state TEXT NOT NULL,
        created_at BIGINT NOT NULL,
        metadata_json TEXT NOT NULL
      );
      INSERT INTO sessions (id, tenant_id, environment_id, status)
      VALUES ('sess_idle', 'tenant-a', 'env-a', 'idle'),
             ('sess_running', 'tenant-a', 'env-a', 'running');
    `);
    const base = {
      tenantId: "tenant-a", environmentId: "env-a",
      provider: "openshell", image: "ant-worker:1.9.2", generation: 1,
    };
    await reportExternalSandbox(sql, {
      ...base, sandboxId: "oma-sess-idle-g1", sessionId: "sess_idle", status: "running",
    });
    await reportExternalSandbox(sql, {
      ...base, sandboxId: "oma-sess-running-g1", sessionId: "sess_running", status: "running",
    });

    await expect(listIdleExternalSandboxesDueForDestroy(sql, {
      nowMs: Date.now() + 301_000,
      graceMs: 300_000,
    })).resolves.toEqual([
      expect.objectContaining({ sandboxId: "oma-sess-idle-g1", sessionId: "sess_idle" }),
    ]);
  });

  it("deletes only inactive sandbox records", async () => {
    const sql = new NodeSqliteTestClient();
    await ensureExternalSandboxMonitoringSchema(sql);
    const base = {
      tenantId: "tenant-a", environmentId: "env-a", sessionId: "sess",
      provider: "openshell", image: "ant-worker:1.9.2",
    };
    await reportExternalSandbox(sql, {
      ...base, sandboxId: "oma-running-g1", generation: 1, status: "running",
    });
    await reportExternalSandbox(sql, {
      ...base, sandboxId: "oma-exited-g1", generation: 1, status: "exited",
    });
    await reportExternalSandbox(sql, {
      ...base, sandboxId: "oma-failed-g1", generation: 1, status: "failed",
    });

    await expect(deleteInactiveExternalSandboxRecords(sql, {
      tenantId: "tenant-a",
      sandboxIds: ["oma-running-g1", "oma-exited-g1", "oma-failed-g1"],
    })).resolves.toBe(2);
    await expect(listExternalSandboxRecords(sql, "tenant-a")).resolves.toEqual([
      expect.objectContaining({ id: "oma-running-g1", status: "running" }),
    ]);
  });
});

class NodeSqliteTestStatement implements SqlStatement {
  private params: unknown[] = [];

  constructor(
    private readonly db: DatabaseSync,
    private readonly text: string,
  ) {}

  bind(...params: unknown[]): SqlStatement {
    const next = new NodeSqliteTestStatement(this.db, this.text);
    next.params = params;
    return next;
  }

  async run<T = unknown>(): Promise<SqlRunResult<T>> {
    const result = this.db.prepare(this.text).run(...this.params as never[]);
    return {
      meta: {
        changes: Number(result.changes),
        last_row_id: Number(result.lastInsertRowid),
      },
      success: true,
    };
  }

  async first<T = unknown>(): Promise<T | null> {
    return (this.db.prepare(this.text).get(...this.params as never[]) ?? null) as T | null;
  }

  async all<T = unknown>(): Promise<SqlSelectResult<T>> {
    return {
      results: this.db.prepare(this.text).all(...this.params as never[]) as T[],
      meta: { changes: 0 },
    };
  }
}

class NodeSqliteTestClient implements SqlClient {
  private readonly db = new DatabaseSync(":memory:");

  prepare(sql: string): SqlStatement {
    return new NodeSqliteTestStatement(this.db, sql);
  }

  async batch<T = unknown>(statements: SqlStatement[]): Promise<Array<SqlRunResult<T>>> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const results: Array<SqlRunResult<T>> = [];
      for (const statement of statements) results.push(await statement.run<T>());
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }
}

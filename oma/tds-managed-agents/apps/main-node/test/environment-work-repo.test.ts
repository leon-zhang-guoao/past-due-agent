import { beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { WebCryptoAesGcm } from "../../../packages/integrations-adapters-node/src/crypto.js";
import type {
  SqlClient,
  SqlRunResult,
  SqlSelectResult,
  SqlStatement,
} from "@open-managed-agents/sql-client";
import {
  EnvironmentWorkService,
  WorkConflictError,
  WorkNotFoundError,
} from "@open-managed-agents/execution-plane";
import {
  ManualClock,
  SequentialIds,
  SequentialSecrets,
} from "@open-managed-agents/execution-plane/test-fakes";
import {
  ensureEnvironmentWorkSchema,
  SqlEnvironmentWorkRepo,
} from "../src/lib/sql-environment-work-repo.js";
import {
  ensureEnvironmentWorkerKeySchema,
  SqlEnvironmentWorkerKeyStore,
} from "../src/lib/environment-worker-key-store.js";
import {
  ensureManagedSandboxLeaseSchema,
  SqlManagedSandboxLeaseStore,
} from "../src/lib/sql-managed-sandbox-lease-store.js";
import {
  ensureEnvironmentWorkerRegistrySchema,
  isCompatibleCapabilityAddition,
  SqlEnvironmentWorkerRegistry,
} from "../src/lib/environment-worker-registry.js";

import { buildNodeAsyncExecutionHooks } from "../src/lib/node-async-execution-hooks.js";
import { ensureSessionExecutionInputSchema, SqlSessionExecutionInputQueue } from "../src/lib/node-session-execution-runner.js";

describe("SqlEnvironmentWorkRepo", () => {
  let service: EnvironmentWorkService;
  let sql: SqlClient;
  let clock: ManualClock;
  let workRepo: SqlEnvironmentWorkRepo;

  beforeEach(async () => {
    sql = new NodeSqliteTestClient();
    await ensureEnvironmentWorkSchema(sql, "sqlite");
    clock = new ManualClock(Date.parse("2026-07-10T00:00:00.000Z"));
    workRepo = new SqlEnvironmentWorkRepo(sql, testSecretCrypto,
      new WebCryptoAesGcm("test-only-work-command-root", "execution-plane.work-commands"));
    service = new EnvironmentWorkService({
      repo: workRepo,
      clock,
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
  });

  it("encrypts commands at rest while preserving polling, retry and stop contracts", async () => {
    const command = "export SFTP_PASSWORD='test-only-canary'; printf ready";
    const work = await service.enqueueSandboxExec({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-command",
      operationId: "exec", sandboxId: "sb", provider: "opensandbox", generation: 1, command,
    });
    const persisted = await sql.prepare("SELECT metadata_json FROM environment_work_items WHERE id = ?")
      .bind(work.id).first<{ metadata_json: string }>();
    expect(persisted!.metadata_json).not.toContain("test-only-canary");
    const metadata = JSON.parse(persisted!.metadata_json);
    expect(metadata["oma.sandbox.command"]).toBeUndefined();
    expect(metadata["oma.sandbox.command_cipher"]).toMatch(/^v1:/);
    const polled = await service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "worker" });
    expect(polled?.data).toMatchObject({ type: "sandbox.exec", command });
    expect(polled?.metadata["oma.sandbox.command_cipher"]).toBeUndefined();
    const ack = await service.acknowledge({ tenantId: "tenant-1", environmentId: "env-1", workId: work.id, workerId: "worker" });
    clock.advance(6000);
    expect(await service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "replacement", reclaimOlderThanMs: 5000 }))
      .toMatchObject({ data: { command }, lease_epoch: ack.lease_epoch });
    await service.stop({ tenantId: "tenant-1", environmentId: "env-1", workId: work.id, force: true });
    expect((await sql.prepare("SELECT metadata_json FROM environment_work_items WHERE id = ?")
      .bind(work.id).first<{ metadata_json: string }>())!.metadata_json).not.toContain("test-only-canary");
  });

  it("reads legacy rows and explicitly migrates them without changing worker payloads", async () => {
    const work = await service.enqueueSandboxExec({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-legacy",
      operationId: "legacy", sandboxId: "sb", provider: "opensandbox", generation: 1, command: "legacy-command",
    });
    const legacy = { ...work.metadata, "oma.sandbox.command": "legacy-command" };
    await sql.prepare("UPDATE environment_work_items SET metadata_json = ? WHERE id = ?")
      .bind(JSON.stringify(legacy), work.id).run();
    expect(await service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "worker" }))
      .toMatchObject({ data: { command: "legacy-command" } });
    expect(await workRepo.encryptLegacyCommands(1)).toEqual({ encrypted: 1 });
    expect(await workRepo.encryptLegacyCommands(1)).toEqual({ encrypted: 0 });
    expect((await sql.prepare("SELECT metadata_json FROM environment_work_items WHERE id = ?")
      .bind(work.id).first<{ metadata_json: string }>())!.metadata_json).not.toContain("legacy-command");
    expect(await service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "worker" }))
      .toMatchObject({ data: { command: "legacy-command" } });
  });

  it("fails closed on tampering or ciphertext copied to a different work", async () => {
    const first = await service.enqueueSandboxExec({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-a",
      operationId: "a", sandboxId: "sb", provider: "opensandbox", generation: 1, command: "private-command",
    });
    const second = await service.enqueueSandboxExec({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-b",
      operationId: "b", sandboxId: "sb", provider: "opensandbox", generation: 1, command: "other-command",
    });
    const saved = await sql.prepare("SELECT metadata_json FROM environment_work_items WHERE id = ?")
      .bind(first.id).first<{ metadata_json: string }>();
    await sql.prepare("UPDATE environment_work_items SET metadata_json = ? WHERE id = ?")
      .bind(saved!.metadata_json, second.id).run();
    await sql.prepare("UPDATE environment_work_items SET state = 'stopped' WHERE id = ?").bind(first.id).run();
    await expect(service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "worker" }))
      .rejects.toThrow("Unable to decrypt sandbox work command");
    const metadata = JSON.parse(saved!.metadata_json);
    metadata["oma.sandbox.command_cipher"] = "v1:invalid";
    await sql.prepare("UPDATE environment_work_items SET metadata_json = ? WHERE id = ?")
      .bind(JSON.stringify(metadata), second.id).run();
    await expect(service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "worker" }))
      .rejects.toThrow("Unable to decrypt sandbox work command");
  });

  it("persists batch payloads and excludes them from legacy worker polling", async () => {
    const files = [{ path: "/sandbox/a.bin", content_base64: "AP8B" }, { path: "/sandbox/empty", content_base64: "" }];
    await service.enqueueSandboxWriteFiles({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-1", operationId: "batch",
      sandboxId: "sb", provider: "opensandbox", generation: 2, files,
    });
    await expect(service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "old", workTypes: ["sandbox.write_file"] })).resolves.toBeNull();
    await expect(service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "new", workTypes: ["sandbox.write_files"] })).resolves.toMatchObject({ data: { type: "sandbox.write_files", files } });
  });

  it("retains batch work support in the online worker registry", async () => {
    await ensureEnvironmentWorkerRegistrySchema(sql);
    const workers = new SqlEnvironmentWorkerRegistry(sql);
    await workers.touch({ tenantId: "tenant-1", environmentId: "env-1", workerId: "new", workTypes: ["sandbox.write_file", "sandbox.write_files"], polled: true });
    expect(await workers.list({ tenantId: "tenant-1", environmentId: "env-1" })).toEqual([
      expect.objectContaining({ status: "online", work_types: ["sandbox.write_file", "sandbox.write_files"] }),
    ]);
  });

  it("stores only a hash of an environment key and authenticates its environment scope", async () => {
    await ensureEnvironmentWorkerKeySchema(sql);
    const keys = new SqlEnvironmentWorkerKeyStore(sql);
    const minted = await keys.mint({
      tenantId: "tenant-1",
      environmentId: "env-1",
      name: "general-pool",
    });

    expect(minted.key).toMatch(/^oma_env_/);
    expect(
      await keys.authenticate({ environmentId: "env-1", apiKey: minted.key }),
    ).toEqual({ tenantId: "tenant-1" });
    expect(
      await keys.authenticate({ environmentId: "env-2", apiKey: minted.key }),
    ).toBeNull();

    const persisted = await sql
      .prepare(`SELECT hash FROM environment_worker_keys WHERE id = ?`)
      .bind(minted.id)
      .first<{ hash: string }>();
    expect(persisted?.hash).not.toContain(minted.key);
  });

  it("removes worker heartbeat rows from the registry and blocks immediate re-poll", async () => {
    await ensureEnvironmentWorkerRegistrySchema(sql);
    const workers = new SqlEnvironmentWorkerRegistry(sql);
    expect(await workers.touch({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "fca-vm-dev-edge-3.synnex.org:uuid-1",
      workTypes: ["sandbox.create"],
      polled: true,
    })).toBe(true);

    expect(await workers.list({ tenantId: "tenant-1", environmentId: "env-1" }))
      .toHaveLength(1);
    await expect(workers.delete({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "fca-vm-dev-edge-3.synnex.org:uuid-1",
    })).resolves.toBe(true);
    expect(await workers.list({ tenantId: "tenant-1", environmentId: "env-1" }))
      .toEqual([]);
    expect(await workers.touch({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "fca-vm-dev-edge-3.synnex.org:uuid-1",
      workTypes: ["sandbox.create"],
      polled: true,
    })).toBe(false);
    expect(await workers.touch({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "fca-vm-dev-edge-3.synnex.org:uuid-2",
      workTypes: ["sandbox.create"],
      polled: true,
    })).toBe(true);
    expect(await workers.touch({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "TEST-Builtin:uuid-1",
      workTypes: ["sandbox.create"],
      polled: true,
    })).toBe(true);
    expect(await workers.list({ tenantId: "tenant-1", environmentId: "env-1" }))
      .toHaveLength(2);
  });

  it("does not quarantine healthy named worker replacements by name", async () => {
    await ensureEnvironmentWorkerRegistrySchema(sql);
    const workers = new SqlEnvironmentWorkerRegistry(sql);
    expect(await workers.touch({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "TEST-Builtin:uuid-1",
      workTypes: ["sandbox.create"],
      polled: true,
    })).toBe(true);

    await expect(workers.delete({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "TEST-Builtin:uuid-1",
    })).resolves.toBe(true);

    expect(await workers.touch({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "TEST-Builtin:uuid-2",
      workTypes: ["sandbox.create"],
      polled: true,
    })).toBe(true);
  });

  it("resets a runtime capability binding before an intentional worker configuration change", async () => {
    await ensureEnvironmentWorkerRegistrySchema(sql);
    const workers = new SqlEnvironmentWorkerRegistry(sql);
    await workers.bindRuntime({
      tenantId: "tenant-1", environmentId: "env-1", provider: "opensandbox",
      fingerprint: "old", capabilities: { sandbox_work_dir: "/sandbox" },
    });
    expect(await workers.resetRuntimeBinding({ tenantId: "tenant-1", environmentId: "env-1" })).toBe(true);
    expect(await workers.getRuntimeBinding({ tenantId: "tenant-1", environmentId: "env-1" })).toBeNull();
    expect(await workers.bindRuntime({
      tenantId: "tenant-1", environmentId: "env-1", provider: "opensandbox",
      fingerprint: "new", capabilities: { sandbox_work_dir: "/home/playwright" },
    })).toMatchObject({ ok: true, provider: "opensandbox" });
  });

  it("allows only one worker to acknowledge a polled session assignment", async () => {
    const work = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });

    const [a, b] = await Promise.allSettled([
      service.acknowledge({
        tenantId: "tenant-1",
        environmentId: "env-1",
        workId: work.id,
        workerId: "worker-a",
      }),
      service.acknowledge({
        tenantId: "tenant-1",
        environmentId: "env-1",
        workId: work.id,
        workerId: "worker-b",
      }),
    ]);

    expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
    const rejected = a.status === "rejected" ? a.reason : b.status === "rejected" ? b.reason : null;
    expect(rejected).toBeInstanceOf(WorkConflictError);
  });

  it("releases work leases held by a removed worker", async () => {
    const work = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-remove-worker",
    });
    await service.acknowledge({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: work.id,
      workerId: "worker-a",
    });

    await expect(workRepo.releaseWorkerLeases({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "worker-a",
    })).resolves.toBe(1);

    await expect(service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "worker-b",
      reclaimOlderThanMs: 999_999,
    })).resolves.toMatchObject({
      id: work.id,
      state: "queued",
    });
  });

  it("fences stale worker release after the work row is reclaimed", async () => {
    const work = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-reclaim",
    });
    const first = await service.acknowledge({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: work.id,
      workerId: "worker-a",
    });
    expect(first.lease_epoch).toBe(1);

    clock.advance(6_000);
    const reclaimed = await service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "worker-b",
      reclaimOlderThanMs: 5_000,
    });
    expect(reclaimed).toMatchObject({ id: work.id, lease_epoch: 1, state: "queued" });
    const second = await service.acknowledge({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: work.id,
      workerId: "worker-b",
    });
    expect(second.lease_epoch).toBe(2);

    await expect(
      service.stop({
        tenantId: "tenant-1",
        environmentId: "env-1",
        workId: work.id,
        workerId: "worker-a",
        leaseEpoch: first.lease_epoch,
        force: true,
      }),
    ).rejects.toBeInstanceOf(WorkNotFoundError);
  });

  it("keeps interrupted input owned until the worker releases its runtime", async () => {
    await sql.exec(`CREATE TABLE session_events (
      seq INTEGER PRIMARY KEY, session_id TEXT, type TEXT, data TEXT, ts BIGINT, model_admitted_after_seq BIGINT
    )`);
    await ensureSessionExecutionInputSchema(sql);
    const identity = { tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-interrupt" };
    const hooks = buildNodeAsyncExecutionHooks(service);
    const work = await hooks.onSessionReady(identity);
    const ack = await service.acknowledge({ ...identity, workId: work.id, workerId: "worker-a" });
    await service.heartbeat({ ...identity, workId: work.id, workerId: "worker-a",
      leaseEpoch: ack.lease_epoch, expectedLastHeartbeat: "NO_HEARTBEAT", desiredTtlSeconds: 60 });
    await sql.prepare("INSERT INTO session_events (seq, session_id, type, data, ts) VALUES (?, ?, ?, ?, ?)").bind(
      1, identity.sessionId, "user.message", JSON.stringify({ type: "user.message", id: "message-1", content: [] }), 1,
    ).run();
    const inputs = new SqlSessionExecutionInputQueue(sql);
    await inputs.claimNext({ sessionId: identity.sessionId, workId: work.id, workerId: "worker-a", leaseEpoch: ack.lease_epoch });

    await hooks.onEventAccepted({ ...identity, eventType: "user.interrupt" });
    // The reconciler must not replay the still-unwinding interrupted turn.
    expect(await inputs.recoverOrphanedClaims({ claimedBeforeMs: Date.now(), nowMs: Date.now(), error: "lease lost" })).toBe(0);
    // An immediate follow-up cannot acquire another owner while A is closing.
    const followup = await hooks.onEventAccepted({ ...identity, eventType: "user.message" });
    expect(followup).toMatchObject({ id: work.id, state: "stopping" });
    expect(await service.poll({ ...identity, workerId: "worker-b" })).toBeNull();
    await inputs.abort({ sessionId: identity.sessionId, seq: 1, workId: work.id, workerId: "worker-a", leaseEpoch: ack.lease_epoch, error: "user.interrupt" });
    await service.stop({ ...identity, workId: work.id, workerId: "worker-a", leaseEpoch: ack.lease_epoch, force: true });
    const next = await hooks.onEventAccepted({ ...identity, eventType: "user.message" });
    expect(next?.id).not.toBe(work.id);
    expect(next?.state).toBe("queued");
  });

  it("finalizes a graceful stop requested before the first heartbeat", async () => {
    const work = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-stopping",
    });
    const acknowledged = await service.acknowledge({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: work.id,
      workerId: "worker-a",
    });
    const stopping = await service.stop({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: work.id,
      workerId: "worker-a",
      leaseEpoch: acknowledged.lease_epoch,
      force: false,
    });
    expect(stopping.state).toBe("stopping");

    clock.advance(6_000);
    expect(await service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "worker-b",
      reclaimOlderThanMs: 5_000,
    })).toBeNull();
    const row = await sql
      .prepare(`SELECT state, stopped_at FROM environment_work_items WHERE id = ?`)
      .bind(work.id)
      .first<{ state: string; stopped_at: number | null }>();
    expect(row).toMatchObject({ state: "stopped", stopped_at: clock.nowMs() });
  });

  it("does not persist the work capability secret as plaintext", async () => {
    const work = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-secret",
    });
    const persisted = await sql
      .prepare(`SELECT secret FROM environment_work_items WHERE id = ?`)
      .bind(work.id)
      .first<{ secret: string }>();
    expect(persisted?.secret).toBe("encrypted:work-secret-1");
    expect(persisted?.secret).not.toBe("work-secret-1");
  });

  it("persists sandbox destroy work with a distinct active key", async () => {
    const run = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    const destroy = await service.enqueueSandboxDestroy({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      sandboxId: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
    });

    expect(run.id).toBe("work-1");
    expect(destroy).toMatchObject({
      id: "work-2",
      data: {
        type: "sandbox.destroy",
        id: "session-1",
        sandbox_id: "oma-session-1-g1",
      },
    });
    const rows = await sql
      .prepare(`SELECT active_key FROM environment_work_items ORDER BY created_at, id`)
      .all<{ active_key: string }>();
    expect(rows.results?.map((row) => row.active_key)).toEqual([
      "tenant-1\u0000env-1\u0000session-1",
      "tenant-1\u0000env-1\u0000session-1\u0000sandbox.destroy",
    ]);
  });

  it("polls session and sandbox destroy work independently by worker role", async () => {
    await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    await service.enqueueSandboxDestroy({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      sandboxId: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
    });

    const destroy = await service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
      workTypes: ["sandbox.destroy"],
    });
    expect(destroy?.data).toMatchObject({
      type: "sandbox.destroy",
      sandbox_id: "oma-session-1-g1",
    });

    const session = await service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "brain-worker",
      workTypes: ["session"],
    });
    expect(session?.data).toEqual({ type: "session", id: "session-1" });
  });

  it("does not return session work when polling multiple sandbox operation types", async () => {
    await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    await service.enqueueSandboxCreate({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      operationId: "op-create",
      provider: "openshell",
      generation: 1,
    });

    const sandboxWork = await service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
      workTypes: ["sandbox.create", "sandbox.destroy"],
    });

    expect(sandboxWork?.data.type).toBe("sandbox.create");
  });
});

describe("runtime capability binding upgrades", () => {
  it("accepts only the known additive filesystem capability fields", () => {
    const legacy = {
      worker_runner: "openshell",
      sandbox_provider: "opensandbox",
      sandbox_home_dir: "/sandbox",
    };
    expect(isCompatibleCapabilityAddition(legacy, {
      ...legacy,
      sandbox_work_dir: "/sandbox",
      sandbox_skills_dir: "/sandbox/.skills",
      session_outputs_mode: "unsupported",
    })).toBe(true);
  });

  it("rejects changed established runtime facts or unknown additions", () => {
    const legacy = {
      sandbox_provider: "opensandbox",
      opensandbox_image: "image-a",
    };
    expect(isCompatibleCapabilityAddition(legacy, {
      ...legacy,
      opensandbox_image: "image-b",
    })).toBe(false);
    expect(isCompatibleCapabilityAddition(legacy, {
      ...legacy,
      arbitrary_new_field: "unexpected",
    })).toBe(false);
  });
});

const testSecretCrypto = {
  encrypt: async (plaintext: string) => `encrypted:${plaintext}`,
  decrypt: async (ciphertext: string) => {
    if (!ciphertext.startsWith("encrypted:")) throw new Error("invalid test cipher");
    return ciphertext.slice("encrypted:".length);
  },
};

describe("SqlManagedSandboxLeaseStore", () => {
  it("persists serializable handles and rejects a stale CAS revision", async () => {
    const sql = new NodeSqliteTestClient();
    await ensureManagedSandboxLeaseSchema(sql);
    const store = new SqlManagedSandboxLeaseStore(sql);
    const base = {
      sessionId: "session-1",
      tenantId: "tenant-1",
      environmentId: "env-1",
      handle: {
        provider: "openshell",
        sandbox_id: "oma-session-1-g1",
        generation: 1,
      },
      checkpoint: null,
      ownerToken: "work-1",
    };

    const created = await store.save(base, null);
    expect(created?.revision).toBe(1);

    const released = await store.save({ ...base, ownerToken: null }, 1);
    expect(released?.revision).toBe(2);
    expect(await store.save({ ...base, ownerToken: "stale" }, 1)).toBeNull();
    expect((await store.get(base.sessionId))?.ownerToken).toBeNull();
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
    const r = this.db.prepare(this.text).run(...this.params as never[]);
    return {
      meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) },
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
      const out: Array<SqlRunResult<T>> = [];
      for (const statement of statements) out.push(await statement.run<T>());
      this.db.exec("COMMIT");
      return out;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }
}

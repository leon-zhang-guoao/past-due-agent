import { ensureSchema as ensureEventLogSchema, SqlEventLog } from "@open-managed-agents/event-log/sql";
import { eventsToMessages } from "@open-managed-agents/agent/runtime/history";
import { NodeSessionRouter } from "../src/lib/node-session-router";
import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { SessionStateMachine } from "@open-managed-agents/session-runtime/machine";
import { RuntimeAdapterImpl } from "@open-managed-agents/session-runtime/adapter";
import { InMemoryEventLog, InMemoryStreamRepo } from "@open-managed-agents/event-log/memory";
import type {
  SqlClient,
  SqlRunResult,
  SqlSelectResult,
  SqlStatement,
} from "@open-managed-agents/sql-client";
import type { PolledEnvironmentWork } from "@open-managed-agents/execution-plane";
import {
  ensureSessionExecutionInputSchema,
  NodeSessionExecutionRunner,
  SqlSessionExecutionInputQueue,
} from "../src/lib/node-session-execution-runner.js";
import { ensureEnvironmentWorkSchema } from "../src/lib/sql-environment-work-repo.js";

describe("NodeSessionExecutionRunner", () => {
  it("syncs attachments when a message arrives after the runtime opened", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await sql.prepare(`INSERT INTO sessions VALUES (?, ?, ?)`)
      .bind("session-1", "tenant-1", "agent-1").run();
    await ensureSessionExecutionInputSchema(sql);

    const calls: string[] = [];
    let uploaded = false;
    let mounted = false;
    const runner = new NodeSessionExecutionRunner({
      sql,
      inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async () => {
          calls.push("open");
          return {
            syncAttachments: async (event) => {
              calls.push("sync");
              expect(event.id).toBe("event-1");
              mounted = uploaded;
            },
            runUserMessage: async () => {
              calls.push("run");
              expect(mounted).toBe(true);
            },
          };
        },
        checkpoint: async () => {},
        release: async () => {},
      },
    });

    const handle = await runner.open({
      work: sessionWork(), workerId: "worker-a", signal: new AbortController().signal,
    });
    uploaded = true;
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1",
      "user.message",
      JSON.stringify({ type: "user.message", id: "event-1", content: [{ type: "text", text: "analyze attachment" }] }),
      1,
    ).run();

    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    expect(input?.type).toBe("user.message");
    await handle.runInput(input!, new AbortController().signal);
    expect(calls).toEqual(["open", "sync", "run"]);
  });

  it("claims a durable custom-tool result and resumes it through the runtime", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await sql.prepare(`INSERT INTO sessions VALUES (?, ?, ?)`)
      .bind("session-1", "tenant-1", "agent-1").run();
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1",
      "user.custom_tool_result",
      JSON.stringify({
        type: "user.custom_tool_result",
        id: "custom-result-1",
        custom_tool_use_id: "call-credit-hold",
        content: [{ type: "text", text: "Approved" }],
      }),
      1,
    ).run();
    await ensureSessionExecutionInputSchema(sql);

    const results: string[] = [];
    const runner = new NodeSessionExecutionRunner({
      sql,
      inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async () => ({
          runUserMessage: async () => {
            throw new Error("a custom result must not be treated as a user message");
          },
          runCustomToolResult: async (_agentId, event) => results.push(event.custom_tool_use_id),
        }),
        checkpoint: async () => {},
        release: async () => {},
      },
    });

    const handle = await runner.open({
      work: sessionWork(), workerId: "worker-a", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    expect(input?.type).toBe("user.custom_tool_result");
    await handle.runInput(input!, new AbortController().signal);

    expect(results).toEqual(["call-credit-hold"]);
  });

  it("claims a durable tool confirmation and resumes it through the runtime", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await sql.prepare(`INSERT INTO sessions VALUES (?, ?, ?)`)
      .bind("session-1", "tenant-1", "agent-1").run();
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1",
      "user.tool_confirmation",
      JSON.stringify({
        type: "user.tool_confirmation",
        id: "confirmation-1",
        tool_use_id: "call-1",
        result: "allow",
      }),
      1,
    ).run();
    await ensureSessionExecutionInputSchema(sql);

    const confirmations: string[] = [];
    const runner = new NodeSessionExecutionRunner({
      sql,
      inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async () => ({
          runUserMessage: async () => {
            throw new Error("a confirmation must not be treated as a user message");
          },
          runToolConfirmation: async (_agentId, event) => confirmations.push(event.tool_use_id),
        }),
        checkpoint: async () => {},
        release: async () => {},
      },
    });

    const handle = await runner.open({
      work: sessionWork(), workerId: "worker-a", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    expect(input?.type).toBe("user.tool_confirmation");
    await handle.runInput(input!, new AbortController().signal);

    expect(confirmations).toEqual(["call-1"]);
  });

  it("prepares an eval fixture only after opening the leased runtime and before its first turn", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await sql.prepare(`INSERT INTO sessions VALUES (?, ?, ?)`)
      .bind("session-1", "tenant-1", "agent-1").run();
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1",
      "user.message",
      JSON.stringify({ type: "user.message", id: "event-1", content: [{ type: "text", text: "hi" }] }),
      1,
    ).run();
    await ensureSessionExecutionInputSchema(sql);

    const calls: string[] = [];
    const runner = new NodeSessionExecutionRunner({
      sql,
      inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async ({ ownerToken }) => {
          calls.push(`open:${ownerToken}`);
          return {
            prepare: async () => calls.push("prepare"),
            runUserMessage: async (_agentId, event) => calls.push(`run:${event.id}`),
          };
        },
        checkpoint: async () => {},
        release: async () => {},
      },
    });

    const handle = await runner.open({
      work: sessionWork(), workerId: "worker-a", signal: new AbortController().signal,
    });
    await handle.prepare();
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);

    expect(calls).toEqual(["open:work-1:1:worker-a", "prepare", "run:event-1"]);
  });

  it("runs each durable user input once and checkpoints before releasing", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await sql.prepare(`INSERT INTO sessions VALUES (?, ?, ?)`)
      .bind("session-1", "tenant-1", "agent-1").run();
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1",
      "user.message",
      JSON.stringify({ type: "user.message", id: "event-1", content: [{ type: "text", text: "hi" }] }),
      1,
    ).run();
    await ensureSessionExecutionInputSchema(sql);

    const calls: string[] = [];
    const runner = new NodeSessionExecutionRunner({
      sql,
      inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async () => ({
          runUserMessage: async (_agentId, event) => calls.push(`run:${event.id}`),
        }),
        checkpoint: async () => calls.push("checkpoint"),
        release: async ({ ownerToken }) => calls.push(`release:${ownerToken}`),
      },
    });
    const assignment = sessionWork();
    const handle = await runner.open({
      work: assignment,
      workerId: "worker-a",
      signal: new AbortController().signal,
    });

    const input = await handle.nextInput({
      signal: new AbortController().signal,
      waitMs: 0,
    });
    expect(input?.id).toBe("event-1");
    await handle.runInput(input!, new AbortController().signal);
    expect(await handle.nextInput({
      signal: new AbortController().signal,
      waitMs: 0,
    })).toBeNull();
    await handle.checkpoint();
    await handle.close();

    const resumed = await runner.open({
      work: assignment,
      workerId: "worker-b",
      signal: new AbortController().signal,
    });
    expect(await resumed.nextInput({
      signal: new AbortController().signal,
      waitMs: 0,
    })).toBeNull();
    expect(calls).toEqual(["run:event-1", "checkpoint", "release:work-1:1:worker-a"]);
  });

  it("aborts the pending input when provisioning fails before it opens", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await sql.prepare(`INSERT INTO sessions VALUES (?, ?, ?)`)
      .bind("session-1", "tenant-1", "agent-1").run();
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1",
      "user.message",
      JSON.stringify({ type: "user.message", id: "event-1", content: [{ type: "text", text: "hi" }] }),
      1,
    ).run();
    await ensureSessionExecutionInputSchema(sql);

    const failures: Array<Record<string, unknown>> = [];
    const runner = new NodeSessionExecutionRunner({
      sql,
      inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async () => { throw new Error("mountMemoryStore failed"); },
        checkpoint: async () => {},
        release: async () => {},
      },
      onRunError: async (failure) => { failures.push(failure); },
    });

    const handle = await runner.open({
      work: sessionWork(), workerId: "worker-a", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);

    const row = await sql
      .prepare(`SELECT state, error FROM session_execution_inputs WHERE session_id = ? AND event_seq = ?`)
      .bind("session-1", 1)
      .first<{ state: string; error: string | null }>();
    expect(row).toEqual({ state: "aborted", error: "mountMemoryStore failed" });
    expect(failures).toHaveLength(1);
  });

  it("releases orphaned claimed inputs so a replacement work lease can retry them", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await ensureSessionExecutionInputSchema(sql);
    await ensureEnvironmentWorkSchema(sql, "sqlite");
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1",
      "user.message",
      JSON.stringify({ type: "user.message", id: "event-1", content: [{ type: "text", text: "hi" }] }),
      1,
    ).run();
    await sql.prepare(
      `INSERT INTO session_execution_inputs
        (session_id, event_seq, event_id, work_id, worker_id, lease_epoch, state, claimed_at)
       VALUES (?, ?, ?, ?, ?, ?, 'claimed', ?)`,
    ).bind("session-1", 1, "event-1", "work-old", "worker-a", 1, 100).run();
    await sql.prepare(
      `INSERT INTO environment_work_items (
        id, tenant_id, environment_id, session_id, active_key, state,
        metadata_json, secret, lease_owner, lease_epoch, created_at,
        acknowledged_at, started_at, latest_heartbeat_at, lease_expires_at,
        stop_requested_at, stopped_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      "work-old",
      "tenant-1",
      "env-1",
      "session-1",
      "tenant-1\u0000env-1\u0000session-1",
      "active",
      "{}",
      "cipher",
      "worker-a",
      2,
      1,
      2,
      2,
      2,
      10_000,
      null,
      null,
    ).run();

    const inputs = new SqlSessionExecutionInputQueue(sql);
    expect(await inputs.recoverOrphanedClaims({
      claimedBeforeMs: 200,
      nowMs: 300,
      error: "worker lease lost",
    })).toBe(1);
    const retried = await inputs.claimNext({
      sessionId: "session-1",
      workId: "work-new",
      workerId: "worker-b",
      leaseEpoch: 1,
    });

    expect(retried?.id).toBe("event-1");
    const row = await sql
      .prepare(
        `SELECT work_id, worker_id, lease_epoch, state, error
           FROM session_execution_inputs WHERE session_id = ? AND event_seq = ?`,
      )
      .bind("session-1", 1)
      .first<{ work_id: string; worker_id: string; lease_epoch: number; state: string; error: string | null }>();
    expect(row).toEqual({
      work_id: "work-new",
      worker_id: "worker-b",
      lease_epoch: 1,
      state: "claimed",
      error: null,
    });
  });

  it("reports harness failures with session context before rethrowing", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await sql.prepare(`INSERT INTO sessions VALUES (?, ?, ?)`)
      .bind("session-1", "tenant-1", "agent-1").run();
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1",
      "user.message",
      JSON.stringify({ type: "user.message", id: "event-1", content: [{ type: "text", text: "hi" }] }),
      1,
    ).run();
    await ensureSessionExecutionInputSchema(sql);

    const failures: Array<Record<string, unknown>> = [];
    const runner = new NodeSessionExecutionRunner({
      sql,
      inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async () => ({
          runUserMessage: async () => {
            throw new Error("strands failed");
          },
        }),
        checkpoint: async () => {},
        release: async () => {},
      },
      onRunError: async (failure) => {
        failures.push(failure);
      },
    });
    const handle = await runner.open({
      work: sessionWork(),
      workerId: "worker-a",
      signal: new AbortController().signal,
    });
    const input = await handle.nextInput({
      signal: new AbortController().signal,
      waitMs: 0,
    });

    await expect(
      handle.runInput(input!, new AbortController().signal),
    ).rejects.toThrow("strands failed");
    expect(failures).toEqual([{
      sessionId: "session-1",
      tenantId: "tenant-1",
      agentId: "agent-1",
      eventId: "event-1",
      error: expect.objectContaining({ message: "strands failed" }),
    }]);
  });

  it("propagates worker stop to the active harness and releases it without a failure", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL,
        status TEXT DEFAULT 'idle', turn_id TEXT, turn_started_at BIGINT, updated_at BIGINT);
      CREATE TABLE session_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
        type TEXT NOT NULL, data TEXT NOT NULL, ts BIGINT NOT NULL, model_admitted_after_seq BIGINT);
    `);
    await sql.prepare("INSERT INTO sessions (id, tenant_id, agent_id) VALUES (?, ?, ?)").bind("session-1", "tenant-1", "agent-1").run();
    await sql.prepare("INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)").bind(
      "session-1", "user.message", JSON.stringify({ type: "user.message", id: "message-1", content: [] }), 1,
    ).run();
    await ensureSessionExecutionInputSchema(sql);
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let interrupted = 0;
    let released = false;
    const failures: unknown[] = [];
    const log = new InMemoryEventLog((event) => event);
    const eventLog = Object.assign(log, { getEventsAsync: async () => log.getEvents() });
    const machine = new SessionStateMachine({
      sessionId: "session-1", tenantId: "tenant-1",
      adapter: new RuntimeAdapterImpl({
        sql, eventLog, streams: new InMemoryStreamRepo(),
        onTurnStarted: async () => { log.append({ type: "session.status_running" }); },
        onTurnEnded: async () => { log.append({ type: "session.status_idle", stop_reason: { type: "end_turn" } }); },
      }),
      sandbox: {} as never,
      loadAgent: async () => ({ id: "agent-1", name: "Agent" }) as never,
      buildTools: async () => ({}), buildModel: () => ({}) as never,
      buildHarnessContext: async (input) => input,
      buildHarness: () => ({
        run: async (ctx) => {
          const signal = (ctx as { abortSignal: AbortSignal }).abortSignal;
          markStarted();
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(Object.assign(
              new Error("user.interrupt"), { name: "AbortError" },
            )), { once: true });
          });
        },
      }),
      publish: () => {},
    });
    const runner = new NodeSessionExecutionRunner({
      sql, inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async () => ({
          runUserMessage: (agentId, event) => machine.runHarnessTurn(agentId, event),
          interrupt: () => {
            interrupted++;
            machine.interrupt();
          },
        }),
        checkpoint: async () => {},
        release: async () => { released = true; },
      },
      onRunError: async (error) => { failures.push(error); },
    });
    const stop = new AbortController();
    const handle = await runner.open({ work: sessionWork(), workerId: "worker-a", signal: stop.signal });
    const input = await handle.nextInput({ signal: stop.signal, waitMs: 0 });
    const running = handle.runInput(input!, stop.signal);
    await started;
    expect(await sql.prepare("SELECT status FROM sessions").first()).toMatchObject({ status: "running" });
    stop.abort("stop requested");
    expect(interrupted).toBe(1);
    await running;
    await handle.close();
    expect(released).toBe(true);
    expect(await sql.prepare("SELECT status, turn_id FROM sessions").first()).toMatchObject({ status: "idle", turn_id: null });
    expect(log.getEvents().map((event) => event.type)).toEqual(["session.status_running", "session.status_idle"]);
    expect(failures).toEqual([]);
    expect(await sql.prepare("SELECT state FROM session_execution_inputs").first()).toMatchObject({ state: "aborted" });
    stop.abort();
    expect(interrupted).toBe(1);
  });

  it("acknowledges an interrupted turn without reporting a harness failure", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await sql.prepare(`INSERT INTO sessions VALUES (?, ?, ?)`)
      .bind("session-1", "tenant-1", "agent-1").run();
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1",
      "user.message",
      JSON.stringify({ type: "user.message", id: "event-1", content: [{ type: "text", text: "hi" }] }),
      1,
    ).run();
    await ensureSessionExecutionInputSchema(sql);

    const failures: unknown[] = [];
    const runner = new NodeSessionExecutionRunner({
      sql,
      inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async () => ({
          runUserMessage: async () => {
            throw Object.assign(new Error("user.interrupt"), { name: "AbortError" });
          },
        }),
        checkpoint: async () => {},
        release: async () => {},
      },
      onRunError: async (failure) => { failures.push(failure); },
    });
    const handle = await runner.open({
      work: sessionWork(), workerId: "worker-a", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });

    await expect(handle.runInput(input!, new AbortController().signal)).resolves.toBeUndefined();
    expect(failures).toEqual([]);
    expect(await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 })).toBeNull();
  });

  it("aborts a non-retryable preparation failure without retrying its input", async () => {
    const sql = new NativeSqliteClient();
    await sql.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, agent_id TEXT NOT NULL
      );
      CREATE TABLE session_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        data TEXT NOT NULL,
        ts BIGINT NOT NULL, model_admitted_after_seq BIGINT
      );
    `);
    await sql.prepare(`INSERT INTO sessions VALUES (?, ?, ?)`)
      .bind("session-1", "tenant-1", "agent-1").run();
    await sql.prepare(
      `INSERT INTO session_events (session_id, type, data, ts) VALUES (?, ?, ?, ?)`,
    ).bind(
      "session-1", "user.message",
      JSON.stringify({ type: "user.message", id: "event-1", content: [{ type: "text", text: "hi" }] }),
      1,
    ).run();
    await ensureSessionExecutionInputSchema(sql);

    const failure = Object.assign(new Error("python3-venv is unavailable"), { retryable: false });
    const runner = new NodeSessionExecutionRunner({
      sql,
      inputs: new SqlSessionExecutionInputQueue(sql),
      host: {
        open: async () => { throw failure; },
        checkpoint: async () => {}, release: async () => {},
      },
    });
    const handle = await runner.open({ work: sessionWork(), workerId: "worker-a", signal: new AbortController().signal });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });

    await expect(handle.runInput(input!, new AbortController().signal)).resolves.toBeUndefined();
    expect(await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 })).toBeNull();
  });
});

function sessionWork(): PolledEnvironmentWork {
  return {
    type: "work",
    id: "work-1",
    lease_epoch: 1,
    tenant_id: "tenant-1",
    environment_id: "env-1",
    data: { type: "session", id: "session-1" },
    state: "queued",
    metadata: {},
    secret: "secret",
    created_at: new Date(0).toISOString(),
    acknowledged_at: null,
    started_at: null,
    latest_heartbeat_at: null,
    stop_requested_at: null,
    stopped_at: null,
  };
}

class NativeStatement implements SqlStatement {
  private params: unknown[] = [];
  constructor(private db: DatabaseSync, private text: string) {}
  bind(...params: unknown[]): SqlStatement {
    const next = new NativeStatement(this.db, this.text);
    next.params = params;
    return next;
  }
  async run<T = unknown>(): Promise<SqlRunResult<T>> {
    const r = this.db.prepare(this.text).run(...this.params as never[]);
    return { meta: { changes: Number(r.changes) }, success: true };
  }
  async first<T = unknown>(): Promise<T | null> {
    return (this.db.prepare(this.text).get(...this.params as never[]) ?? null) as T | null;
  }
  async all<T = unknown>(): Promise<SqlSelectResult<T>> {
    return { results: this.db.prepare(this.text).all(...this.params as never[]) as T[] };
  }
}

it("hides a follow-up until admission and resumes after a lost worker without claiming the first input again", async () => {
  const sql = new NativeSqliteClient();
  await ensureEventLogSchema(sql);
  await ensureSessionExecutionInputSchema(sql);
  await ensureEnvironmentWorkSchema(sql, "sqlite");
  await sql.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, tenant_id TEXT, agent_id TEXT, metadata TEXT)");
  const sessionId = "session-1";
  const newEventLog = (id: string) => new SqlEventLog(sql, id, () => {});
  const log = newEventLog(sessionId);
  const router = new NodeSessionRouter({
    sql, newEventLog, executeInline: false, hub: { publish() {} } as never, registry: {} as never,
  });
  const oldOwner = { sessionId, workId: "worker-before-crash", workerId: "a", leaseEpoch: 1 };
  const nextOwner = { sessionId, workId: "worker-after-crash", workerId: "b", leaseEpoch: 1 };
  const queue = new SqlSessionExecutionInputQueue(sql);
  await router.appendEvent(sessionId, { type: "user.message", id: "first", content: [{ type: "text", text: "start" }] });
  const first = await queue.claimNext(oldOwner);
  expect(first?.id).toBe("first");
  await queue.admitUserMessage({ ...oldOwner, seq: first!.payload.seq });
  await log.appendAsync({ type: "agent.tool_use", id: "A", name: "bash", input: {} });
  await log.appendAsync({ type: "agent.tool_use", id: "B", name: "bash", input: {} });
  await log.appendAsync({ type: "agent.tool_result", tool_use_id: "B", content: "result B" });
  const receipt = await router.appendEvent(sessionId, { type: "user.message", id: "next", content: [{ type: "text", text: "follow up" }] });
  expect(await receipt.matchTurnStart?.({ type: "session.status_running", seq: 1 })).toBeUndefined();
  expect((await log.getEventsAsync()).at(-1)?.id).toBe("next");
  expect((await log.getModelEventsAsync()).some((event) => event.id === "next")).toBe(false);
  expect(await queue.claimNext(nextOwner)).toBeNull();
  await log.appendAsync({ type: "agent.tool_result", tool_use_id: "A", content: "result A" });

  // The worker died after the real results landed, before completing input A.
  await queue.recoverOrphanedClaims({ claimedBeforeMs: Date.now(), nowMs: Date.now(), error: "lease lost" });
  await expect(queue.admitUserMessage({ ...oldOwner, seq: first!.payload.seq })).rejects.toThrow("Input lease lost");
  const recoveredQueue = new SqlSessionExecutionInputQueue(sql);
  const next = await recoveredQueue.claimNext(nextOwner);
  expect(next?.id).toBe("next");
  await recoveredQueue.admitUserMessage({ ...nextOwner, seq: next!.payload.seq });

  const recoveredLog = newEventLog(sessionId);
  const started = await recoveredLog.appendWithResult({ type: "session.status_running" });
  expect(await receipt.matchTurnStart?.({ type: "session.status_running", seq: started.seq! })).toBe("started");
  const projected = eventsToMessages(await recoveredLog.getModelEventsAsync());
  expect(projected.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user"]);
  expect(projected[2]?.content).toEqual([
    expect.objectContaining({ toolCallId: "B", output: { type: "text", value: "result B" } }),
    expect.objectContaining({ toolCallId: "A", output: { type: "text", value: "result A" } }),
  ]);
  expect(await sql.prepare("SELECT state FROM session_execution_inputs WHERE event_id = 'first'").first()).toEqual({ state: "aborted" });
});

it("holds ordinary messages while an approval is pending and claims the later action", async () => {
  const sql = new NativeSqliteClient();
  await ensureEventLogSchema(sql);
  await ensureSessionExecutionInputSchema(sql);
  const sessionId = "session-1";
  const log = new SqlEventLog(sql, sessionId, () => {});
  const queue = new SqlSessionExecutionInputQueue(sql);
  const owner = { sessionId, workId: "work-1", workerId: "a", leaseEpoch: 1 };
  await log.appendLifecycleBatch([
    { type: "session.requires_action", action_id: "A", action_type: "tool_confirmation", tool_use_id: "A" },
    { type: "session.status_idle", stop_reason: { type: "requires_action", action_type: "tool_confirmation", event_ids: ["A"] } },
  ]);
  expect((await log.getEventsAsync()).map((event) => event.type)).toEqual(["session.requires_action", "session.status_idle"]);
  await log.appendWithResult({ type: "user.message", id: "next", content: [] }, { deferUserMessage: true });
  expect(await queue.claimNext(owner)).toBeNull();
  await log.appendAsync({ type: "user.tool_confirmation", id: "approve", tool_use_id: "A", result: "allow" });
  const action = await queue.claimNext(owner);
  expect(action?.id).toBe("approve");
  await queue.complete({ ...owner, seq: action!.payload.seq });
  expect(await queue.claimNext(owner)).toBeNull();
  await log.appendAsync({ type: "session.status_idle", stop_reason: { type: "end_turn" } });
  expect((await queue.claimNext(owner))?.id).toBe("next");
});

class NativeSqliteClient implements SqlClient {
  private db = new DatabaseSync(":memory:");
  prepare(sql: string): SqlStatement { return new NativeStatement(this.db, sql); }
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async batch<T = unknown>(statements: SqlStatement[]): Promise<Array<SqlRunResult<T>>> {
    const out: Array<SqlRunResult<T>> = [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const statement of statements) out.push(await statement.run<T>());
      this.db.exec("COMMIT");
      return out;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

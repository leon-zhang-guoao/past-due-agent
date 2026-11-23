import type {
  PolledEnvironmentWork,
  SessionExecutionHandle,
  SessionExecutionInput,
  SessionExecutionRunner,
} from "@open-managed-agents/execution-plane";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type {
  UserCustomToolResultEvent,
  UserMessageEvent,
  UserToolConfirmationEvent,
} from "@open-managed-agents/shared";

export async function ensureSessionExecutionInputSchema(
  sql: SqlClient,
  dialect: "sqlite" | "postgres" = "sqlite",
): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS session_execution_inputs (
      session_id TEXT NOT NULL,
      event_seq BIGINT NOT NULL,
      event_id TEXT NOT NULL,
      work_id TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      lease_epoch BIGINT NOT NULL DEFAULT 0,
      state TEXT NOT NULL,
      claimed_at BIGINT NOT NULL,
      completed_at BIGINT,
      error TEXT,
      PRIMARY KEY (session_id, event_seq)
    );
    CREATE INDEX IF NOT EXISTS idx_session_execution_inputs_work
      ON session_execution_inputs (work_id, state);
    CREATE TABLE IF NOT EXISTS session_branch_execution_boundaries (
      session_id TEXT PRIMARY KEY,
      inherited_through_seq BIGINT NOT NULL
    );
  `);
  await ensureLeaseEpochColumn(sql, dialect);
}

interface ClaimedInput extends SessionExecutionInput {
  payload: {
    seq: number;
    event: UserMessageEvent | UserToolConfirmationEvent | UserCustomToolResultEvent;
  };
}

// The latest idle event is the durable approval barrier. An interrupt
// releases it. This predicate is also used by the work reconciler so it
// doesn't repeatedly provision a worker for a blocked ordinary message.
export const SESSION_INPUT_CAN_RUN = `(
  e.type <> 'user.message' OR NOT EXISTS (
    SELECT 1 FROM session_events latest
     WHERE latest.session_id = e.session_id
       AND latest.seq = (
         SELECT MAX(boundary.seq) FROM session_events boundary
          WHERE boundary.session_id = e.session_id
            AND boundary.type IN ('session.status_idle', 'user.interrupt')
       )
       AND latest.type = 'session.status_idle'
       AND latest.data LIKE '%"type":"requires_action"%'
  )
)`;

// Branches copy history for model context, but copied user inputs are not new
// work. The branch service writes this trusted boundary atomically with the
// copied event prefix; ordinary sessions have no row and retain normal behavior.
export const SESSION_INPUT_AFTER_BRANCH_BOUNDARY = `e.seq > COALESCE((
  SELECT boundary.inherited_through_seq
    FROM session_branch_execution_boundaries boundary
   WHERE boundary.session_id = e.session_id
), 0)`;

export class SqlSessionExecutionInputQueue {
  constructor(private readonly sql: SqlClient) {}

  async claimNext(input: {
    sessionId: string;
    workId: string;
    workerId: string;
    leaseEpoch: number;
  }): Promise<ClaimedInput | null> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await this.sql
        .prepare(
          `SELECT e.seq, e.data
             FROM session_events e
           WHERE e.session_id = ?
             AND e.type IN ('user.message', 'user.tool_confirmation', 'user.custom_tool_result')
             AND ${SESSION_INPUT_AFTER_BRANCH_BOUNDARY}
             AND ${SESSION_INPUT_CAN_RUN}
             AND NOT EXISTS (
               SELECT 1 FROM session_execution_inputs active
                WHERE active.session_id = e.session_id AND active.state = 'claimed'
             )
             AND NOT EXISTS (
                SELECT 1 FROM session_execution_inputs i
                 WHERE i.session_id = e.session_id AND i.event_seq = e.seq
                   AND i.state IN ('claimed', 'completed', 'aborted')
              )
            ORDER BY e.seq ASC LIMIT 1`,
        )
        .bind(input.sessionId)
        .first<{ seq: number; data: string }>();
      if (!row) return null;
      const event = JSON.parse(row.data) as UserMessageEvent | UserToolConfirmationEvent | UserCustomToolResultEvent;
      const eventId = (event as { id?: string }).id ?? `seq-${row.seq}`;
      const result = await this.sql
        .prepare(
          `INSERT INTO session_execution_inputs
            (session_id, event_seq, event_id, work_id, worker_id, lease_epoch, state, claimed_at)
           VALUES (?, ?, ?, ?, ?, ?, 'claimed', ?)
           ON CONFLICT(session_id, event_seq) DO UPDATE SET
             work_id = excluded.work_id,
             worker_id = excluded.worker_id,
             lease_epoch = excluded.lease_epoch,
             state = 'claimed',
             claimed_at = excluded.claimed_at,
             completed_at = NULL,
             error = NULL
           WHERE session_execution_inputs.state = 'released'`,
        )
        .bind(
          input.sessionId,
          row.seq,
          eventId,
          input.workId,
          input.workerId,
          input.leaseEpoch,
          Date.now(),
        )
        .run();
      if (result.meta.changes === 1) {
        return {
          id: eventId,
          type: event.type,
          payload: { seq: Number(row.seq), event },
        };
      }
    }
    return null;
  }

  async admitUserMessage(input: {
    sessionId: string; seq: number; workId: string; workerId: string; leaseEpoch: number;
  }): Promise<void> {
    const result = await this.sql.prepare(
      `UPDATE session_events
          SET model_admitted_after_seq = CASE WHEN model_admitted_after_seq = -1 THEN
            (SELECT MAX(seq) FROM session_events WHERE session_id = ?) ELSE model_admitted_after_seq END
        WHERE session_id = ? AND seq = ? AND type = 'user.message'
          AND EXISTS (
            SELECT 1 FROM session_execution_inputs i
             WHERE i.session_id = session_events.session_id AND i.event_seq = session_events.seq
               AND i.work_id = ? AND i.worker_id = ? AND i.lease_epoch = ? AND i.state = 'claimed'
          )`,
    ).bind(input.sessionId, input.sessionId, input.seq, input.workId, input.workerId, input.leaseEpoch).run();
    if (result.meta.changes !== 1) throw new Error(`Input lease lost for ${input.sessionId}:${input.seq}`);
  }

  async recoverOrphanedClaims(input: {
    claimedBeforeMs: number;
    nowMs: number;
    error: string;
  }): Promise<number> {
    const result = await this.sql
      .prepare(
        `UPDATE session_execution_inputs
            SET state = CASE WHEN EXISTS (
                  SELECT 1 FROM session_events e
                   WHERE e.session_id = session_execution_inputs.session_id
                     AND e.seq = session_execution_inputs.event_seq
                     AND e.model_admitted_after_seq >= 0
                ) THEN 'aborted' ELSE 'released' END,
                completed_at = ?, error = ?
          WHERE state = 'claimed' AND claimed_at <= ?
            AND NOT EXISTS (
              SELECT 1 FROM environment_work_items w
               WHERE w.id = session_execution_inputs.work_id
                 AND w.lease_owner = session_execution_inputs.worker_id
                 AND w.lease_epoch = session_execution_inputs.lease_epoch
                 AND w.state IN ('starting', 'active', 'stopping')
            )`,
      )
      .bind(input.nowMs, input.error, input.claimedBeforeMs)
      .run();
    return result.meta.changes;
  }

  async complete(input: {
    sessionId: string;
    seq: number;
    workId: string;
    workerId: string;
    leaseEpoch: number;
  }): Promise<void> {
    const result = await this.sql
      .prepare(
        `UPDATE session_execution_inputs
            SET state = 'completed', completed_at = ?
          WHERE session_id = ? AND event_seq = ? AND work_id = ?
            AND worker_id = ? AND lease_epoch = ? AND state = 'claimed'`,
      )
      .bind(
        Date.now(),
        input.sessionId,
        input.seq,
        input.workId,
        input.workerId,
        input.leaseEpoch,
      )
      .run();
    if (result.meta.changes !== 1) {
      throw new Error(`Input lease lost for ${input.sessionId}:${input.seq}`);
    }
  }

  async abort(input: {
    sessionId: string;
    seq: number;
    workId: string;
    workerId: string;
    leaseEpoch: number;
    error: string;
  }): Promise<void> {
    await this.sql
      .prepare(
        `UPDATE session_execution_inputs
            SET state = 'aborted', completed_at = ?, error = ?
          WHERE session_id = ? AND event_seq = ? AND work_id = ?
            AND worker_id = ? AND lease_epoch = ? AND state = 'claimed'`,
      )
      .bind(
        Date.now(),
        input.error,
        input.sessionId,
        input.seq,
        input.workId,
        input.workerId,
        input.leaseEpoch,
      )
      .run();
  }
}

export interface NodeSessionRuntime {
  /** Optional pre-turn work that must run after the work lease has opened the
   * managed sandbox and before the first user message is dispatched. */
  prepare?(): Promise<void>;
  /** Cancel the active harness when its execution work is stopped or fenced. */
  interrupt?(): void;
  /** Refresh attachments after a message arrives, since the runtime may have
   * opened before the user finished uploading them. */
  syncAttachments?(event: UserMessageEvent): Promise<void>;
  runUserMessage(agentId: string, event: UserMessageEvent, inputSeq: number, admit: () => Promise<void>): Promise<void>;
  runToolConfirmation?(agentId: string, event: UserToolConfirmationEvent, inputSeq: number): Promise<void>;
  runCustomToolResult?(agentId: string, event: UserCustomToolResultEvent, inputSeq: number): Promise<void>;
}

export interface NodeSessionRuntimeHost {
  open(input: {
    sessionId: string;
    tenantId: string;
    environmentId: string;
    ownerToken: string;
  }): Promise<NodeSessionRuntime>;
  checkpoint(input: {
    sessionId: string;
    tenantId: string;
    ownerToken: string;
  }): Promise<void>;
  release(input: {
    sessionId: string;
    tenantId: string;
    environmentId: string;
    ownerToken: string;
  }): Promise<void>;
}

export interface NodeSessionExecutionRunnerDeps {
  sql: SqlClient;
  inputs: SqlSessionExecutionInputQueue;
  host: NodeSessionRuntimeHost;
  onRunError?: (input: {
    sessionId: string;
    tenantId: string;
    agentId: string;
    eventId: string;
    error: unknown;
  }) => Promise<void>;
}

export class NodeSessionExecutionRunner implements SessionExecutionRunner {
  constructor(private readonly deps: NodeSessionExecutionRunnerDeps) {}

  async open(input: {
    work: PolledEnvironmentWork;
    workerId: string;
    signal: AbortSignal;
  }): Promise<SessionExecutionHandle> {
    if (input.signal.aborted) throw abortReason(input.signal);
    const sessionId = input.work.data.id;
    if (!input.work.tenant_id) {
      throw new Error("Embedded session work is missing tenant scope");
    }
    const row = await this.deps.sql
      .prepare(
        `SELECT tenant_id, agent_id FROM sessions
          WHERE id = ? AND tenant_id = ?`,
      )
      .bind(sessionId, input.work.tenant_id)
      .first<{ tenant_id: string; agent_id: string }>();
    if (!row) throw new Error(`Session ${sessionId} not found for work assignment`);
    const ownerToken = `${input.work.id}:${input.work.lease_epoch}:${input.workerId}`;
    let runtime: NodeSessionRuntime;
    try {
      if (input.signal.aborted) throw abortReason(input.signal);
      runtime = await this.deps.host.open({
        sessionId,
        tenantId: row.tenant_id,
        environmentId: input.work.environment_id,
        ownerToken,
      });
      if (input.signal.aborted) {
        await this.deps.host.release({
          sessionId,
          tenantId: row.tenant_id,
          environmentId: input.work.environment_id,
          ownerToken,
        }).catch(() => undefined);
        throw abortReason(input.signal);
      }
    } catch (error) {
      if (input.signal.aborted) throw abortReason(input.signal);
      // No input has been claimed yet. Re-throwing here lets the reconciler
      // enqueue the same user.message forever, so convert every pre-turn
      // preparation failure into one durable aborted input instead.
      return this.terminalPreparationHandle({
        sessionId,
        tenantId: row.tenant_id,
        agentId: row.agent_id,
        work: input.work,
        workerId: input.workerId,
        error,
      });
    }
    let released = false;
    let preparationFailure: SessionExecutionHandle | undefined;

    return {
      prepare: async () => {
        try {
          // Runtime-owned preparation can legitimately take longer than the
          // bounded acquisition phase; the worker keeps the lease renewed.
          await runtime.prepare?.();
          if (input.signal.aborted) throw abortReason(input.signal);
        } catch (error) {
          if (input.signal.aborted) throw abortReason(input.signal);
          preparationFailure = this.terminalPreparationHandle({
            sessionId,
            tenantId: row.tenant_id,
            agentId: row.agent_id,
            work: input.work,
            workerId: input.workerId,
            error,
          });
        }
      },
      nextInput: async ({ signal, waitMs }) => {
        if (preparationFailure) return preparationFailure.nextInput({ signal, waitMs });
        const claimed = await this.deps.inputs.claimNext({
          sessionId,
          workId: input.work.id,
          workerId: input.workerId,
          leaseEpoch: input.work.lease_epoch,
        });
        if (claimed || waitMs <= 0 || signal.aborted) return claimed;
        await wait(waitMs, signal);
        if (signal.aborted) return null;
        return this.deps.inputs.claimNext({
          sessionId,
          workId: input.work.id,
          workerId: input.workerId,
          leaseEpoch: input.work.lease_epoch,
        });
      },
      runInput: async (executionInput, signal) => {
        if (preparationFailure) return preparationFailure.runInput(executionInput, signal);
        const claimed = executionInput as ClaimedInput;
        const interrupt = () => runtime.interrupt?.();
        signal.addEventListener("abort", interrupt, { once: true });
        try {
          if (signal.aborted) throw abortReason(signal);
          if (claimed.payload.event.type === "user.tool_confirmation") {
            if (!runtime.runToolConfirmation) {
              throw Object.assign(
                new Error("This runtime does not support tool confirmations"),
                { retryable: false },
              );
            }
            await runtime.runToolConfirmation(row.agent_id, claimed.payload.event, claimed.payload.seq);
          } else if (claimed.payload.event.type === "user.custom_tool_result") {
            if (!runtime.runCustomToolResult) {
              throw Object.assign(
                new Error("This runtime does not support custom tool results"),
                { retryable: false },
              );
            }
            await runtime.runCustomToolResult(row.agent_id, claimed.payload.event, claimed.payload.seq);
          } else {
            await runtime.syncAttachments?.(claimed.payload.event);
            if (signal.aborted) throw abortReason(signal);
            await runtime.runUserMessage(row.agent_id, claimed.payload.event, claimed.payload.seq,
              () => this.deps.inputs.admitUserMessage({
                sessionId, seq: claimed.payload.seq, workId: input.work.id,
                workerId: input.workerId, leaseEpoch: input.work.lease_epoch,
              }));
          }
          await this.deps.inputs.complete({
            sessionId,
            seq: claimed.payload.seq,
            workId: input.work.id,
            workerId: input.workerId,
            leaseEpoch: input.work.lease_epoch,
          });
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          const interrupted = error instanceof Error && error.name === "AbortError";
          const failureAlreadyReported = Boolean(
            error && typeof error === "object" && (error as { omaFailureReported?: unknown }).omaFailureReported,
          );
          const retryable = (error as { retryable?: unknown }).retryable !== false;
          await this.deps.inputs.abort({
            sessionId,
            seq: claimed.payload.seq,
            workId: input.work.id,
            workerId: input.workerId,
            leaseEpoch: input.work.lease_epoch,
            error: errorMessage,
          });
          // The registry has already emitted the actionable preparation
          // failure.  A second generic harness error would obscure it, and
          // rethrowing would make the worker retry the same input forever.
          // A user interrupt is an expected terminal path.  The session runtime
          // has already transitioned the session back to idle, so emitting a
          // retryable harness failure here would make Stop look like an error.
          if (interrupted || !retryable || failureAlreadyReported) return;
          await this.deps.onRunError?.({
            sessionId,
            tenantId: row.tenant_id,
            agentId: row.agent_id,
            eventId: claimed.id,
            error,
          }).catch(() => undefined);
          throw error;
        } finally {
          signal.removeEventListener("abort", interrupt);
        }
      },
      checkpoint: () => preparationFailure
        ? preparationFailure.checkpoint()
        : this.deps.host.checkpoint({
            sessionId,
            tenantId: row.tenant_id,
            ownerToken,
          }),
      close: async () => {
        if (released) return;
        released = true;
        await this.deps.host.release({
          sessionId,
          tenantId: row.tenant_id,
          environmentId: input.work.environment_id,
          ownerToken,
        });
      },
    };
  }

  /**
   * Preparation can fail before a runtime exists, which is earlier than the
   * regular runInput catch.  Claim and abort the pending input exactly once so
   * the environment worker acknowledges the work instead of re-opening the
   * same broken preparation on every poll.
   */
  private terminalPreparationHandle(input: {
    sessionId: string;
    tenantId: string;
    agentId: string;
    work: PolledEnvironmentWork;
    workerId: string;
    error: unknown;
  }): SessionExecutionHandle {
    const errorMessage = input.error instanceof Error ? input.error.message : String(input.error);
    return {
      nextInput: async () => this.deps.inputs.claimNext({
        sessionId: input.sessionId,
        workId: input.work.id,
        workerId: input.workerId,
        leaseEpoch: input.work.lease_epoch,
      }),
      runInput: async (executionInput) => {
        const claimed = executionInput as ClaimedInput;
        await this.deps.inputs.abort({
          sessionId: input.sessionId,
          seq: claimed.payload.seq,
          workId: input.work.id,
          workerId: input.workerId,
          leaseEpoch: input.work.lease_epoch,
          error: errorMessage,
        });
        const failureAlreadyReported = Boolean(
          input.error && typeof input.error === "object" &&
          (input.error as { omaFailureReported?: unknown }).omaFailureReported,
        );
        if (!failureAlreadyReported) {
          await this.deps.onRunError?.({
            sessionId: input.sessionId,
            tenantId: input.tenantId,
            agentId: input.agentId,
            eventId: claimed.id,
            error: input.error,
          }).catch(() => undefined);
        }
      },
      checkpoint: async () => {},
      close: async () => {},
    };
  }
}

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  return Object.assign(new Error(String(reason ?? "session runtime opening aborted")), {
    name: "AbortError",
  });
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function ensureLeaseEpochColumn(
  sql: SqlClient,
  dialect: "sqlite" | "postgres",
): Promise<void> {
  if (dialect === "postgres") {
    await sql.exec(
      `ALTER TABLE session_execution_inputs ADD COLUMN IF NOT EXISTS lease_epoch BIGINT NOT NULL DEFAULT 0`,
    );
    return;
  }
  const info = await sql
    .prepare(`PRAGMA table_info(session_execution_inputs)`)
    .all<{ name: string }>();
  if ((info.results ?? []).some((column) => column.name === "lease_epoch")) {
    return;
  }
  await sql.exec(
    `ALTER TABLE session_execution_inputs ADD COLUMN lease_epoch BIGINT NOT NULL DEFAULT 0`,
  );
}

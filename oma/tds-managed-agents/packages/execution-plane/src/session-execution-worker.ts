import type {
  EnvironmentWork,
  EnvironmentWorkDataType,
  PolledEnvironmentWork,
  WorkHeartbeatResponse,
} from "./types.js";

export interface EnvironmentWorkClient {
  poll(input: {
    workerId: string;
    workTypes?: readonly EnvironmentWorkDataType[];
  }): Promise<PolledEnvironmentWork | null>;
  acknowledge(
    work: PolledEnvironmentWork,
    workerId: string,
  ): Promise<EnvironmentWork>;
  heartbeat(input: {
    work: PolledEnvironmentWork;
    workerId: string;
    expectedLastHeartbeat: string;
    desiredTtlSeconds: number;
  }): Promise<WorkHeartbeatResponse>;
  stop(
    work: PolledEnvironmentWork,
    workerId: string,
    force: boolean,
  ): Promise<EnvironmentWork>;
}

export interface SessionExecutionInput {
  id: string;
  type: string;
  payload: unknown;
}

export interface SessionExecutionHandle {
  /** Run potentially long preparation after the runtime has been acquired. */
  prepare?(): Promise<void>;
  nextInput(input: {
    signal: AbortSignal;
    waitMs: number;
  }): Promise<SessionExecutionInput | null>;
  runInput(input: SessionExecutionInput, signal: AbortSignal): Promise<void>;
  checkpoint(): Promise<void>;
  close(): Promise<void>;
}

export interface SessionExecutionRunner {
  open(input: {
    work: PolledEnvironmentWork;
    workerId: string;
    signal: AbortSignal;
  }): Promise<SessionExecutionHandle>;
}

export interface SessionExecutionWorkerOptions {
  client: EnvironmentWorkClient;
  runner: SessionExecutionRunner;
  workerId: string;
  maxIdleMs?: number;
  heartbeatIntervalMs?: number;
  /** Maximum time to keep an assignment while opening its runtime. */
  openTimeoutMs?: number;
  leaseTtlSeconds?: number;
  inputPollMs?: number;
  workTypes?: readonly EnvironmentWorkDataType[];
  /**
   * Best-effort lifecycle telemetry. This deliberately excludes work secrets
   * and input payloads so callers can safely forward it to structured logs.
   */
  onProgress?: (progress: SessionExecutionWorkerProgress) => void;
}

export type SessionExecutionWorkerProgress = {
  phase:
    | "assignment_acknowledged"
    | "lease_heartbeat"
    | "assignment_opened"
    | "preparation_completed"
    | "input_started"
    | "input_completed"
    | "idle_timeout"
    | "stop_requested"
    | "assignment_failed"
    | "assignment_released";
  workId: string;
  environmentId: string;
  workType: EnvironmentWorkDataType;
  sessionId?: string;
  durationMs?: number;
  inputId?: string;
  inputType?: string;
  heartbeatState?: WorkHeartbeatResponse["state"];
  ttlSeconds?: number;
  error?: { name: string; message: string };
};

export class SessionExecutionWorker {
  private readonly maxIdleMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly openTimeoutMs: number;
  private readonly leaseTtlSeconds: number;
  private readonly inputPollMs: number;

  constructor(private readonly options: SessionExecutionWorkerOptions) {
    this.maxIdleMs = Math.max(0, options.maxIdleMs ?? 60_000);
    this.heartbeatIntervalMs = Math.max(
      100,
      options.heartbeatIntervalMs ?? 15_000,
    );
    this.openTimeoutMs = Number.isFinite(options.openTimeoutMs) && (options.openTimeoutMs ?? 0) > 0
      ? Math.min(30 * 60_000, Math.max(1_000, Math.floor(options.openTimeoutMs!)))
      : 180_000;
    this.leaseTtlSeconds = Math.max(5, options.leaseTtlSeconds ?? 60);
    this.inputPollMs = Math.max(10, options.inputPollMs ?? 250);
  }

  /** Claim and run at most one session assignment. Returns false when the
   *  environment queue is empty. */
  async runOne(): Promise<boolean> {
    const work = await this.options.client.poll({
      workerId: this.options.workerId,
      workTypes: this.options.workTypes,
    });
    if (!work) return false;

    let acknowledged: EnvironmentWork;
    try {
      acknowledged = await this.options.client.acknowledge(
        work,
        this.options.workerId,
      );
    } catch (error) {
      // Poll intentionally does not reserve the row. Parallel drainers can
      // observe the same queued work; only one may acknowledge it. Losing
      // that race is normal queue contention, not a worker failure.
      if (isAcknowledgementConflict(error)) return false;
      throw error;
    }
    const claimedWork: PolledEnvironmentWork = {
      ...acknowledged,
      secret: work.secret,
    };
    this.emitProgress(claimedWork, { phase: "assignment_acknowledged" });
    let heartbeat = await this.options.client.heartbeat({
      work: claimedWork,
      workerId: this.options.workerId,
      expectedLastHeartbeat: "NO_HEARTBEAT",
      desiredTtlSeconds: this.leaseTtlSeconds,
    });
    this.emitProgress(claimedWork, {
      phase: "lease_heartbeat",
      heartbeatState: heartbeat.state,
      ttlSeconds: heartbeat.ttl_seconds,
    });
    const abort = new AbortController();
    if (heartbeat.state === "stopping" || heartbeat.state === "stopped") {
      this.emitProgress(claimedWork, {
        phase: "stop_requested",
        heartbeatState: heartbeat.state,
      });
      abort.abort("stop requested before execution");
      await this.options.client.stop(claimedWork, this.options.workerId, true);
      this.emitProgress(claimedWork, { phase: "assignment_released" });
      return true;
    }

    // The initial heartbeat starts the lease clock. Keep renewing before
    // opening the runtime because sandbox acquisition and preparation can
    // take longer than the lease TTL.
    const stopHeartbeat = new AbortController();
    let leaseFailure: unknown = null;
    const heartbeatTask = this.maintainLease(
      claimedWork,
      heartbeat,
      abort,
      stopHeartbeat.signal,
      (next) => {
        heartbeat = next;
      },
    ).catch((error) => {
      leaseFailure = error;
      abort.abort(error);
    });
    let handle: SessionExecutionHandle | undefined;
    try {
      const openStartedAt = performance.now();
      const opening = this.options.runner.open({
        work: claimedWork,
        workerId: this.options.workerId,
        signal: abort.signal,
      });
      // If opening outlives its deadline or loses the lease, the worker can
      // release its slot. A late runtime is closed when it eventually arrives.
      void opening.then((lateHandle) => {
        if (abort.signal.aborted) {
          return lateHandle.close().catch(() => undefined);
        }
      }, () => undefined);
      let openTimer: ReturnType<typeof setTimeout> | undefined;
      let abortListener: (() => void) | undefined;
      const interrupted = new Promise<never>((_resolve, reject) => {
        abortListener = () => {
          const reason = abort.signal.reason;
          reject(reason instanceof Error ? reason : new Error(String(reason ?? "runtime opening aborted")));
        };
        if (abort.signal.aborted) abortListener();
        else abort.signal.addEventListener("abort", abortListener, { once: true });
      });
      const deadline = new Promise<never>((_resolve, reject) => {
        openTimer = setTimeout(() => {
          const error = new Error(`runtime opening exceeded ${this.openTimeoutMs}ms`);
          error.name = "TimeoutError";
          abort.abort(error);
          reject(error);
        }, this.openTimeoutMs);
      });
      try {
        handle = await Promise.race([opening, interrupted, deadline]);
      } finally {
        if (openTimer) clearTimeout(openTimer);
        if (abortListener) abort.signal.removeEventListener("abort", abortListener);
      }
      this.emitProgress(claimedWork, {
        phase: "assignment_opened",
        durationMs: performance.now() - openStartedAt,
      });
      if (leaseFailure) throw leaseFailure;
      const preparationStartedAt = performance.now();
      await handle.prepare?.();
      this.emitProgress(claimedWork, {
        phase: "preparation_completed",
        durationMs: performance.now() - preparationStartedAt,
      });
      if (leaseFailure) throw leaseFailure;

      let lastActivityAt = Date.now();
      while (!abort.signal.aborted) {
        const input = await handle.nextInput({
          signal: abort.signal,
          waitMs: this.inputPollMs,
        });
        if (input) {
          this.emitProgress(claimedWork, {
            phase: "input_started",
            inputId: input.id,
            inputType: input.type,
          });
          await handle.runInput(input, abort.signal);
          this.emitProgress(claimedWork, {
            phase: "input_completed",
            inputId: input.id,
            inputType: input.type,
          });
          lastActivityAt = Date.now();
        } else if (Date.now() - lastActivityAt >= this.maxIdleMs) {
          this.emitProgress(claimedWork, { phase: "idle_timeout" });
          break;
        }
        if (leaseFailure) throw leaseFailure;
      }
      if (leaseFailure) throw leaseFailure;
      await handle.checkpoint();
    } catch (error) {
      if (abort.signal.reason === "stop requested" && !leaseFailure) return true;
      this.emitProgress(claimedWork, {
        phase: "assignment_failed",
        error: describeProgressError(error),
      });
      throw error;
    } finally {
      stopHeartbeat.abort();
      await heartbeatTask;
      abort.abort("assignment released");
      await handle?.close();
      if (handle) {
        await this.options.client.stop(claimedWork, this.options.workerId, true);
      } else {
        await this.options.client.stop(claimedWork, this.options.workerId, true)
          .catch(() => undefined);
      }
      this.emitProgress(claimedWork, { phase: "assignment_released" });
    }
    return true;
  }

  private async maintainLease(
    work: PolledEnvironmentWork,
    initial: WorkHeartbeatResponse,
    executionAbort: AbortController,
    stopSignal: AbortSignal,
    onHeartbeat: (heartbeat: WorkHeartbeatResponse) => void,
  ): Promise<void> {
    let current = initial;
    while (!stopSignal.aborted && !executionAbort.signal.aborted) {
      const elapsed = await abortableDelay(this.heartbeatIntervalMs, stopSignal);
      if (!elapsed || stopSignal.aborted || executionAbort.signal.aborted) return;
      current = await this.options.client.heartbeat({
        work,
        workerId: this.options.workerId,
        expectedLastHeartbeat: current.last_heartbeat,
        desiredTtlSeconds: this.leaseTtlSeconds,
      });
      onHeartbeat(current);
      this.emitProgress(work, {
        phase: "lease_heartbeat",
        heartbeatState: current.state,
        ttlSeconds: current.ttl_seconds,
      });
      if (current.state === "stopping" || current.state === "stopped") {
        this.emitProgress(work, {
          phase: "stop_requested",
          heartbeatState: current.state,
        });
        executionAbort.abort("stop requested");
        return;
      }
    }
  }

  private emitProgress(
    work: PolledEnvironmentWork,
    progress: Omit<SessionExecutionWorkerProgress, "workId" | "environmentId" | "workType">,
  ): void {
    try {
      this.options.onProgress?.({
        ...progress,
        workId: work.id,
        environmentId: work.environment_id,
        workType: work.data.type,
        ...(work.data.type === "session" ? { sessionId: work.data.id } : {}),
      });
    } catch {
      // Observability must never interrupt a leased assignment.
    }
  }
}

function describeProgressError(error: unknown): { name: string; message: string } {
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { name: "Error", message: String(error) };
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isAcknowledgementConflict(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "WorkConflictError" ||
    /no longer queued/.test(error.message) ||
    /\b409\b/.test(error.message);
}

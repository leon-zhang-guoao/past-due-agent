import {
  EnvironmentWorkService,
  SessionExecutionWorker,
  type EnvironmentWorkClient,
  type EnvironmentWorkDataType,
  type PolledEnvironmentWork,
  type SessionExecutionRunner,
} from "@open-managed-agents/execution-plane";

class LocalEnvironmentWorkClient implements EnvironmentWorkClient {
  constructor(
    private readonly work: EnvironmentWorkService,
    private readonly tenantId: string,
    private readonly environmentId: string,
  ) {}

  poll(input: {
    workerId: string;
    workTypes?: readonly EnvironmentWorkDataType[];
  }) {
    return this.work.poll({
      tenantId: this.tenantId,
      environmentId: this.environmentId,
      workerId: input.workerId,
      workTypes: input.workTypes,
    });
  }

  acknowledge(work: PolledEnvironmentWork, workerId: string) {
    return this.work.acknowledge({
      tenantId: this.tenantId,
      environmentId: this.environmentId,
      workId: work.id,
      workerId,
    });
  }

  heartbeat(input: {
    work: PolledEnvironmentWork;
    workerId: string;
    expectedLastHeartbeat: string;
    desiredTtlSeconds: number;
  }) {
    return this.work.heartbeat({
      tenantId: this.tenantId,
      environmentId: this.environmentId,
      workId: input.work.id,
      workerId: input.workerId,
      leaseEpoch: input.work.lease_epoch,
      expectedLastHeartbeat: input.expectedLastHeartbeat,
      desiredTtlSeconds: input.desiredTtlSeconds,
    });
  }

  stop(work: PolledEnvironmentWork, workerId: string, force: boolean) {
    return this.work.stop({
      tenantId: this.tenantId,
      environmentId: this.environmentId,
      workId: work.id,
      workerId,
      leaseEpoch: work.lease_epoch,
      force,
    });
  }
}

export interface EmbeddedSessionWorkerOptions {
  work: EnvironmentWorkService;
  runner: SessionExecutionRunner;
  runtimeAvailable?: (input: {
    tenantId: string;
    environmentId: string;
  }) => Promise<boolean>;
  /**
   * Current runtime service capacity for this environment. This is separate
   * from the configured safety ceiling: zero means leave work queued until a
   * runtime worker becomes available.
   */
  runtimeConcurrency?: (input: {
    tenantId: string;
    environmentId: string;
  }) => Promise<number>;
  runtimeRetryMs?: number;
  maxIdleMs?: number;
  openTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  /** Concurrent Session harness turns per tenant/environment. */
  concurrency?: number;
  logger?: {
    info?(message: string, context?: unknown): void;
    info?(context: Record<string, unknown>, message?: string): void;
    warn(message: string, context?: unknown): void;
    warn(context: Record<string, unknown>, message?: string): void;
  };
}

/** Same-server development adapter. Production runs the same
 * SessionExecutionWorker loop in a separate sandbox-worker deployment. */
export class EmbeddedSessionWorkerSupervisor {
  private readonly active = new Map<string, Set<Promise<void>>>();
  private readonly pendingWake = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pendingCapacityRefresh = new Set<string>();
  private workerSequence = 0;
  private readonly concurrency: number;

  constructor(private readonly options: EmbeddedSessionWorkerOptions) {
    const requestedConcurrency = options.concurrency ?? 2;
    this.concurrency = Math.max(
      1,
      Math.min(
        16,
        Number.isFinite(requestedConcurrency) ? Math.floor(requestedConcurrency) : 2,
      ),
    );
  }

  kick(input: { tenantId: string; environmentId: string }): void {
    const scope = `${input.tenantId}\u0000${input.environmentId}`;
    if (this.options.runtimeConcurrency) {
      this.refreshRuntimeCapacity(input, scope);
      return;
    }
    this.fillAvailableSlots(input, scope, this.concurrency);
  }

  private refreshRuntimeCapacity(
    input: { tenantId: string; environmentId: string },
    scope: string,
  ): void {
    if (this.pendingCapacityRefresh.has(scope)) return;
    this.pendingCapacityRefresh.add(scope);
    void this.options.runtimeConcurrency!(input)
      .then((reportedCapacity) => {
        const capacity = Math.max(
          0,
          Math.min(
            this.concurrency,
            Number.isFinite(reportedCapacity) ? Math.floor(reportedCapacity) : 0,
          ),
        );
        if (capacity === 0) {
          this.scheduleWake(input);
          return;
        }
        this.fillAvailableSlots(input, scope, capacity);
      })
      .catch((error) => {
        this.options.logger?.warn(
          { err: error, ...input },
          "embedded session worker could not resolve runtime capacity",
        );
        this.scheduleWake(input);
      })
      .finally(() => this.pendingCapacityRefresh.delete(scope));
  }

  private fillAvailableSlots(
    input: { tenantId: string; environmentId: string },
    scope: string,
    capacity: number,
  ): void {
    const active = this.active.get(scope) ?? new Set<Promise<void>>();
    this.active.set(scope, active);
    while (active.size < capacity) {
      this.startDrainer(input, scope, active);
    }
  }

  private startDrainer(
    input: { tenantId: string; environmentId: string },
    scope: string,
    active: Set<Promise<void>>,
  ): void {
    let task!: Promise<void>;
    task = (async () => {
      if (
        this.options.runtimeAvailable &&
        !(await this.options.runtimeAvailable(input))
      ) {
        this.scheduleWake(input);
        return false;
      }
      await this.drainScope(input);
      return true;
    })()
      .catch((error) => {
        this.options.logger?.warn(
          { err: error, ...input },
          "embedded session worker failed",
        );
      })
      .then(async (drained) => {
        active.delete(task);
        if (active.size === 0) this.active.delete(scope);
        if (!drained) return;
        // Close the enqueue-vs-drain race: after dropping this drainer,
        // peek once and fill an available concurrent slot if work arrived.
        const candidate = await this.options.work.poll({
          ...input,
          workerId: "embedded-probe",
          workTypes: ["session"],
        });
        if (candidate) this.kick(input);
      });
    active.add(task);
  }

  private scheduleWake(input: { tenantId: string; environmentId: string }): void {
    const scope = `${input.tenantId}\u0000${input.environmentId}`;
    if (this.pendingWake.has(scope)) return;
    const delayMs = Math.max(1_000, this.options.runtimeRetryMs ?? 5_000);
    const timer = setTimeout(() => {
      this.pendingWake.delete(scope);
      this.kick(input);
    }, delayMs);
    this.pendingWake.set(scope, timer);
  }

  private async drainScope(input: {
    tenantId: string;
    environmentId: string;
  }): Promise<void> {
    const workerId = `embedded-${process.pid}-${++this.workerSequence}`;
    const worker = new SessionExecutionWorker({
      client: new LocalEnvironmentWorkClient(
        this.options.work,
        input.tenantId,
        input.environmentId,
      ),
      runner: this.options.runner,
      workerId,
      maxIdleMs: this.options.maxIdleMs,
      openTimeoutMs: this.options.openTimeoutMs,
      heartbeatIntervalMs: this.options.heartbeatIntervalMs,
      workTypes: ["session"],
      onProgress: (progress) => {
        this.options.logger?.info?.(
          { workerId, tenantId: input.tenantId, ...progress },
          "embedded session worker progress",
        );
      },
    });
    while (await worker.runOne()) {
      // Drain every queued session assignment for this environment.
    }
  }
}

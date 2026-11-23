import type {
  SandboxExecutor,
  SandboxFactory,
  SandboxFactoryContext,
  SandboxFactoryEnv,
} from "./ports";

export type ManagedSandboxIsolation = "process" | "container" | "microvm";

export interface ManagedSandboxCapabilities {
  isolation: ManagedSandboxIsolation;
  /** The provider can reconnect to a sandbox from a serialized handle. */
  durableAttach: boolean;
  /** A checkpoint can recreate the workspace after the sandbox disappears. */
  durableCheckpoint: boolean;
  /** Network egress policy is enforced outside the guest process. */
  networkPolicy: boolean;
}

export interface ManagedSandboxHandle {
  provider: string;
  sandbox_id: string;
  /** Monotonically increases whenever a missing sandbox is recreated. */
  generation: number;
  metadata?: Record<string, string>;
}

export interface ManagedSandboxCheckpoint {
  provider: string;
  checkpoint_id: string;
  created_at: string;
  metadata?: Record<string, string>;
}

export interface ManagedSandboxConnection {
  handle: ManagedSandboxHandle;
  executor: SandboxExecutor;
}

export interface ManagedSandboxScope {
  tenantId: string;
  environmentId: string;
  sessionId: string;
}

export interface ManagedSandboxProvider {
  readonly name: string;
  readonly capabilities: ManagedSandboxCapabilities;
  /** Routing providers may accept handles owned by one of their child adapters. */
  acceptsHandle?(handle: ManagedSandboxHandle): boolean;
  create(input: ManagedSandboxScope & { generation: number }): Promise<ManagedSandboxConnection>;
  attach(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
  }): Promise<ManagedSandboxConnection>;
  health(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
  }): Promise<{ status: "healthy" | "unhealthy" | "missing"; reason?: string }>;
  checkpoint(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
    executor: SandboxExecutor;
  }): Promise<ManagedSandboxCheckpoint | null>;
  restore(input: ManagedSandboxScope & {
    checkpoint: ManagedSandboxCheckpoint;
    previousHandle: ManagedSandboxHandle;
    generation: number;
  }): Promise<ManagedSandboxConnection>;
  destroy(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
    executor?: SandboxExecutor;
  }): Promise<void>;
}

export interface ManagedSandboxLeaseRecord extends ManagedSandboxScope {
  handle: ManagedSandboxHandle;
  checkpoint: ManagedSandboxCheckpoint | null;
  /** Work id / fencing token of the worker currently allowed to mutate it. */
  ownerToken: string | null;
  revision: number;
}

export interface ManagedSandboxLeaseStore {
  get(sessionId: string): Promise<ManagedSandboxLeaseRecord | null>;
  save(
    record: Omit<ManagedSandboxLeaseRecord, "revision">,
    expectedRevision: number | null,
  ): Promise<ManagedSandboxLeaseRecord | null>;
  delete(sessionId: string, expectedRevision: number): Promise<boolean>;
}

export class ManagedSandboxFencedError extends Error {
  constructor(sessionId: string) {
    super(`sandbox lease for session ${sessionId} is fenced by a newer worker`);
    this.name = "ManagedSandboxFencedError";
  }
}

export class ManagedSandboxLeaseConflictError extends Error {
  constructor(sessionId: string) {
    super(`sandbox lease for session ${sessionId} changed concurrently`);
    this.name = "ManagedSandboxLeaseConflictError";
  }
}

export class UnsafeSandboxProviderError extends Error {
  constructor(provider: ManagedSandboxProvider) {
    super(
      `sandbox provider ${provider.name} is not production-safe: ` +
        `isolation=${provider.capabilities.isolation}, ` +
        `durableAttach=${provider.capabilities.durableAttach}`,
    );
    this.name = "UnsafeSandboxProviderError";
  }
}

/**
 * Production execution must survive worker replacement and must not execute
 * untrusted tools directly as host processes. Local development may opt out
 * by not calling this gate.
 */
export function assertProductionSandboxIsolation(provider: ManagedSandboxProvider): void {
  if (
    provider.capabilities.isolation === "process" ||
    !provider.capabilities.durableAttach
  ) {
    throw new UnsafeSandboxProviderError(provider);
  }
}

export class InMemoryManagedSandboxLeaseStore implements ManagedSandboxLeaseStore {
  private readonly records = new Map<string, ManagedSandboxLeaseRecord>();

  async get(sessionId: string): Promise<ManagedSandboxLeaseRecord | null> {
    const record = this.records.get(sessionId);
    return record ? structuredClone(record) : null;
  }

  async save(
    record: Omit<ManagedSandboxLeaseRecord, "revision">,
    expectedRevision: number | null,
  ): Promise<ManagedSandboxLeaseRecord | null> {
    const current = this.records.get(record.sessionId);
    if (expectedRevision === null ? current !== undefined : current?.revision !== expectedRevision) {
      return null;
    }
    const saved: ManagedSandboxLeaseRecord = {
      ...structuredClone(record),
      revision: (current?.revision ?? 0) + 1,
    };
    this.records.set(record.sessionId, saved);
    return structuredClone(saved);
  }

  async delete(sessionId: string, expectedRevision: number): Promise<boolean> {
    const current = this.records.get(sessionId);
    if (current?.revision !== expectedRevision) return false;
    return this.records.delete(sessionId);
  }
}

/**
 * Compatibility provider for existing SandboxFactory adapters. It supports
 * reattachment only while this process remains alive, so its capability is
 * intentionally false and the production policy gate rejects it. This keeps
 * local embedded mode useful while durable providers migrate one by one.
 */
export class FactoryManagedSandboxProvider implements ManagedSandboxProvider {
  readonly capabilities: ManagedSandboxCapabilities;
  private readonly live = new Map<string, SandboxExecutor>();

  constructor(private readonly options: {
    name: string;
    isolation: ManagedSandboxIsolation;
    factory: SandboxFactory;
    env: SandboxFactoryEnv;
    context(input: ManagedSandboxScope): SandboxFactoryContext;
  }) {
    this.capabilities = {
      isolation: options.isolation,
      durableAttach: false,
      durableCheckpoint: false,
      networkPolicy: false,
    };
  }

  get name(): string {
    return this.options.name;
  }

  async create(
    input: ManagedSandboxScope & { generation: number },
  ): Promise<ManagedSandboxConnection> {
    const id = `${this.name}:${input.sessionId}:${input.generation}`;
    const sandbox = await this.options.factory(
      this.options.context(input),
      this.options.env,
    );
    this.live.set(id, sandbox);
    return {
      handle: {
        provider: this.name,
        sandbox_id: id,
        generation: input.generation,
      },
      executor: sandbox,
    };
  }

  async attach(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
  }): Promise<ManagedSandboxConnection> {
    const sandbox = this.live.get(input.handle.sandbox_id);
    if (!sandbox) throw new Error(`sandbox ${input.handle.sandbox_id} is missing`);
    return { handle: input.handle, executor: sandbox };
  }

  async health(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
  }): Promise<{ status: "healthy" | "missing" }> {
    return {
      status: this.live.has(input.handle.sandbox_id) ? "healthy" : "missing",
    };
  }

  async checkpoint(): Promise<null> {
    return null;
  }

  async restore(input: ManagedSandboxScope & {
    generation: number;
  }): Promise<ManagedSandboxConnection> {
    return this.create(input);
  }

  async destroy(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
    executor?: SandboxExecutor;
  }): Promise<void> {
    const sandbox = input.executor ?? this.live.get(input.handle.sandbox_id);
    if (sandbox?.destroy) await sandbox.destroy();
    this.live.delete(input.handle.sandbox_id);
  }
}

export interface ManagedSandboxControllerDeps {
  provider: ManagedSandboxProvider;
  store: ManagedSandboxLeaseStore;
  logger?: { warn(message: string, context?: unknown): void };
}

/**
 * Owns the durable provider handle, while Environment Work owns scheduling.
 * Every mutating call verifies the work-id owner token so a worker whose
 * heartbeat lease expired cannot checkpoint or destroy its replacement.
 */
export class ManagedSandboxController {
  private readonly connections = new Map<string, ManagedSandboxConnection>();

  constructor(private readonly deps: ManagedSandboxControllerDeps) {}

  async acquire(input: ManagedSandboxScope & { ownerToken: string }): Promise<ManagedSandboxConnection> {
    const existing = await this.deps.store.get(input.sessionId);
    if (!existing) return this.createFirst(input);
    this.assertScope(existing, input);

    const health = await this.deps.provider.health({ ...input, handle: existing.handle });
    let connection: ManagedSandboxConnection;
    if (health.status === "healthy") {
      connection = await this.deps.provider.attach({ ...input, handle: existing.handle });
    } else if (existing.checkpoint && this.deps.provider.capabilities.durableCheckpoint) {
      connection = await this.deps.provider.restore({
        ...input,
        checkpoint: existing.checkpoint,
        previousHandle: existing.handle,
        generation: existing.handle.generation + 1,
      });
    } else {
      connection = await this.deps.provider.create({
        ...input,
        generation: existing.handle.generation + 1,
      });
    }
    this.assertProviderHandle(connection.handle);

    const saved = await this.deps.store.save(
      {
        ...input,
        handle: connection.handle,
        checkpoint: existing.checkpoint,
        ownerToken: input.ownerToken,
      },
      existing.revision,
    );
    if (!saved) {
      if (connection.handle.sandbox_id !== existing.handle.sandbox_id) {
        await this.bestEffortDestroy(input, connection);
      }
      throw new ManagedSandboxLeaseConflictError(input.sessionId);
    }
    this.connections.set(input.sessionId, connection);
    return connection;
  }

  async checkpoint(input: { sessionId: string; ownerToken: string }): Promise<ManagedSandboxCheckpoint | null> {
    const lease = await this.requireOwned(input);
    const connection = this.connections.get(input.sessionId);
    if (!connection) {
      throw new Error(`sandbox ${input.sessionId} is not attached in this worker`);
    }
    const checkpoint = await this.deps.provider.checkpoint({
      tenantId: lease.tenantId,
      environmentId: lease.environmentId,
      sessionId: lease.sessionId,
      handle: lease.handle,
      executor: connection.executor,
    });
    const saved = await this.deps.store.save(
      { ...this.withoutRevision(lease), checkpoint },
      lease.revision,
    );
    if (!saved) throw new ManagedSandboxFencedError(input.sessionId);
    return checkpoint;
  }

  async release(input: { sessionId: string; ownerToken: string }): Promise<void> {
    const lease = await this.requireOwned(input);
    const saved = await this.deps.store.save(
      { ...this.withoutRevision(lease), ownerToken: null },
      lease.revision,
    );
    if (!saved) throw new ManagedSandboxFencedError(input.sessionId);
    this.connections.delete(input.sessionId);
  }

  async destroy(input: { sessionId: string; ownerToken: string }): Promise<void> {
    const lease = await this.requireOwned(input);
    const connection = this.connections.get(input.sessionId);
    await this.deps.provider.destroy({
      tenantId: lease.tenantId,
      environmentId: lease.environmentId,
      sessionId: lease.sessionId,
      handle: lease.handle,
      executor: connection?.executor,
    });
    if (!(await this.deps.store.delete(input.sessionId, lease.revision))) {
      throw new ManagedSandboxFencedError(input.sessionId);
    }
    this.connections.delete(input.sessionId);
  }

  /**
   * Administrative teardown after the control plane has force-stopped the
   * Environment Work item. The CAS owner takeover fences a worker that is
   * still unwinding its abort path before provider destruction begins.
   */
  async destroyForControlPlane(
    input: ManagedSandboxScope & { controlToken: string },
  ): Promise<void> {
    const lease = await this.deps.store.get(input.sessionId);
    if (!lease) return;
    this.assertScope(lease, input);
    const claimed = await this.deps.store.save(
      { ...this.withoutRevision(lease), ownerToken: input.controlToken },
      lease.revision,
    );
    if (!claimed) throw new ManagedSandboxLeaseConflictError(input.sessionId);

    let connection = this.connections.get(input.sessionId);
    if (!connection) {
      const health = await this.deps.provider.health({ ...input, handle: claimed.handle });
      if (health.status === "healthy") {
        connection = await this.deps.provider.attach({ ...input, handle: claimed.handle });
      }
    }
    if (connection) {
      await this.deps.provider.destroy({
        ...input,
        handle: claimed.handle,
        executor: connection.executor,
      });
    }
    if (!(await this.deps.store.delete(input.sessionId, claimed.revision))) {
      throw new ManagedSandboxFencedError(input.sessionId);
    }
    this.connections.delete(input.sessionId);
  }

  private async createFirst(
    input: ManagedSandboxScope & { ownerToken: string },
  ): Promise<ManagedSandboxConnection> {
    const connection = await this.deps.provider.create({ ...input, generation: 1 });
    this.assertProviderHandle(connection.handle);
    const saved = await this.deps.store.save(
      { ...input, handle: connection.handle, checkpoint: null, ownerToken: input.ownerToken },
      null,
    );
    if (!saved) {
      await this.bestEffortDestroy(input, connection);
      throw new ManagedSandboxLeaseConflictError(input.sessionId);
    }
    this.connections.set(input.sessionId, connection);
    return connection;
  }

  private async requireOwned(input: {
    sessionId: string;
    ownerToken: string;
  }): Promise<ManagedSandboxLeaseRecord> {
    const lease = await this.deps.store.get(input.sessionId);
    if (!lease || lease.ownerToken !== input.ownerToken) {
      throw new ManagedSandboxFencedError(input.sessionId);
    }
    return lease;
  }

  private assertScope(record: ManagedSandboxLeaseRecord, input: ManagedSandboxScope): void {
    if (record.tenantId !== input.tenantId || record.environmentId !== input.environmentId) {
      throw new Error(`sandbox lease scope mismatch for session ${input.sessionId}`);
    }
  }

  private assertProviderHandle(handle: ManagedSandboxHandle): void {
    const accepted = this.deps.provider.acceptsHandle?.(handle) ??
      handle.provider === this.deps.provider.name;
    if (!accepted) {
      throw new Error(
        `provider ${this.deps.provider.name} returned handle for ${handle.provider}`,
      );
    }
  }

  private withoutRevision(record: ManagedSandboxLeaseRecord): Omit<ManagedSandboxLeaseRecord, "revision"> {
    const { revision: _revision, ...rest } = record;
    return rest;
  }

  private async bestEffortDestroy(
    input: ManagedSandboxScope,
    connection: ManagedSandboxConnection,
  ): Promise<void> {
    try {
      await this.deps.provider.destroy({
        ...input,
        handle: connection.handle,
        executor: connection.executor,
      });
    } catch (error) {
      this.deps.logger?.warn("failed to destroy orphaned sandbox", { error });
    }
  }
}

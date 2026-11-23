import type {
  Clock,
  EnvironmentWorkRepo,
  WorkIdGenerator,
  WorkSecretGenerator,
} from "./ports.js";
import { isEnvironmentWorkDataType, type EnvironmentWorkDataType, type EnvironmentWorkRow } from "./types.js";

export class ManualClock implements Clock {
  constructor(private value: number = 0) {}
  nowMs(): number {
    return this.value;
  }
  advance(ms: number): void {
    this.value += ms;
  }
}

export class SequentialIds implements WorkIdGenerator {
  private next = 1;
  workId(): string {
    return `work-${this.next++}`;
  }
}

export class SequentialSecrets implements WorkSecretGenerator {
  private next = 1;
  workSecret(): string {
    return `work-secret-${this.next++}`;
  }
}

export class InMemoryEnvironmentWorkRepo implements EnvironmentWorkRepo {
  private rows = new Map<string, EnvironmentWorkRow>();

  /** Test-only escape hatch for modelling work created by an older writer. */
  seed(row: EnvironmentWorkRow): void {
    this.rows.set(row.id, clone(row));
  }

  async enqueueSessionOnce(input: EnvironmentWorkRow): Promise<EnvironmentWorkRow> {
    for (const row of this.rows.values()) {
      if (
        row.tenantId === input.tenantId &&
        row.environmentId === input.environmentId &&
        row.sessionId === input.sessionId &&
        activeWorkKey(row.metadata) === activeWorkKey(input.metadata) &&
        row.state !== "stopped"
      ) {
        return clone(row);
      }
    }
    this.rows.set(input.id, clone(input));
    return clone(input);
  }

  async pollCandidate(input: {
    tenantId: string;
    environmentId: string;
    nowMs: number;
    reclaimOlderThanMs: number;
    workTypes?: readonly EnvironmentWorkDataType[];
  }): Promise<EnvironmentWorkRow | null> {
    const staleAckAt = input.nowMs - input.reclaimOlderThanMs;
    for (const row of this.rows.values()) {
      if (row.tenantId !== input.tenantId || row.environmentId !== input.environmentId) {
        continue;
      }
      if (
        row.state === "starting" &&
        row.latestHeartbeatAtMs === null &&
        row.acknowledgedAtMs !== null &&
        row.acknowledgedAtMs <= staleAckAt
      ) {
        row.state = "queued";
        row.leaseOwner = null;
        row.acknowledgedAtMs = null;
        row.startedAtMs = null;
        row.latestHeartbeatAtMs = null;
        row.leaseExpiresAtMs = null;
      } else if (
        row.state === "active" &&
        row.leaseExpiresAtMs !== null &&
        row.leaseExpiresAtMs <= input.nowMs
      ) {
        row.state = "queued";
        row.leaseOwner = null;
        row.acknowledgedAtMs = null;
        row.startedAtMs = null;
        row.latestHeartbeatAtMs = null;
        row.leaseExpiresAtMs = null;
      } else if (
        row.state === "stopping" &&
        ((row.leaseExpiresAtMs !== null && row.leaseExpiresAtMs <= input.nowMs) ||
          (row.leaseExpiresAtMs === null &&
            row.acknowledgedAtMs !== null &&
            row.acknowledgedAtMs <= staleAckAt))
      ) {
        row.state = "stopped";
        row.stoppedAtMs ??= input.nowMs;
        row.leaseExpiresAtMs = null;
      }
    }
    const candidates = [...this.rows.values()]
      .filter(
        (row) =>
          row.tenantId === input.tenantId &&
          row.environmentId === input.environmentId &&
          row.state === "queued" &&
          matchesWorkType(row.metadata, input.workTypes),
      )
      .sort((a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id));
    return candidates[0] ? clone(candidates[0]) : null;
  }

  async acknowledge(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId: string;
    nowMs: number;
  }): Promise<EnvironmentWorkRow | null> {
    const row = this.rows.get(input.workId);
    if (
      !row ||
      row.tenantId !== input.tenantId ||
      row.environmentId !== input.environmentId ||
      row.state !== "queued"
    ) {
      return null;
    }
    row.state = "starting";
    row.leaseOwner = input.workerId;
    row.leaseEpoch += 1;
    row.acknowledgedAtMs = input.nowMs;
    return clone(row);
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
    const row = this.rows.get(input.workId);
    if (
      !row ||
      row.tenantId !== input.tenantId ||
      row.environmentId !== input.environmentId ||
      row.leaseOwner !== input.workerId ||
      row.leaseEpoch !== input.leaseEpoch ||
      row.latestHeartbeatAtMs !== input.expectedLastHeartbeatMs ||
      (row.state !== "starting" &&
        row.state !== "active" &&
        row.state !== "stopping")
    ) {
      return null;
    }
    if (row.state !== "stopping") {
      row.state = "active";
      row.startedAtMs ??= input.nowMs;
      row.leaseExpiresAtMs = input.leaseExpiresAtMs;
    }
    row.latestHeartbeatAtMs = input.nowMs;
    return clone(row);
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
    const row = this.rows.get(input.workId);
    if (
      !row ||
      row.tenantId !== input.tenantId ||
      row.environmentId !== input.environmentId ||
      (input.workerId !== undefined && row.leaseOwner !== input.workerId) ||
      (input.leaseEpoch !== undefined && row.leaseEpoch !== input.leaseEpoch)
    ) {
      return null;
    }
    row.stopRequestedAtMs ??= input.nowMs;
    if (input.force || row.state === "queued" || row.state === "stopped") {
      row.state = "stopped";
      row.stoppedAtMs ??= input.nowMs;
      row.leaseExpiresAtMs = null;
    } else {
      row.state = "stopping";
    }
    return clone(row);
  }

  async stopSession(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    force: boolean;
    nowMs: number;
  }): Promise<EnvironmentWorkRow | null> {
    const rows = [...this.rows.values()].filter(
      (candidate) =>
        candidate.tenantId === input.tenantId &&
        candidate.environmentId === input.environmentId &&
        candidate.sessionId === input.sessionId &&
        activeWorkType(candidate.metadata) !== "sandbox.destroy" &&
        candidate.state !== "stopped",
    );
    const [first] = rows;
    if (!first) return null;
    for (const row of rows) {
      await this.stop({
        tenantId: input.tenantId,
        environmentId: input.environmentId,
        workId: row.id,
        force: input.force,
        nowMs: input.nowMs,
      });
    }
    return clone(first);
  }
}

function clone(row: EnvironmentWorkRow): EnvironmentWorkRow {
  return { ...row, metadata: { ...row.metadata } };
}

function activeWorkType(metadata: Record<string, string>): string {
  return metadata["oma.work.type"] ?? "session.run";
}

function activeWorkKey(metadata: Record<string, string>): string {
  const type = activeWorkType(metadata);
  const operationId = metadata["oma.operation.id"];
  return operationId ? `${type}\u0000${operationId}` : type;
}

function matchesWorkType(
  metadata: Record<string, string>,
  workTypes: readonly EnvironmentWorkDataType[] | undefined,
): boolean {
  if (!workTypes?.length) return true;
  const raw = activeWorkType(metadata);
  const type = isEnvironmentWorkDataType(raw) ? raw : "session";
  return workTypes.includes(type);
}

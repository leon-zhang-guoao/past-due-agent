import type { EnvironmentWorkDataType, EnvironmentWorkRow } from "./types.js";

export interface Clock {
  nowMs(): number;
}

export interface WorkIdGenerator {
  workId(): string;
}

export interface WorkSecretGenerator {
  workSecret(): string;
}

export interface EnvironmentWorkRepo {
  enqueueSessionOnce(input: EnvironmentWorkRow): Promise<EnvironmentWorkRow>;

  pollCandidate(input: {
    tenantId: string;
    environmentId: string;
    nowMs: number;
    reclaimOlderThanMs: number;
    workTypes?: readonly EnvironmentWorkDataType[];
  }): Promise<EnvironmentWorkRow | null>;

  acknowledge(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId: string;
    nowMs: number;
  }): Promise<EnvironmentWorkRow | null>;

  heartbeat(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId: string;
    leaseEpoch: number;
    expectedLastHeartbeatMs: number | null;
    nowMs: number;
    leaseExpiresAtMs: number;
  }): Promise<EnvironmentWorkRow | null>;

  stop(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId?: string;
    leaseEpoch?: number;
    force: boolean;
    nowMs: number;
  }): Promise<EnvironmentWorkRow | null>;

  stopSession(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    force: boolean;
    nowMs: number;
  }): Promise<EnvironmentWorkRow | null>;
}

import { randomBytes, randomUUID } from "node:crypto";
import type {
  Clock,
  EnvironmentWorkRepo,
  WorkIdGenerator,
  WorkSecretGenerator,
} from "./ports.js";
import type {
  EnvironmentWork,
  EnvironmentWorkDataType,
  EnvironmentWorkRow,
  PolledEnvironmentWork,
  WorkHeartbeatResponse,
  SandboxWriteFilesEntry,
} from "./types.js";
import { validateSandboxWriteFiles } from "./types.js";
import { validateSandboxDnsRequirement, type SandboxDnsRequirement } from "./sandbox-dns.js";

const DEFAULT_RECLAIM_MS = 5_000;
const DEFAULT_TTL_SECONDS = 60;
const MIN_TTL_SECONDS = 5;
const MAX_TTL_SECONDS = 600;

export class WorkNotFoundError extends Error {}
export class WorkConflictError extends Error {}
export class WorkPreconditionFailedError extends Error {}
export class MalformedEnvironmentWorkError extends Error {}

export interface EnvironmentWorkServiceDeps {
  repo: EnvironmentWorkRepo;
  clock?: Clock;
  ids?: WorkIdGenerator;
  secrets?: WorkSecretGenerator;
}

export class EnvironmentWorkService {
  private readonly clock: Clock;
  private readonly ids: WorkIdGenerator;
  private readonly secrets: WorkSecretGenerator;

  constructor(private readonly deps: EnvironmentWorkServiceDeps) {
    this.clock = deps.clock ?? { nowMs: () => Date.now() };
    this.ids = deps.ids ?? { workId: () => `work_${randomUUID().replaceAll("-", "")}` };
    this.secrets = deps.secrets ?? {
      workSecret: () => `wsec_${randomBytes(32).toString("base64url")}`,
    };
  }

  async enqueueSession(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    metadata?: Record<string, string>;
  }): Promise<EnvironmentWork> {
    const nowMs = this.clock.nowMs();
    const row = await this.deps.repo.enqueueSessionOnce({
      id: this.ids.workId(),
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      sessionId: input.sessionId,
      state: "queued",
      metadata: { ...(input.metadata ?? {}) },
      secret: this.secrets.workSecret(),
      leaseOwner: null,
      leaseEpoch: 0,
      createdAtMs: nowMs,
      acknowledgedAtMs: null,
      startedAtMs: null,
      latestHeartbeatAtMs: null,
      leaseExpiresAtMs: null,
      stopRequestedAtMs: null,
      stoppedAtMs: null,
    });
    return toWork(row);
  }

  async enqueueSandboxDestroy(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    operationId?: string;
    sandboxId: string;
    provider: string;
    generation: number;
    metadata?: Record<string, string>;
  }): Promise<EnvironmentWork> {
    const nowMs = this.clock.nowMs();
    const row = await this.deps.repo.enqueueSessionOnce({
      id: this.ids.workId(),
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      sessionId: input.sessionId,
      state: "queued",
      metadata: {
        ...(input.metadata ?? {}),
        "oma.work.type": "sandbox.destroy",
        ...(input.operationId ? { "oma.operation.id": input.operationId } : {}),
        "oma.sandbox.id": input.sandboxId,
        "oma.sandbox.provider": input.provider,
        "oma.sandbox.generation": String(input.generation),
      },
      secret: this.secrets.workSecret(),
      leaseOwner: null,
      leaseEpoch: 0,
      createdAtMs: nowMs,
      acknowledgedAtMs: null,
      startedAtMs: null,
      latestHeartbeatAtMs: null,
      leaseExpiresAtMs: null,
      stopRequestedAtMs: null,
      stoppedAtMs: null,
    });
    return toWork(row);
  }

  async enqueueSandboxCreate(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    operationId: string;
    provider: string;
    generation: number;
    metadata?: Record<string, string>;
  }): Promise<EnvironmentWork> {
    return this.enqueueSandboxOperation({
      ...input,
      workType: "sandbox.create",
      metadata: {
        ...(input.metadata ?? {}),
        "oma.sandbox.provider": input.provider,
        "oma.sandbox.generation": String(input.generation),
      },
    });
  }

  async enqueueSandboxDnsCheck(input: {
    tenantId: string; environmentId: string; sessionId: string;
    operationId: string; generation: number; requirement: SandboxDnsRequirement;
    verifyOnly: boolean;
    sandboxId?: string;
  }): Promise<EnvironmentWork> {
    validateSandboxDnsRequirement(input.requirement);
    return this.enqueueSandboxOperation({
      ...input,
      workType: "sandbox.dns_check",
      metadata: {
        "oma.sandbox.provider": "opensandbox",
        "oma.sandbox.generation": String(input.generation),
        "oma.sandbox.dns_requirement": JSON.stringify(input.requirement),
        "oma.sandbox.dns_verify_only": String(input.verifyOnly),
        "oma.sandbox.dns_expires_at": String(this.clock.nowMs() + 120_000),
        ...(input.sandboxId ? { "oma.sandbox.id": input.sandboxId } : {}),
      },
    });
  }

  async enqueueSandboxExec(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    operationId: string;
    sandboxId: string;
    provider: string;
    generation: number;
    command: string;
    timeoutMs?: number;
    metadata?: Record<string, string>;
  }): Promise<EnvironmentWork> {
    return this.enqueueSandboxOperation({
      ...input,
      workType: "sandbox.exec",
      metadata: {
        ...(input.metadata ?? {}),
        "oma.sandbox.id": input.sandboxId,
        "oma.sandbox.provider": input.provider,
        "oma.sandbox.generation": String(input.generation),
        "oma.sandbox.command": input.command,
        ...(input.timeoutMs !== undefined
          ? { "oma.sandbox.timeout_ms": String(input.timeoutMs) }
          : {}),
      },
    });
  }

  async enqueueSandboxReadFile(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    operationId: string;
    sandboxId: string;
    provider: string;
    generation: number;
    path: string;
    metadata?: Record<string, string>;
  }): Promise<EnvironmentWork> {
    return this.enqueueSandboxOperation({
      ...input,
      workType: "sandbox.read_file",
      metadata: {
        ...(input.metadata ?? {}),
        "oma.sandbox.id": input.sandboxId,
        "oma.sandbox.provider": input.provider,
        "oma.sandbox.generation": String(input.generation),
        "oma.sandbox.path": input.path,
      },
    });
  }

  async enqueueSandboxCollectOutput(input: {
    tenantId: string; environmentId: string; sessionId: string; operationId: string;
    sandboxId: string; provider: string; generation: number; relativePath: string; maxBytes?: number;
    workspace?: boolean; fingerprint?: string; collectionId?: string; bundlePlan?: string;
  }): Promise<EnvironmentWork> {
    return this.enqueueSandboxOperation({
      ...input,
      workType: "sandbox.collect_output",
      metadata: {
        "oma.sandbox.id": input.sandboxId,
        "oma.sandbox.provider": input.provider,
        "oma.sandbox.generation": String(input.generation),
        "oma.sandbox.relative_path": input.relativePath,
        ...(input.workspace ? { "oma.output.scope": "workspace" } : {}),
        ...(input.bundlePlan ? { "oma.output.bundle": input.bundlePlan } : {}),
        ...(input.collectionId ? { "oma.output.collection_id": input.collectionId } : {}),
        ...(input.fingerprint ? { "oma.output.fingerprint": input.fingerprint } : {}),
        ...(input.maxBytes === undefined ? {} : { "oma.output.max_bytes": String(input.maxBytes) }),
      },
    });
  }

  async enqueueSandboxWriteFile(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    operationId: string;
    sandboxId: string;
    provider: string;
    generation: number;
    path: string;
    contentBase64: string;
    metadata?: Record<string, string>;
  }): Promise<EnvironmentWork> {
    return this.enqueueSandboxOperation({
      ...input,
      workType: "sandbox.write_file",
      metadata: {
        ...(input.metadata ?? {}),
        "oma.sandbox.id": input.sandboxId,
        "oma.sandbox.provider": input.provider,
        "oma.sandbox.generation": String(input.generation),
        "oma.sandbox.path": input.path,
        "oma.sandbox.content_base64": input.contentBase64,
      },
    });
  }

  async enqueueSandboxWriteFiles(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    operationId: string;
    sandboxId: string;
    provider: string;
    generation: number;
    files: readonly SandboxWriteFilesEntry[];
    metadata?: Record<string, string>;
  }): Promise<EnvironmentWork> {
    validateSandboxWriteFiles(input.files);
    return this.enqueueSandboxOperation({
      ...input,
      workType: "sandbox.write_files",
      metadata: {
        ...(input.metadata ?? {}),
        "oma.sandbox.id": input.sandboxId,
        "oma.sandbox.provider": input.provider,
        "oma.sandbox.generation": String(input.generation),
        "oma.sandbox.files": JSON.stringify(input.files),
      },
    });
  }

  async poll(input: {
    tenantId: string;
    environmentId: string;
    workerId: string;
    reclaimOlderThanMs?: number;
    workTypes?: readonly EnvironmentWorkDataType[];
  }): Promise<PolledEnvironmentWork | null> {
    while (true) {
      const row = await this.deps.repo.pollCandidate({
        tenantId: input.tenantId,
        environmentId: input.environmentId,
        nowMs: this.clock.nowMs(),
        reclaimOlderThanMs: Math.max(
          0,
          input.reclaimOlderThanMs ?? DEFAULT_RECLAIM_MS,
        ),
        workTypes: input.workTypes,
      });
      if (!row) return null;

      try {
        return { ...toWork(row), secret: row.secret };
      } catch (error) {
        if (!(error instanceof MalformedEnvironmentWorkError)) throw error;

        // A malformed row can never be processed successfully. Leaving it
        // queued makes every worker poll select it again and repeatedly fail.
        await this.deps.repo.stop({
          tenantId: input.tenantId,
          environmentId: input.environmentId,
          workId: row.id,
          force: true,
          nowMs: this.clock.nowMs(),
        });
      }
    }
  }

  private async enqueueSandboxOperation(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    operationId: string;
    workType: Exclude<
      EnvironmentWorkDataType,
      "session" | "sandbox.destroy"
    >;
    metadata: Record<string, string>;
  }): Promise<EnvironmentWork> {
    const nowMs = this.clock.nowMs();
    const row = await this.deps.repo.enqueueSessionOnce({
      id: this.ids.workId(),
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      sessionId: input.sessionId,
      state: "queued",
      metadata: {
        ...input.metadata,
        "oma.work.type": input.workType,
        "oma.operation.id": input.operationId,
      },
      secret: this.secrets.workSecret(),
      leaseOwner: null,
      leaseEpoch: 0,
      createdAtMs: nowMs,
      acknowledgedAtMs: null,
      startedAtMs: null,
      latestHeartbeatAtMs: null,
      leaseExpiresAtMs: null,
      stopRequestedAtMs: null,
      stoppedAtMs: null,
    });
    return toWork(row);
  }

  async acknowledge(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId: string;
  }): Promise<EnvironmentWork> {
    const row = await this.deps.repo.acknowledge({
      ...input,
      nowMs: this.clock.nowMs(),
    });
    if (!row) {
      throw new WorkConflictError(
        `Work ${input.workId} is no longer queued for ${input.workerId}`,
      );
    }
    return toWork(row);
  }

  async heartbeat(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId: string;
    leaseEpoch: number;
    expectedLastHeartbeat: string;
    desiredTtlSeconds?: number;
  }): Promise<WorkHeartbeatResponse> {
    const expectedLastHeartbeatMs = parseExpectedHeartbeat(
      input.expectedLastHeartbeat,
    );
    const ttlSeconds = clampTtl(input.desiredTtlSeconds);
    const nowMs = this.clock.nowMs();
    const row = await this.deps.repo.heartbeat({
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      workId: input.workId,
      workerId: input.workerId,
      leaseEpoch: input.leaseEpoch,
      expectedLastHeartbeatMs,
      nowMs,
      leaseExpiresAtMs: nowMs + ttlSeconds * 1_000,
    });
    if (!row) {
      throw new WorkPreconditionFailedError(
        `Lease precondition failed for work ${input.workId}`,
      );
    }
    return {
      type: "work_heartbeat",
      last_heartbeat: toIso(row.latestHeartbeatAtMs)!,
      lease_extended: row.state === "active",
      state: row.state,
      ttl_seconds: ttlSeconds,
    };
  }

  async stop(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    workerId?: string;
    leaseEpoch?: number;
    force?: boolean;
  }): Promise<EnvironmentWork> {
    if (input.workerId !== undefined && input.leaseEpoch === undefined) {
      throw new WorkPreconditionFailedError(
        "leaseEpoch is required when stopping as a worker lease owner",
      );
    }
    const row = await this.deps.repo.stop({
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      workId: input.workId,
      workerId: input.workerId,
      leaseEpoch: input.leaseEpoch,
      force: input.force ?? false,
      nowMs: this.clock.nowMs(),
    });
    if (!row) throw new WorkNotFoundError(`Work ${input.workId} not found`);
    return toWork(row);
  }

  async stopSession(input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    force?: boolean;
  }): Promise<EnvironmentWork | null> {
    const row = await this.deps.repo.stopSession({
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      sessionId: input.sessionId,
      force: input.force ?? false,
      nowMs: this.clock.nowMs(),
    });
    return row ? toWork(row) : null;
  }
}

function clampTtl(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_TTL_SECONDS;
  return Math.max(MIN_TTL_SECONDS, Math.min(MAX_TTL_SECONDS, Math.floor(value)));
}

function parseExpectedHeartbeat(value: string): number | null {
  if (value === "NO_HEARTBEAT") return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new WorkPreconditionFailedError(
      "expected_last_heartbeat must be NO_HEARTBEAT or an RFC 3339 timestamp",
    );
  }
  return parsed;
}

function toIso(value: number | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

export function toWork(row: EnvironmentWorkRow): EnvironmentWork {
  const workType = row.metadata["oma.work.type"];
  const data = parseWorkData(row, workType);
  return {
    type: "work",
    id: row.id,
    lease_epoch: row.leaseEpoch,
    tenant_id: row.tenantId,
    environment_id: row.environmentId,
    data,
    state: row.state,
    metadata: { ...row.metadata },
    created_at: toIso(row.createdAtMs)!,
    acknowledged_at: toIso(row.acknowledgedAtMs),
    started_at: toIso(row.startedAtMs),
    latest_heartbeat_at: toIso(row.latestHeartbeatAtMs),
    stop_requested_at: toIso(row.stopRequestedAtMs),
    stopped_at: toIso(row.stoppedAtMs),
  };
}

function parseWorkData(row: EnvironmentWorkRow, workType: string | undefined): EnvironmentWork["data"] {
  if (workType === "sandbox.destroy") {
    return {
      type: "sandbox.destroy",
      id: row.sessionId,
      operation_id: row.metadata["oma.operation.id"],
      sandbox_id: requiredMetadata(row, "oma.sandbox.id"),
      provider: requiredMetadata(row, "oma.sandbox.provider"),
      generation: parsePositiveIntMetadata(row, "oma.sandbox.generation"),
    };
  }
  if (workType === "sandbox.dns_check") {
    let requirement: unknown;
    try {
      const raw = requiredMetadata(row, "oma.sandbox.dns_requirement");
      if (raw.length > 4096) throw new Error("DNS requirement too large");
      requirement = JSON.parse(raw);
      validateSandboxDnsRequirement(requirement);
    } catch {
      throw new MalformedEnvironmentWorkError(`work ${row.id} has invalid DNS requirement metadata`);
    }
    const verifyOnly = requiredMetadata(row, "oma.sandbox.dns_verify_only");
    if (verifyOnly !== "true" && verifyOnly !== "false") throw new MalformedEnvironmentWorkError("Invalid DNS check purpose");
    return {
      type: "sandbox.dns_check", id: row.sessionId,
      operation_id: requiredMetadata(row, "oma.operation.id"),
      provider: requiredMetadata(row, "oma.sandbox.provider"),
      generation: parsePositiveIntMetadata(row, "oma.sandbox.generation"),
      requirement, verify_only: verifyOnly === "true",
      expires_at: parsePositiveIntMetadata(row, "oma.sandbox.dns_expires_at"),
      ...(row.metadata["oma.sandbox.id"] ? { sandbox_id: row.metadata["oma.sandbox.id"] } : {}),
    };
  }
  if (workType === "sandbox.create") {
    return {
      type: "sandbox.create",
      id: row.sessionId,
      operation_id: requiredMetadata(row, "oma.operation.id"),
      provider: requiredMetadata(row, "oma.sandbox.provider"),
      generation: parsePositiveIntMetadata(row, "oma.sandbox.generation"),
    };
  }
  if (workType === "sandbox.exec") {
    return {
      type: "sandbox.exec",
      id: row.sessionId,
      operation_id: requiredMetadata(row, "oma.operation.id"),
      sandbox_id: requiredMetadata(row, "oma.sandbox.id"),
      provider: requiredMetadata(row, "oma.sandbox.provider"),
      generation: parsePositiveIntMetadata(row, "oma.sandbox.generation"),
      command: requiredMetadata(row, "oma.sandbox.command"),
      timeout_ms: optionalPositiveIntMetadata(row, "oma.sandbox.timeout_ms"),
    };
  }
  if (workType === "sandbox.read_file") {
    return {
      type: "sandbox.read_file",
      id: row.sessionId,
      operation_id: requiredMetadata(row, "oma.operation.id"),
      sandbox_id: requiredMetadata(row, "oma.sandbox.id"),
      provider: requiredMetadata(row, "oma.sandbox.provider"),
      generation: parsePositiveIntMetadata(row, "oma.sandbox.generation"),
      path: requiredMetadata(row, "oma.sandbox.path"),
    };
  }
  if (workType === "sandbox.collect_output") {
    return {
      type: "sandbox.collect_output",
      id: row.sessionId,
      operation_id: requiredMetadata(row, "oma.operation.id"),
      sandbox_id: requiredMetadata(row, "oma.sandbox.id"),
      provider: requiredMetadata(row, "oma.sandbox.provider"),
      generation: parsePositiveIntMetadata(row, "oma.sandbox.generation"),
      relative_path: requiredMetadata(row, "oma.sandbox.relative_path"),
    };
  }
  if (workType === "sandbox.write_files") {
    let files: unknown;
    try {
      files = JSON.parse(requiredMetadata(row, "oma.sandbox.files"));
      validateSandboxWriteFiles(files);
    } catch {
      throw new MalformedEnvironmentWorkError(`work ${row.id} has invalid file batch metadata`);
    }
    return {
      type: "sandbox.write_files",
      id: row.sessionId,
      operation_id: requiredMetadata(row, "oma.operation.id"),
      sandbox_id: requiredMetadata(row, "oma.sandbox.id"),
      provider: requiredMetadata(row, "oma.sandbox.provider"),
      generation: parsePositiveIntMetadata(row, "oma.sandbox.generation"),
      files,
    };
  }
  if (workType === "sandbox.write_file") {
    return {
      type: "sandbox.write_file",
      id: row.sessionId,
      operation_id: requiredMetadata(row, "oma.operation.id"),
      sandbox_id: requiredMetadata(row, "oma.sandbox.id"),
      provider: requiredMetadata(row, "oma.sandbox.provider"),
      generation: parsePositiveIntMetadata(row, "oma.sandbox.generation"),
      path: requiredMetadata(row, "oma.sandbox.path"),
      // Empty files encode to an empty Base64 string. This is present and
      // valid work metadata, unlike the absent key.
      content_base64: requiredMetadata(row, "oma.sandbox.content_base64", {
        allowEmpty: true,
      }),
    };
  }
  return { type: "session", id: row.sessionId };
}

function requiredMetadata(
  row: EnvironmentWorkRow,
  key: string,
  options: { allowEmpty?: boolean } = {},
): string {
  const value = row.metadata[key];
  if (value === undefined || value === null || (!options.allowEmpty && value === "")) {
    throw new MalformedEnvironmentWorkError(
      `work ${row.id} is missing metadata ${key}`,
    );
  }
  return value;
}

function parsePositiveIntMetadata(row: EnvironmentWorkRow, key: string): number {
  const parsed = Number.parseInt(requiredMetadata(row, key), 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new MalformedEnvironmentWorkError(
      `work ${row.id} has invalid metadata ${key}`,
    );
  }
  return parsed;
}

function optionalPositiveIntMetadata(
  row: EnvironmentWorkRow,
  key: string,
): number | undefined {
  if (row.metadata[key] === undefined) return undefined;
  return parsePositiveIntMetadata(row, key);
}

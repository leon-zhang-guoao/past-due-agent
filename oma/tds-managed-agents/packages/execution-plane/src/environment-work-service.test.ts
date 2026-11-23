import { describe, expect, it } from "vitest";
import {
  EnvironmentWorkService,
  WorkPreconditionFailedError,
} from "./environment-work-service.js";
import { parseEnvironmentWorkDataTypes, validateSandboxWriteFiles, SANDBOX_WRITE_BATCH_MAX_BYTES, SANDBOX_WRITE_BATCH_MAX_FILES } from "./types.js";
import {
  InMemoryEnvironmentWorkRepo,
  ManualClock,
  SequentialIds,
  SequentialSecrets,
} from "./test-fakes.js";

function fixture() {
  const clock = new ManualClock(Date.parse("2026-07-10T00:00:00.000Z"));
  const repo = new InMemoryEnvironmentWorkRepo();
  const service = new EnvironmentWorkService({
    repo,
    clock,
    ids: new SequentialIds(),
    secrets: new SequentialSecrets(),
  });
  return { service, clock, repo };
}

describe("EnvironmentWorkService", () => {
  it("delivers binary and empty batch entries only to batch-capable workers", async () => {
    const { service } = fixture();
    const files = [{ path: "/sandbox/a.bin", content_base64: "AP8B" }, { path: "/sandbox/empty", content_base64: "" }];
    await service.enqueueSandboxWriteFiles({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-1",
      operationId: "batch-1", sandboxId: "sb-1", provider: "opensandbox", generation: 2, files,
    });
    await expect(service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "old", workTypes: ["sandbox.write_file"] })).resolves.toBeNull();
    await expect(service.poll({ tenantId: "tenant-1", environmentId: "env-1", workerId: "new", workTypes: ["sandbox.write_files"] })).resolves.toMatchObject({
      data: { type: "sandbox.write_files", sandbox_id: "sb-1", generation: 2, operation_id: "batch-1", files },
    });
  });

  it("rejects malformed, duplicate, oversized and over-count batches before enqueue", () => {
    expect(() => validateSandboxWriteFiles([])).toThrow();
    expect(() => validateSandboxWriteFiles([{ path: "/a", content_base64: "not base64" }])).toThrow();
    expect(() => validateSandboxWriteFiles([{ path: "/a", content_base64: "" }, { path: "/a", content_base64: "" }])).toThrow();
    expect(() => validateSandboxWriteFiles(Array.from({ length: SANDBOX_WRITE_BATCH_MAX_FILES + 1 }, (_, i) => ({ path: `/${i}`, content_base64: "" })))).toThrow();
    expect(() => validateSandboxWriteFiles([{ path: "/large", content_base64: Buffer.alloc(SANDBOX_WRITE_BATCH_MAX_BYTES + 1).toString("base64") }])).toThrow();
    expect(() => validateSandboxWriteFiles([{ path: "/max", content_base64: Buffer.alloc(SANDBOX_WRITE_BATCH_MAX_BYTES).toString("base64") }])).not.toThrow();
  });

  it("parses environment work type filters without accepting unknown values", () => {
    expect(parseEnvironmentWorkDataTypes(undefined)).toBeUndefined();
    expect(parseEnvironmentWorkDataTypes("")).toBeUndefined();
    expect(parseEnvironmentWorkDataTypes("session,sandbox.destroy,session")).toEqual([
      "session",
      "sandbox.destroy",
    ]);
    expect(parseEnvironmentWorkDataTypes("nope")).toBeNull();
  });

  it("fences a session work lease with conditional heartbeats", async () => {
    const { service, clock } = fixture();
    const queued = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      metadata: { pool: "general" },
    });

    expect(queued.state).toBe("queued");

    const polled = await service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "worker-a",
    });
    expect(polled).toMatchObject({
      id: "work-1",
      lease_epoch: 0,
      state: "queued",
      data: { type: "session", id: "session-1" },
      secret: "work-secret-1",
    });

    const acknowledged = await service.acknowledge({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: queued.id,
      workerId: "worker-a",
    });
    expect(acknowledged.state).toBe("starting");
    expect(acknowledged.lease_epoch).toBe(1);

    clock.advance(1_000);
    const first = await service.heartbeat({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: queued.id,
      workerId: "worker-a",
      leaseEpoch: acknowledged.lease_epoch,
      expectedLastHeartbeat: "NO_HEARTBEAT",
      desiredTtlSeconds: 30,
    });
    expect(first).toEqual({
      type: "work_heartbeat",
      last_heartbeat: "2026-07-10T00:00:01.000Z",
      lease_extended: true,
      state: "active",
      ttl_seconds: 30,
    });

    clock.advance(1_000);
    await expect(
      service.heartbeat({
        tenantId: "tenant-1",
        environmentId: "env-1",
        workId: queued.id,
        workerId: "worker-b",
        leaseEpoch: acknowledged.lease_epoch,
        expectedLastHeartbeat: "NO_HEARTBEAT",
        desiredTtlSeconds: 30,
      }),
    ).rejects.toBeInstanceOf(WorkPreconditionFailedError);
  });

  it("signals graceful stop to the lease owner and fences writes after force stop", async () => {
    const { service, clock } = fixture();
    const queued = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    await service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "worker-a",
    });
    const acknowledged = await service.acknowledge({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: queued.id,
      workerId: "worker-a",
    });
    clock.advance(1_000);
    const active = await service.heartbeat({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: queued.id,
      workerId: "worker-a",
      leaseEpoch: acknowledged.lease_epoch,
      expectedLastHeartbeat: "NO_HEARTBEAT",
      desiredTtlSeconds: 30,
    });

    clock.advance(1_000);
    const stopping = await service.stop({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: queued.id,
      force: false,
    });
    expect(stopping.state).toBe("stopping");

    clock.advance(1_000);
    const signal = await service.heartbeat({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: queued.id,
      workerId: "worker-a",
      leaseEpoch: acknowledged.lease_epoch,
      expectedLastHeartbeat: active.last_heartbeat,
      desiredTtlSeconds: 30,
    });
    expect(signal).toMatchObject({
      state: "stopping",
      lease_extended: false,
    });

    const stopped = await service.stop({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: queued.id,
      workerId: "worker-a",
      leaseEpoch: acknowledged.lease_epoch,
      force: true,
    });
    expect(stopped.state).toBe("stopped");

    await expect(
      service.heartbeat({
        tenantId: "tenant-1",
        environmentId: "env-1",
        workId: queued.id,
        workerId: "worker-a",
        leaseEpoch: acknowledged.lease_epoch,
        expectedLastHeartbeat: signal.last_heartbeat,
      }),
    ).rejects.toBeInstanceOf(WorkPreconditionFailedError);
  });

  it("stops an active session assignment before creating its next assignment", async () => {
    const { service } = fixture();
    const first = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });

    const stopped = await service.stopSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      force: true,
    });
    expect(stopped?.state).toBe("stopped");

    const next = await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    expect(next.id).toBe("work-2");
    expect(next.id).not.toBe(first.id);
  });

  it("stops every non-destroy assignment for a deleted session", async () => {
    const { service } = fixture();
    await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    await service.enqueueSandboxExec({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      operationId: "exec-1",
      sandboxId: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
      command: "echo stale",
    });
    const destroy = await service.enqueueSandboxDestroy({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      sandboxId: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
    });

    await service.stopSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      force: true,
    });

    const next = await service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
    });
    expect(next?.id).toBe(destroy.id);
    expect(next?.data.type).toBe("sandbox.destroy");
  });

  it("queues sandbox destroy work independently from session run work", async () => {
    const { service } = fixture();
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
    const destroyAgain = await service.enqueueSandboxDestroy({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      sandboxId: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
    });

    expect(run.data).toEqual({ type: "session", id: "session-1" });
    expect(destroy).toMatchObject({
      id: "work-2",
      data: {
        type: "sandbox.destroy",
        id: "session-1",
        sandbox_id: "oma-session-1-g1",
        provider: "openshell",
        generation: 1,
      },
    });
    expect(destroyAgain.id).toBe(destroy.id);
  });

  it("polls only the requested work type when worker roles are split", async () => {
    const { service } = fixture();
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

  it("queues sandbox operation work with operation-specific active keys", async () => {
    const { service } = fixture();
    const first = await service.enqueueSandboxExec({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      operationId: "op-1",
      sandboxId: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
      command: "echo one",
    });
    const second = await service.enqueueSandboxExec({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      operationId: "op-2",
      sandboxId: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
      command: "echo two",
    });

    expect(first.id).toBe("work-1");
    expect(second.id).toBe("work-2");
    expect(first.data).toMatchObject({
      type: "sandbox.exec",
      operation_id: "op-1",
      command: "echo one",
    });
  });

  it.each(["sandbox.exec", "sandbox.dns_check"])("quarantines malformed %s work instead of repeatedly failing polls", async (workType) => {
    const { service, repo, clock } = fixture();
    repo.seed({
      id: "legacy-malformed-work",
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      state: "queued",
      metadata: {
        "oma.work.type": workType,
        "oma.operation.id": "op-legacy",
        "oma.sandbox.id": "oma-session-1-g1",
        "oma.sandbox.provider": "openshell",
        "oma.sandbox.generation": "1",
        "oma.sandbox.dns_requirement": "{invalid-json",
      },
      secret: "legacy-secret",
      leaseOwner: null,
      leaseEpoch: 0,
      createdAtMs: clock.nowMs(),
      acknowledgedAtMs: null,
      startedAtMs: null,
      latestHeartbeatAtMs: null,
      leaseExpiresAtMs: null,
      stopRequestedAtMs: null,
      stoppedAtMs: null,
    });
    await service.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-2",
    });

    const healthy = await service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "worker-a",
    });
    expect(healthy).toMatchObject({
      data: { type: "session", id: "session-2" },
    });
    await service.acknowledge({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: healthy!.id,
      workerId: "worker-a",
    });
    await expect(
      service.poll({
        tenantId: "tenant-1",
        environmentId: "env-1",
        workerId: "worker-a",
      }),
    ).resolves.toBeNull();
  });

  it("preserves an empty file payload in sandbox write work", async () => {
    const { service } = fixture();
    await service.enqueueSandboxWriteFile({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      operationId: "write-empty",
      sandboxId: "oma-session-1-g1",
      provider: "opensandbox",
      generation: 1,
      path: "/sandbox/.oma/memory/store/attachment-summary.md",
      contentBase64: "",
    });

    await expect(service.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
      workTypes: ["sandbox.write_file"],
    })).resolves.toMatchObject({
      data: {
        type: "sandbox.write_file",
        path: "/sandbox/.oma/memory/store/attachment-summary.md",
        content_base64: "",
      },
    });
  });
});

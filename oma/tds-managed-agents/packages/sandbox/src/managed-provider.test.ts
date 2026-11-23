import { describe, expect, it } from "vitest";
import type { SandboxExecutor } from "./ports";
import {
  InMemoryManagedSandboxLeaseStore,
  ManagedSandboxController,
  UnsafeSandboxProviderError,
  assertProductionSandboxIsolation,
  type ManagedSandboxCheckpoint,
  type ManagedSandboxConnection,
  type ManagedSandboxHandle,
  type ManagedSandboxProvider,
} from "./managed-provider";

const executor = (): SandboxExecutor => ({
  exec: async () => "ok",
  readFile: async () => "",
  writeFile: async (path) => path,
});

class FakeManagedProvider implements ManagedSandboxProvider {
  readonly name = "fake-isolated";
  readonly capabilities = {
    isolation: "microvm" as const,
    durableAttach: true,
    durableCheckpoint: true,
    networkPolicy: true,
  };
  readonly calls: string[] = [];
  healthStatus: "healthy" | "missing" | "unhealthy" = "healthy";
  private next = 1;

  async create(): Promise<ManagedSandboxConnection> {
    this.calls.push("create");
    return this.connection(`box-${this.next++}`, 1);
  }

  async attach(input: { handle: ManagedSandboxHandle }): Promise<ManagedSandboxConnection> {
    this.calls.push(`attach:${input.handle.sandbox_id}`);
    return { handle: input.handle, executor: executor() };
  }

  async health(): Promise<{ status: "healthy" | "missing" | "unhealthy" }> {
    this.calls.push("health");
    return { status: this.healthStatus };
  }

  async checkpoint(input: {
    handle: ManagedSandboxHandle;
  }): Promise<ManagedSandboxCheckpoint> {
    this.calls.push(`checkpoint:${input.handle.sandbox_id}`);
    return {
      provider: this.name,
      checkpoint_id: `cp-${input.handle.sandbox_id}`,
      created_at: "2026-07-11T00:00:00.000Z",
    };
  }

  async restore(input: {
    checkpoint: ManagedSandboxCheckpoint;
    generation: number;
  }): Promise<ManagedSandboxConnection> {
    this.calls.push(`restore:${input.checkpoint.checkpoint_id}`);
    return this.connection(`box-${this.next++}`, input.generation);
  }

  async destroy(input: { handle: ManagedSandboxHandle }): Promise<void> {
    this.calls.push(`destroy:${input.handle.sandbox_id}`);
  }

  private connection(id: string, generation: number): ManagedSandboxConnection {
    return {
      handle: { provider: this.name, sandbox_id: id, generation },
      executor: executor(),
    };
  }
}

const input = {
  tenantId: "tenant-1",
  environmentId: "env-1",
  sessionId: "session-1",
};

describe("ManagedSandboxController", () => {
  it("attaches the same sandbox after a worker restart", async () => {
    const provider = new FakeManagedProvider();
    const store = new InMemoryManagedSandboxLeaseStore();

    const firstWorker = new ManagedSandboxController({ provider, store });
    const first = await firstWorker.acquire({ ...input, ownerToken: "work-1" });
    await firstWorker.release({ sessionId: input.sessionId, ownerToken: "work-1" });

    const restartedWorker = new ManagedSandboxController({ provider, store });
    const attached = await restartedWorker.acquire({ ...input, ownerToken: "work-2" });

    expect(attached.handle).toEqual(first.handle);
    expect(provider.calls).toEqual(["create", "health", "attach:box-1"]);
  });

  it("restores a checkpoint with a higher generation when the sandbox is gone", async () => {
    const provider = new FakeManagedProvider();
    const store = new InMemoryManagedSandboxLeaseStore();
    const controller = new ManagedSandboxController({ provider, store });

    await controller.acquire({ ...input, ownerToken: "work-1" });
    await controller.checkpoint({ sessionId: input.sessionId, ownerToken: "work-1" });
    await controller.release({ sessionId: input.sessionId, ownerToken: "work-1" });
    provider.healthStatus = "missing";

    const restored = await controller.acquire({ ...input, ownerToken: "work-2" });

    expect(restored.handle.generation).toBe(2);
    expect(provider.calls).toContain("restore:cp-box-1");
  });

  it("fences stale workers from checkpointing or destroying the active sandbox", async () => {
    const provider = new FakeManagedProvider();
    const controller = new ManagedSandboxController({
      provider,
      store: new InMemoryManagedSandboxLeaseStore(),
    });
    await controller.acquire({ ...input, ownerToken: "work-current" });

    await expect(
      controller.checkpoint({ sessionId: input.sessionId, ownerToken: "work-stale" }),
    ).rejects.toThrow("fenced");
    await expect(
      controller.destroy({ sessionId: input.sessionId, ownerToken: "work-stale" }),
    ).rejects.toThrow("fenced");
  });

  it("lets the control plane fence and destroy a released sandbox", async () => {
    const provider = new FakeManagedProvider();
    const store = new InMemoryManagedSandboxLeaseStore();
    const controller = new ManagedSandboxController({ provider, store });
    await controller.acquire({ ...input, ownerToken: "work-1" });
    await controller.release({ sessionId: input.sessionId, ownerToken: "work-1" });

    await controller.destroyForControlPlane({
      ...input,
      controlToken: "delete-session-1",
    });

    expect(provider.calls).toContain("destroy:box-1");
    expect(await store.get(input.sessionId)).toBeNull();
  });
});

describe("production sandbox policy", () => {
  it("rejects a process-local or non-reattachable provider", () => {
    const unsafe = new FakeManagedProvider();
    Object.assign(unsafe.capabilities, {
      isolation: "process",
      durableAttach: false,
    });

    expect(() => assertProductionSandboxIsolation(unsafe)).toThrow(
      UnsafeSandboxProviderError,
    );
  });
});

import { describe, expect, it, vi } from "vitest";
import { EnvironmentWorkService } from "@open-managed-agents/execution-plane";
import {
  InMemoryEnvironmentWorkRepo,
  SequentialIds,
  SequentialSecrets,
} from "@open-managed-agents/execution-plane/test-fakes";
import { EmbeddedSessionWorkerSupervisor } from "../src/lib/embedded-session-worker.js";

describe("EmbeddedSessionWorkerSupervisor", () => {
  it("aborts stalled runtime opening at the configured deadline", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    await work.enqueueSession({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-timeout",
    });
    let openingSignal: AbortSignal | undefined;
    const warn = vi.fn();
    const supervisor = new EmbeddedSessionWorkerSupervisor({
      work,
      concurrency: 1,
      openTimeoutMs: 1_000,
      runner: {
        open(input) {
          openingSignal = input.signal;
          return new Promise(() => {});
        },
      },
      logger: { warn },
    });

    supervisor.kick({ tenantId: "tenant-1", environmentId: "env-1" });
    await vi.waitFor(() => expect(openingSignal?.aborted).toBe(true), { timeout: 2_000 });
    expect(openingSignal?.reason).toMatchObject({
      name: "TimeoutError",
      message: "runtime opening exceeded 1000ms",
    });
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
  });

  it("starts independent sessions in the same environment concurrently", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    await work.enqueueSession({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-a",
    });
    await work.enqueueSession({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-b",
    });
    const opened: string[] = [];
    const holdFirstTurn = new Promise<void>(() => {});
    const supervisor = new EmbeddedSessionWorkerSupervisor({
      work,
      runner: {
        async open(input) {
          opened.push(input.work.data.id);
          let delivered = false;
          return {
            nextInput: async () => {
              if (delivered) return null;
              delivered = true;
              return { id: input.work.id, type: "session", payload: null };
            },
            runInput: async () => holdFirstTurn,
            checkpoint: async () => {},
            close: async () => {},
          };
        },
      },
    });

    supervisor.kick({ tenantId: "tenant-1", environmentId: "env-1" });

    await vi.waitFor(() => expect(opened).toHaveLength(2), { timeout: 100 });
  });

  it("does not claim session work until the environment runtime is registered", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    await work.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    let opened = 0;
    const supervisor = new EmbeddedSessionWorkerSupervisor({
      work,
      runner: {
        async open() {
          opened++;
          throw new Error("Environment env-1 is waiting for its first sandbox worker to register a runtime");
        },
      },
      runtimeAvailable: async () => false,
    });

    supervisor.kick({ tenantId: "tenant-1", environmentId: "env-1" });
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(opened).toBe(0);
  });

  it("limits new session turns to the currently online runtime slots", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    await work.enqueueSession({ tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-a" });
    await work.enqueueSession({ tenantId: "tenant-1", environmentId: "env-1", sessionId: "session-b" });
    let onlineSlots = 1;
    const opened: string[] = [];
    const hold = new Promise<void>(() => {});
    const supervisor = new EmbeddedSessionWorkerSupervisor({
      work,
      concurrency: 4,
      runtimeConcurrency: async () => onlineSlots,
      runner: {
        async open(input) {
          opened.push(input.work.data.id);
          let delivered = false;
          return {
            nextInput: async () => {
              if (delivered) return null;
              delivered = true;
              return { id: input.work.id, type: "session", payload: null };
            },
            runInput: async () => hold,
            checkpoint: async () => {},
            close: async () => {},
          };
        },
      },
    });

    supervisor.kick({ tenantId: "tenant-1", environmentId: "env-1" });
    await vi.waitFor(() => expect(opened).toHaveLength(1), { timeout: 100 });

    onlineSlots = 2;
    supervisor.kick({ tenantId: "tenant-1", environmentId: "env-1" });
    await vi.waitFor(() => expect(opened).toHaveLength(2), { timeout: 100 });
  });
});

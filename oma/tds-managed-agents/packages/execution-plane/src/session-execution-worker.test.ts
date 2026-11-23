import { describe, expect, it } from "vitest";
import type {
  EnvironmentWork,
  PolledEnvironmentWork,
  WorkHeartbeatResponse,
} from "./types.js";
import {
  SessionExecutionWorker,
  type EnvironmentWorkClient,
  type SessionExecutionHandle,
  type SessionExecutionRunner,
  type SessionExecutionWorkerProgress,
} from "./session-execution-worker.js";

const work: PolledEnvironmentWork = {
  type: "work",
  id: "work-1",
  lease_epoch: 0,
  tenant_id: "tenant-1",
  environment_id: "env-1",
  data: { type: "session", id: "session-1" },
  state: "queued",
  metadata: {},
  secret: "work-secret-1",
  created_at: "2026-07-10T00:00:00.000Z",
  acknowledged_at: null,
  started_at: null,
  latest_heartbeat_at: null,
  stop_requested_at: null,
  stopped_at: null,
};

describe("SessionExecutionWorker", () => {
  it("owns one session through input execution, checkpoint, and release", async () => {
    const calls: string[] = [];
    const progress: SessionExecutionWorkerProgress[] = [];
    let inputPending = true;
    const client: EnvironmentWorkClient = {
      poll: async (input) => {
        calls.push("poll");
        expect(input.workTypes).toEqual(["session"]);
        return work;
      },
      acknowledge: async () => {
        calls.push("ack");
        return { ...work, lease_epoch: 1, state: "starting", secret: undefined } as EnvironmentWork;
      },
      heartbeat: async ({ work: heartbeatWork }) => {
        expect(heartbeatWork.lease_epoch).toBe(1);
        calls.push("heartbeat");
        return activeHeartbeat();
      },
      stop: async (stopWork, _workerId, force) => {
        expect(stopWork.lease_epoch).toBe(1);
        calls.push(`stop:${force}`);
        return { ...work, state: "stopped" };
      },
    };
    const handle: SessionExecutionHandle = {
      prepare: async () => {
        calls.push("prepare");
        await new Promise((resolve) => setTimeout(resolve, 10));
      },
      nextInput: async () => {
        calls.push("next");
        if (!inputPending) return null;
        inputPending = false;
        return { id: "event-1", type: "user.message", payload: { text: "hi" } };
      },
      runInput: async () => {
        calls.push("run");
      },
      checkpoint: async () => {
        calls.push("checkpoint");
      },
      close: async () => {
        calls.push("close");
      },
    };
    const runner: SessionExecutionRunner = {
      open: async () => {
        calls.push("open");
        return handle;
      },
    };
    const worker = new SessionExecutionWorker({
      client,
      runner,
      workerId: "worker-a",
      maxIdleMs: 0,
      heartbeatIntervalMs: 60_000,
      workTypes: ["session"],
      onProgress: (event) => progress.push(event),
    });

    expect(await worker.runOne()).toBe(true);
    expect(calls).toEqual([
      "poll",
      "ack",
      "heartbeat",
      "open",
      "prepare",
      "next",
      "run",
      "next",
      "checkpoint",
      "close",
      "stop:true",
    ]);
    expect(progress.map((event) => event.phase)).toEqual([
      "assignment_acknowledged",
      "lease_heartbeat",
      "assignment_opened",
      "preparation_completed",
      "input_started",
      "input_completed",
      "idle_timeout",
      "assignment_released",
    ]);
    expect(progress.every((event) => (
      event.workId === "work-1" &&
      event.environmentId === "env-1" &&
      event.workType === "session" &&
      event.sessionId === "session-1"
    ))).toBe(true);
    expect(progress.find((event) => event.phase === "assignment_opened")?.durationMs).toBeGreaterThanOrEqual(0);
    expect(progress.find((event) => event.phase === "preparation_completed")?.durationMs).toBeGreaterThanOrEqual(8);
  });

  it("waits for a session turn to finish before reading the next queued input", async () => {
    const calls: string[] = [];
    let nextCall = 0;
    let finishFirst!: () => void;
    const firstFinished = new Promise<void>((resolve) => { finishFirst = resolve; });
    const client: EnvironmentWorkClient = {
      poll: async () => work,
      acknowledge: async () => ({ ...work, lease_epoch: 1, state: "starting" }),
      heartbeat: async () => activeHeartbeat(),
      stop: async () => ({ ...work, state: "stopped" }),
    };
    const runner: SessionExecutionRunner = {
      open: async () => ({
        nextInput: async () => {
          calls.push(`next:${nextCall}`);
          if (nextCall === 0) {
            nextCall++;
            return { id: "event-1", type: "user.message", payload: {} };
          }
          if (nextCall === 1) {
            nextCall++;
            return { id: "event-2", type: "user.message", payload: {} };
          }
          return null;
        },
        runInput: async (input) => {
          calls.push(`run:start:${input.id}`);
          if (input.id === "event-1") await firstFinished;
          calls.push(`run:end:${input.id}`);
        },
        checkpoint: async () => {},
        close: async () => {},
      }),
    };
    const worker = new SessionExecutionWorker({
      client, runner, workerId: "worker-a", maxIdleMs: 0, heartbeatIntervalMs: 60_000,
    });

    const running = worker.runOne();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["next:0", "run:start:event-1"]);

    finishFirst();
    await running;
    expect(calls).toEqual([
      "next:0", "run:start:event-1", "run:end:event-1",
      "next:1", "run:start:event-2", "run:end:event-2", "next:2",
    ]);
  });

  it("stops an acknowledged assignment when opening it fails", async () => {
    const calls: string[] = [];
    const client: EnvironmentWorkClient = {
      poll: async () => work,
      acknowledge: async () => ({ ...work, lease_epoch: 1, state: "starting" }),
      heartbeat: async () => activeHeartbeat(),
      stop: async () => { calls.push("stop"); return { ...work, state: "stopped" }; },
    };
    const worker = new SessionExecutionWorker({
      client,
      runner: { open: async () => { throw new Error("sandbox mount failed"); } },
      workerId: "worker-a",
    });

    await expect(worker.runOne()).rejects.toThrow("sandbox mount failed");
    expect(calls).toEqual(["stop"]);
  });

  it("does not allow a progress observer failure to interrupt execution", async () => {
    const client: EnvironmentWorkClient = {
      poll: async () => work,
      acknowledge: async () => ({ ...work, lease_epoch: 1, state: "starting" }),
      heartbeat: async () => activeHeartbeat(),
      stop: async () => ({ ...work, state: "stopped" }),
    };
    const worker = new SessionExecutionWorker({
      client,
      runner: { open: async () => ({
        nextInput: async () => null,
        runInput: async () => {},
        checkpoint: async () => {},
        close: async () => {},
      }) },
      workerId: "worker-a",
      maxIdleMs: 0,
      onProgress: () => { throw new Error("log sink unavailable"); },
    });

    await expect(worker.runOne()).resolves.toBe(true);
  });

  it("heartbeats during a long input and aborts it when stop is requested", async () => {
    let heartbeatCount = 0;
    const heartbeatLeaseEpochs: number[] = [];
    let inputPending = true;
    let observedAbort = false;
    const client: EnvironmentWorkClient = {
      poll: async () => work,
      acknowledge: async () => ({ ...work, lease_epoch: 1, state: "starting" }),
      heartbeat: async ({ work: heartbeatWork }) => {
        heartbeatLeaseEpochs.push(heartbeatWork.lease_epoch);
        heartbeatCount++;
        return heartbeatCount === 1
          ? activeHeartbeat()
          : { ...activeHeartbeat(), state: "stopping", lease_extended: false };
      },
      stop: async () => ({ ...work, state: "stopped" }),
    };
    const runner: SessionExecutionRunner = {
      open: async () => ({
        nextInput: async () => {
          if (!inputPending) return null;
          inputPending = false;
          return { id: "event-1", type: "user.message", payload: {} };
        },
        runInput: async (_input, signal) => {
          if (signal.aborted) return;
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => {
              observedAbort = true;
              resolve();
            }, { once: true });
          });
        },
        checkpoint: async () => {},
        close: async () => {},
      }),
    };
    const worker = new SessionExecutionWorker({
      client,
      runner,
      workerId: "worker-a",
      maxIdleMs: 0,
      heartbeatIntervalMs: 100,
    });

    const result = await Promise.race([
      worker.runOne().then(() => "completed"),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 500)),
    ]);
    expect(result).toBe("completed");
    expect(observedAbort).toBe(true);
    expect(heartbeatCount).toBeGreaterThanOrEqual(2);
    expect(heartbeatLeaseEpochs).toEqual([1, 1]);
  });
});

function activeHeartbeat(): WorkHeartbeatResponse {
  return {
    type: "work_heartbeat",
    last_heartbeat: "2026-07-10T00:00:01.000Z",
    lease_extended: true,
    state: "active",
    ttl_seconds: 60,
  };
}

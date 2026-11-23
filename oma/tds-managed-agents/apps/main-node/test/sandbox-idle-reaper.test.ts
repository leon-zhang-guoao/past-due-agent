import { describe, expect, it } from "vitest";
import { SandboxIdleReaper } from "../src/lib/sandbox-idle-reaper.js";

describe("SandboxIdleReaper", () => {
  it("releases immediately and delays sandbox destruction", async () => {
    const calls: string[] = [];
    let scheduled: (() => void) | null = null;
    const reaper = new SandboxIdleReaper({
      graceMs: 300_000,
      release: async ({ sessionId }) => calls.push(`release:${sessionId}`),
      destroy: async ({ sessionId }) => calls.push(`destroy:${sessionId}`),
      setTimer: (callback) => {
        scheduled = callback;
        return "timer-1";
      },
      clearTimer: () => calls.push("clear"),
    });

    await reaper.releaseAfterTurn({
      sessionId: "sess-1",
      tenantId: "tenant-1",
      environmentId: "env-1",
      ownerToken: "owner-1",
    });

    expect(calls).toEqual(["release:sess-1"]);
    expect(scheduled).not.toBeNull();
    scheduled!();
    await Promise.resolve();
    expect(calls).toEqual(["release:sess-1", "destroy:sess-1"]);
  });

  it("cancels pending idle destruction when the session becomes active again", async () => {
    const calls: string[] = [];
    const reaper = new SandboxIdleReaper({
      graceMs: 300_000,
      release: async ({ sessionId }) => calls.push(`release:${sessionId}`),
      destroy: async ({ sessionId }) => calls.push(`destroy:${sessionId}`),
      setTimer: () => "timer-1",
      clearTimer: (timer) => calls.push(`clear:${String(timer)}`),
    });

    await reaper.releaseAfterTurn({
      sessionId: "sess-1",
      tenantId: "tenant-1",
      environmentId: "env-1",
      ownerToken: "owner-1",
    });
    reaper.cancel("sess-1");

    expect(calls).toEqual(["release:sess-1", "clear:timer-1"]);
  });

  it("supports zero grace for immediate destroy", async () => {
    const calls: string[] = [];
    const reaper = new SandboxIdleReaper({
      graceMs: 0,
      release: async ({ sessionId }) => calls.push(`release:${sessionId}`),
      destroy: async ({ sessionId }) => calls.push(`destroy:${sessionId}`),
      setTimer: () => {
        throw new Error("timer should not be scheduled");
      },
    });

    await reaper.releaseAfterTurn({
      sessionId: "sess-1",
      tenantId: "tenant-1",
      environmentId: "env-1",
      ownerToken: "owner-1",
    });

    expect(calls).toEqual(["release:sess-1", "destroy:sess-1"]);
  });
});

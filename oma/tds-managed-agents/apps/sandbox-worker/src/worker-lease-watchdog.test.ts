import { describe, expect, it, vi } from "vitest";
import {
  WorkerLeaseWatchdog,
  resolveWorkWatchdogStallMs,
} from "./worker-lease-watchdog.js";

describe("WorkerLeaseWatchdog", () => {
  it("flags a claimed work that stops reporting progress", () => {
    let now = 1_000;
    const onStalled = vi.fn();
    const watchdog = new WorkerLeaseWatchdog({
      stallMs: 100,
      now: () => now,
      onStalled,
    });
    watchdog.observe("worker-1", {
      phase: "assignment_acknowledged",
      workId: "work-1",
    });

    now = 1_100;
    watchdog.check();

    expect(onStalled).toHaveBeenCalledWith({
      workerId: "worker-1", workId: "work-1", stalledForMs: 100,
    });
  });

  it("clears a released work so idle workers are never restarted", () => {
    let now = 1_000;
    const onStalled = vi.fn();
    const watchdog = new WorkerLeaseWatchdog({ stallMs: 100, now: () => now, onStalled });
    watchdog.observe("worker-1", { phase: "assignment_acknowledged", workId: "work-1" });
    watchdog.observe("worker-1", { phase: "assignment_released", workId: "work-1" });
    now = 2_000;
    watchdog.check();
    expect(onStalled).not.toHaveBeenCalled();
  });
});

describe("resolveWorkWatchdogStallMs", () => {
  it("defaults safely and supports explicit disable", () => {
    expect(resolveWorkWatchdogStallMs(undefined)).toBe(120_000);
    expect(resolveWorkWatchdogStallMs("0")).toBe(0);
    expect(resolveWorkWatchdogStallMs("bad")).toBe(120_000);
  });
});

import { describe, expect, it, vi } from "vitest";
import { resolveWorkConcurrency, runWorkerSlot } from "./worker-slots.js";

describe("resolveWorkConcurrency", () => {
  it("defaults to two isolated slots and clamps unsafe values", () => {
    expect(resolveWorkConcurrency(undefined)).toBe(2);
    expect(resolveWorkConcurrency("0")).toBe(1);
    expect(resolveWorkConcurrency("20")).toBe(16);
    expect(resolveWorkConcurrency("not-a-number")).toBe(2);
  });
});

describe("runWorkerSlot", () => {
  it("continues after one assignment failure", async () => {
    const shutdown = new AbortController();
    const runOne = vi.fn()
      .mockRejectedValueOnce(new Error("temporary failure"))
      .mockImplementationOnce(async () => {
        shutdown.abort();
        return true;
      });
    const onFailure = vi.fn();

    await runWorkerSlot({
      worker: { runOne },
      workerId: "worker-1",
      shutdown: shutdown.signal,
      idleDelayMs: 1,
      failureDelayMs: 1,
      onFailure,
    });

    expect(runOne).toHaveBeenCalledTimes(2);
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({
      workerId: "worker-1",
    }));
  });
});

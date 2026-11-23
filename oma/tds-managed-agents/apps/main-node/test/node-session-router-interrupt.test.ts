import { describe, expect, it, vi } from "vitest";
import { NodeSessionRouter } from "../src/lib/node-session-router.js";

describe("NodeSessionRouter interrupt", () => {
  it("persists the interrupt and signals the in-process Quick Start harness", async () => {
    const interrupt = vi.fn();
    const stored = [{
      type: "user.interrupt",
      seq: 7,
      ts: 1,
    }];
    const appendWithResult = vi.fn().mockResolvedValue({ duplicate: false });
    const publish = vi.fn();
    const router = new NodeSessionRouter({
      sql: {} as never,
      hub: { publish } as never,
      registry: { interrupt } as never,
      newEventLog: () => ({
        appendWithResult,
        getEventsAsync: async () => stored,
      }) as never,
    });

    const result = await router.appendEvent("sess-1", {
      type: "user.interrupt",
    } as never);

    expect(result).toEqual({
      status: 202,
      body: '{"accepted":true,"interrupted":true}',
    });
    expect(appendWithResult).toHaveBeenCalledWith({ type: "user.interrupt" });
    expect(publish).toHaveBeenCalledWith("sess-1", stored[0]);
    expect(interrupt).toHaveBeenCalledWith("sess-1");
  });

  it("does not signal a harness again for a duplicate interrupt", async () => {
    const interrupt = vi.fn();
    const router = new NodeSessionRouter({
      sql: {} as never,
      hub: {} as never,
      registry: { interrupt } as never,
      newEventLog: () => ({
        appendWithResult: async () => ({ duplicate: true }),
      }) as never,
    });

    await expect(router.appendEvent("sess-1", {
      type: "user.interrupt",
    } as never)).resolves.toMatchObject({ duplicate: true });
    expect(interrupt).not.toHaveBeenCalled();
  });
});

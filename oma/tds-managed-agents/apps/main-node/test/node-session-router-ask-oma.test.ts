import { describe, expect, it, vi } from "vitest";
import { NodeSessionRouter } from "../src/lib/node-session-router.js";

describe("NodeSessionRouter Ask OMA execution", () => {
  it.each([
    ["diagnostic", "agent_internal_ask_oma_diagnostic", { internal: true, ask_oma_diagnostic: true }],
    ["read", "agent_internal_ask_oma_read", { internal: true, ask_oma_read: "explain" }],
    ["inspection", "agent_internal_ask_oma_inspect", { internal: true, ask_oma_read: "inspect" }],
  ])("does not run Ask OMA %s inline when sessions use async execution", async (_name, agentId, metadata) => {
    const runHarnessTurn = vi.fn().mockResolvedValue(undefined);
    const events: unknown[] = [];
    const getOrCreate = vi.fn(async () => ({ machine: { runHarnessTurn } }));
    const router = new NodeSessionRouter({
      executeInline: false,
      sql: {
        prepare: () => ({
          bind: () => ({ first: async () => ({ tenant_id: "tenant_a", agent_id: agentId, metadata: JSON.stringify(metadata) }) }),
        }),
      } as never,
      newEventLog: () => ({ appendWithResult: async (event: unknown) => { events.push(event); return { duplicate: false }; }, getEventsAsync: async () => events }),
      hub: { publish: vi.fn() },
      registry: { getOrCreate, interrupt: vi.fn() },
    } as never);

    await router.appendEvent("sess_internal", { type: "user.message", content: [{ type: "text", text: "run" }] });

    expect(getOrCreate).not.toHaveBeenCalled();
    expect(runHarnessTurn).not.toHaveBeenCalled();
  });

  it("preserves inline execution only when legacy execution is explicitly enabled", async () => {
    const runHarnessTurn = vi.fn().mockResolvedValue(undefined);
    const events: unknown[] = [];
    const router = new NodeSessionRouter({
      executeInline: true,
      sql: {
        prepare: () => ({
          bind: () => ({ first: async () => ({ tenant_id: "tenant_a", agent_id: "agent_a", metadata: null }) }),
        }),
      } as never,
      newEventLog: () => ({ appendWithResult: async (event: unknown) => { events.push(event); return { duplicate: false }; }, getEventsAsync: async () => events }),
      hub: { publish: vi.fn() },
      registry: { getOrCreate: async () => ({ machine: { runHarnessTurn } }), interrupt: vi.fn() },
    } as never);

    await router.appendEvent("sess_legacy", { type: "user.message", content: [{ type: "text", text: "run" }] });
    await vi.waitFor(() => expect(runHarnessTurn).toHaveBeenCalledOnce());
  });
});

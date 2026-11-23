import { describe, expect, it, vi } from "vitest";
import { SessionStateMachine } from "../src/machine";

describe("SessionStateMachine interrupt", () => {
  it("aborts the active harness context and returns the turn to idle", async () => {
    let receivedSignal: AbortSignal | undefined;
    let releaseHarness: (() => void) | undefined;
    const harnessStarted = new Promise<void>((resolve) => {
      releaseHarness = resolve;
    });
    const endTurn = vi.fn().mockResolvedValue(undefined);
    const interruptSandbox = vi.fn().mockResolvedValue(undefined);
    const machine = new SessionStateMachine({
      sessionId: "sess-1",
      tenantId: "tenant-1",
      adapter: {
        beginTurn: vi.fn().mockResolvedValue(undefined),
        endTurn,
        hintTurnInFlight: vi.fn(),
      } as any,
      sandbox: { interrupt: interruptSandbox } as any,
      loadAgent: vi.fn().mockResolvedValue({ id: "agent-1", name: "Agent" }),
      buildTools: vi.fn().mockResolvedValue({}),
      buildModel: vi.fn().mockResolvedValue({}),
      buildHarnessContext: vi.fn().mockImplementation(async (input) => {
        receivedSignal = input.abortSignal;
        return input;
      }),
      buildHarness: vi.fn().mockReturnValue({
        run: async () => {
          releaseHarness?.();
          await new Promise<void>((resolve) => {
            receivedSignal?.addEventListener("abort", () => resolve(), { once: true });
          });
        },
      }),
      publish: vi.fn(),
    });

    const turn = machine.runHarnessTurn("agent-1", {
      type: "user.message",
      content: [{ type: "text", text: "start" }],
    } as any);
    await harnessStarted;

    machine.interrupt();
    await turn;

    expect(receivedSignal?.aborted).toBe(true);
    expect(receivedSignal?.reason).toBe("user.interrupt");
    await vi.waitFor(() => expect(interruptSandbox).toHaveBeenCalledOnce());
    expect(machine.hasInflightTurn()).toBe(false);
    expect(endTurn).toHaveBeenCalledWith("sess-1", expect.any(String), "idle");
  });
});

describe("SessionStateMachine failure lifecycle", () => {
  it("publishes a failure before returning the turn to idle", async () => {
    const order: string[] = [];
    const failure = new Error("provider timed out");
    const machine = new SessionStateMachine({
      sessionId: "sess-1",
      tenantId: "tenant-1",
      adapter: {
        beginTurn: vi.fn().mockResolvedValue(undefined),
        endTurn: vi.fn().mockImplementation(async () => { order.push("idle"); }),
        reportTurnFailure: vi.fn().mockImplementation(async () => { order.push("error"); return true; }),
      } as any,
      sandbox: {} as any,
      loadAgent: vi.fn().mockResolvedValue({ id: "agent-1", name: "Agent" }),
      buildTools: vi.fn().mockResolvedValue({}),
      buildModel: vi.fn().mockResolvedValue({}),
      buildHarnessContext: vi.fn().mockResolvedValue({}),
      buildHarness: vi.fn().mockReturnValue({ run: async () => { throw failure; } }),
      publish: vi.fn(),
    });

    await expect(machine.runHarnessTurn("agent-1", {
      type: "user.message",
      content: [{ type: "text", text: "start" }],
    } as any)).rejects.toThrow("provider timed out");

    expect(order).toEqual(["error", "idle"]);
    expect((failure as { omaFailureReported?: boolean }).omaFailureReported).toBe(true);
  });
});

describe("SessionStateMachine event durability", () => {
  it("reports which preparation step delayed a turn", async () => {
    const steps: Array<{ stage: string; durationMs: number }> = [];
    const machine = new SessionStateMachine({
      sessionId: "sess-1",
      tenantId: "tenant-1",
      adapter: { beginTurn: vi.fn(), endTurn: vi.fn() } as any,
      sandbox: {} as any,
      loadAgent: vi.fn().mockResolvedValue({ id: "agent-1", name: "Agent" }),
      buildTools: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {};
      },
      buildModel: vi.fn().mockResolvedValue({}),
      buildHarnessContext: vi.fn().mockResolvedValue({}),
      buildHarness: vi.fn().mockReturnValue({ run: vi.fn().mockResolvedValue(undefined) }),
      onTurnPreparationStep: (step) => steps.push(step),
      publish: vi.fn(),
    });

    await machine.runHarnessTurn("agent-1", {
      type: "user.message",
      content: [{ type: "text", text: "start" }],
    } as any);

    expect(steps.map((step) => step.stage)).toEqual(["build_tools", "build_model", "build_context"]);
    expect(steps[0].durationMs).toBeGreaterThanOrEqual(15);
    expect(steps.slice(1).every((step) => step.durationMs >= 0)).toBe(true);
  });

  it("waits for an optional runtime flush before ending the turn", async () => {
    const flushed = new Promise<void>((resolve) => setTimeout(resolve, 5));
    const endTurn = vi.fn().mockResolvedValue(undefined);
    const machine = new SessionStateMachine({
      sessionId: "sess-1",
      tenantId: "tenant-1",
      adapter: { beginTurn: vi.fn(), endTurn } as any,
      sandbox: {} as any,
      loadAgent: vi.fn().mockResolvedValue({ id: "agent-1", name: "Agent" }),
      buildTools: vi.fn().mockResolvedValue({}),
      buildModel: vi.fn().mockResolvedValue({}),
      buildHarnessContext: vi.fn().mockResolvedValue({ runtime: { flush: () => flushed } }),
      buildHarness: vi.fn().mockReturnValue({ run: vi.fn().mockResolvedValue(undefined) }),
      publish: vi.fn(),
    });

    const turn = machine.runHarnessTurn("agent-1", {
      type: "user.message",
      content: [{ type: "text", text: "start" }],
    } as any);
    await Promise.resolve();
    expect(endTurn).not.toHaveBeenCalled();
    await turn;
    expect(endTurn).toHaveBeenCalledWith("sess-1", expect.any(String), "idle");
  });

  it("reports a durable confirmation pause before ending the turn", async () => {
    const onHarnessCompleted = vi.fn();
    const machine = new SessionStateMachine({
      sessionId: "sess-1",
      tenantId: "tenant-1",
      adapter: { beginTurn: vi.fn(), endTurn: vi.fn() } as any,
      sandbox: {} as any,
      loadAgent: vi.fn().mockResolvedValue({ id: "agent-1", name: "Agent" }),
      buildTools: vi.fn().mockResolvedValue({}),
      buildModel: vi.fn().mockResolvedValue({}),
      buildHarnessContext: vi.fn().mockResolvedValue({
        runtime: {
          flush: vi.fn(),
          pendingConfirmations: ["call-confirm"],
        },
      }),
      buildHarness: vi.fn().mockReturnValue({ run: vi.fn().mockResolvedValue(undefined) }),
      onHarnessCompleted,
      publish: vi.fn(),
    });

    await machine.runHarnessTurn("agent-1", {
      type: "user.message",
      content: [{ type: "text", text: "run bash" }],
    } as any);

    expect(onHarnessCompleted).toHaveBeenCalledWith({
      pendingConfirmationIds: ["call-confirm"],
    });
  });

  it("repairs an unmatched tool call when a harness turn fails", async () => {
    const events: Array<Record<string, unknown>> = [
      {
        type: "agent.tool_use",
        id: "call-orphan",
        name: "bash",
        input: { command: "ls" },
      },
    ];
    const publish = vi.fn();
    const machine = new SessionStateMachine({
      sessionId: "sess-1",
      tenantId: "tenant-1",
      adapter: {
        beginTurn: vi.fn(),
        endTurn: vi.fn(),
        eventLog: {
          append: (event: Record<string, unknown>) => events.push(event),
          getEventsAsync: async () => events,
        },
        streams: { listByStatus: async () => [] },
      } as any,
      sandbox: {} as any,
      loadAgent: vi.fn().mockResolvedValue({ id: "agent-1", name: "Agent" }),
      buildTools: vi.fn().mockResolvedValue({}),
      buildModel: vi.fn().mockResolvedValue({}),
      buildHarnessContext: vi.fn().mockResolvedValue({ runtime: { flush: vi.fn() } }),
      buildHarness: vi.fn().mockReturnValue({ run: vi.fn().mockRejectedValue(new Error("provider failed")) }),
      publish,
    });

    await expect(machine.runHarnessTurn("agent-1", {
      type: "user.message",
      content: [{ type: "text", text: "retry" }],
    } as any)).rejects.toThrow("provider failed");

    expect(events).toContainEqual(expect.objectContaining({
      type: "agent.tool_result",
      tool_use_id: "call-orphan",
    }));
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      type: "agent.tool_result",
      tool_use_id: "call-orphan",
    }));
  });
});

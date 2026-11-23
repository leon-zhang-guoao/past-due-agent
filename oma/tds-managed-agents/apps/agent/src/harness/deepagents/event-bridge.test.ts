import { describe, expect, it, vi } from "vitest";
import { DeepAgentsEventBridge } from "./event-bridge";

async function* emptyStream(): AsyncIterable<unknown> {}

describe("DeepAgentsEventBridge HITL interrupts", () => {
  it("projects an interrupted native execute call into the canonical OMA confirmation stream", async () => {
    const events: Array<Record<string, unknown>> = [];
    const runtime = {
      history: { getEvents: () => [] },
      sandbox: {},
      broadcast: vi.fn((event: Record<string, unknown>) => events.push(event)),
      broadcastStreamStart: vi.fn(),
      broadcastChunk: vi.fn(),
      broadcastStreamEnd: vi.fn(),
    };
    const output = {
      messages: [{
        role: "assistant",
        content: "",
        tool_calls: [{ id: "call-hitl-1", name: "execute", args: { command: "printf OMA_HITL" } }],
      }],
      __interrupt__: [{
        value: {
          actionRequests: [{ name: "execute", args: { command: "printf OMA_HITL" } }],
          reviewConfigs: [{ actionName: "execute", allowedDecisions: ["approve", "reject"] }],
        },
      }],
    };

    await new DeepAgentsEventBridge({
      runtime: runtime as never,
      tools: { bash: { execute: vi.fn() } },
      requiresConfirmation: (name) => name === "bash",
    }).handleRun({
      messages: emptyStream(),
      toolCalls: emptyStream(),
      subagents: emptyStream(),
      output: Promise.resolve(output),
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: "agent.tool_use",
      id: "call-hitl-1",
      name: "bash",
      input: { command: "printf OMA_HITL" },
      evaluated_permission: "ask",
    }));
    expect(runtime).toHaveProperty("pendingConfirmations", ["call-hitl-1"]);
  });
});

describe("DeepAgentsEventBridge delegation", () => {
  it("opens sibling threads before either child completes", async () => {
    const events: Array<Record<string, unknown>> = [];
    let finishFirst!: (value: { messages: unknown[] }) => void;
    let finishSecond!: (value: { messages: unknown[] }) => void;
    const first = new Promise<{ messages: unknown[] }>((resolve) => { finishFirst = resolve; });
    const second = new Promise<{ messages: unknown[] }>((resolve) => { finishSecond = resolve; });
    async function* children() {
      yield { name: "general-purpose", cause: { type: "toolCall", tool_call_id: "first" }, messages: emptyStream(), toolCalls: emptyStream(), subagents: emptyStream(), output: first };
      yield { name: "general-purpose", cause: { type: "toolCall", tool_call_id: "second" }, messages: emptyStream(), toolCalls: emptyStream(), subagents: emptyStream(), output: second };
    }
    const runtime = {
      history: { getEvents: () => [] }, sandbox: {},
      broadcast: (event: Record<string, unknown>) => events.push(event),
      broadcastStreamStart: async () => {}, broadcastChunk: async () => {}, broadcastStreamEnd: async () => {},
    };
    const running = new DeepAgentsEventBridge({ runtime: runtime as never, tools: {} }).handleRun({
      messages: emptyStream(), toolCalls: emptyStream(), subagents: children(), output: Promise.resolve({ messages: [] }),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events.filter((event) => event.type === "session.thread_created")).toHaveLength(2);
    expect(events.filter((event) => event.type === "session.thread_idle")).toHaveLength(0);
    finishFirst({ messages: [] });
    finishSecond({ messages: [] });
    await running;
  });
});

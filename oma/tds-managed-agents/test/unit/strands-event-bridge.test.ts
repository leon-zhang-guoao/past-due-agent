import { describe, expect, it, vi } from "vitest";
import { StrandsEventBridge } from "../../apps/agent/src/harness/strands/event-bridge";
import type { HarnessRuntime } from "../../apps/agent/src/harness/interface";

function createRuntime() {
  const events: any[] = [];
  const chunks: Array<{ id: string; text: string }> = [];
  const streamStarts: string[] = [];
  const streamEnds: Array<{ id: string; status: string }> = [];

  const runtime: HarnessRuntime = {
    history: { getEvents: () => [], getMessages: () => [] } as any,
    sandbox: {} as any,
    broadcast: (event) => events.push(event),
    broadcastStreamStart: vi.fn(async (messageId: string) => {
      streamStarts.push(messageId);
    }),
    broadcastChunk: vi.fn(async (messageId: string, text: string) => {
      chunks.push({ id: messageId, text });
    }),
    broadcastStreamEnd: vi.fn(async (messageId: string, status: "completed" | "aborted") => {
      streamEnds.push({ id: messageId, status });
    }),
    broadcastThinkingStart: vi.fn(),
    broadcastThinkingChunk: vi.fn(),
    broadcastThinkingEnd: vi.fn(),
    broadcastToolInputStart: vi.fn(),
    broadcastToolInputChunk: vi.fn(),
    broadcastToolInputEnd: vi.fn(),
  };

  return { runtime, events, chunks, streamStarts, streamEnds };
}

describe("StrandsEventBridge", () => {
  it("bridges streamed text into a canonical agent.message", async () => {
    const { runtime, events, chunks, streamStarts, streamEnds } = createRuntime();
    const bridge = new StrandsEventBridge({
      runtime,
      tools: { bash: { execute: async () => "ok" } },
    });

    await bridge.handleEvent({
      type: "modelStreamUpdateEvent",
      event: { type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text: "hel" } },
    } as any);
    await bridge.handleEvent({
      type: "modelStreamUpdateEvent",
      event: { type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text: "lo" } },
    } as any);
    await bridge.handleEvent({
      type: "modelMessageEvent",
      message: {
        content: [{ type: "textBlock", text: "hello   " }],
      },
    } as any);
    await bridge.handleFinalResult({ stopReason: "endTurn" } as any);

    expect(streamStarts).toHaveLength(1);
    expect(chunks).toEqual([
      { id: streamStarts[0], text: "hel" },
      { id: streamStarts[0], text: "lo" },
    ]);
    expect(streamEnds).toEqual([{ id: streamStarts[0], status: "completed" }]);
    expect(events).toEqual([
      {
        type: "agent.message",
        message_id: streamStarts[0],
        content: [{ type: "text", text: "hello" }],
      },
    ]);
  });

  it("bridges tool use and tool result events into OMA canonical events", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new StrandsEventBridge({
      runtime,
      tools: { bash: { execute: async () => "ok" } },
    });

    await bridge.handleEvent({
      type: "modelMessageEvent",
      message: {
        content: [
          { type: "toolUseBlock", toolUseId: "tc9", name: "bash", input: { command: "pwd" } },
        ],
      },
    } as any);
    await bridge.handleEvent({
      type: "toolResultEvent",
      result: {
        toolUseId: "tc9",
        status: "success",
        content: [{ type: "textBlock", text: "ok" }],
      },
    } as any);

    expect(events).toEqual([
      {
        type: "agent.tool_use",
        id: "tc9",
        name: "bash",
        input: { command: "pwd" },
      },
      {
        type: "agent.tool_result",
        tool_use_id: "tc9",
        content: [{ type: "text", text: "ok" }],
        parent_event_id: "tc9",
      },
    ]);
  });

  it("emits an error result when a streamed tool call is interrupted", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new StrandsEventBridge({
      runtime,
      tools: { bash: { execute: async () => "ok" } },
    });

    await bridge.handleEvent({
      type: "modelMessageEvent",
      message: {
        content: [
          { type: "toolUseBlock", toolUseId: "tc-interrupted", name: "bash", input: { command: "pwd" } },
        ],
      },
    } as any);
    bridge.flushInterruptedToolCalls();

    expect(events).toEqual([
      expect.objectContaining({ type: "agent.tool_use", id: "tc-interrupted", name: "bash" }),
      expect.objectContaining({
        type: "agent.tool_result",
        tool_use_id: "tc-interrupted",
        content: "Strands execution stopped before the tool returned a result.",
      }),
    ]);
  });

  it("maps a native Strands HITL pause to an OMA confirmation without inventing a tool result", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new StrandsEventBridge({
      runtime,
      tools: { bash: { execute: async () => "ok" } },
      requiresConfirmation: (toolName) => toolName === "bash",
    });

    await bridge.handleEvent({
      type: "modelMessageEvent",
      message: {
        content: [{ type: "toolUseBlock", toolUseId: "tc-confirm", name: "bash", input: { command: "pwd" } }],
      },
    } as any);
    await bridge.handleEvent({
      type: "interruptEvent",
      interrupt: { source: "hook", name: "strands:human-in-the-loop", id: "hitl-1" },
    } as any);
    bridge.flushInterruptedToolCalls();

    expect(runtime.pendingConfirmations).toEqual(["tc-confirm"]);
    expect(events).toEqual([
      expect.objectContaining({
        type: "agent.tool_use",
        id: "tc-confirm",
        name: "bash",
        evaluated_permission: "ask",
      }),
    ]);
  });

  it("records every pending confirmation when Strands pauses parallel tool calls", async () => {
    const { runtime } = createRuntime();
    const bridge = new StrandsEventBridge({
      runtime,
      tools: { bash: { execute: async () => "ok" }, write: { execute: async () => "ok" } },
      requiresConfirmation: () => true,
    });

    await bridge.handleEvent({
      type: "modelMessageEvent",
      message: {
        content: [
          { type: "toolUseBlock", toolUseId: "tc-a", name: "bash", input: { command: "pwd" } },
          { type: "toolUseBlock", toolUseId: "tc-b", name: "write", input: { path: "x", content: "x" } },
        ],
      },
    } as any);

    await bridge.handleEvent({
      type: "interruptEvent",
      interrupt: { source: "hook", name: "strands:human-in-the-loop", id: "hitl-ambiguous" },
    } as any);

    expect(runtime.pendingConfirmations).toEqual(["tc-a", "tc-b"]);
  });

  it("maps a terminal Strands interrupt result when the stream omits InterruptEvent", async () => {
    const { runtime } = createRuntime();
    const bridge = new StrandsEventBridge({
      runtime,
      tools: { bash: { execute: async () => "ok" } },
      requiresConfirmation: (toolName) => toolName === "bash",
    });
    await bridge.handleEvent({
      type: "modelMessageEvent",
      message: { content: [{ type: "toolUseBlock", toolUseId: "tc-final", name: "bash", input: {} }] },
    } as any);

    await bridge.handleFinalResult({ stopReason: "interrupt" } as any);
    bridge.flushInterruptedToolCalls();

    expect(runtime.pendingConfirmations).toEqual(["tc-final"]);
  });
});

import { describe, expect, it, vi } from "vitest";
import type { SessionEvent } from "@open-managed-agents/shared";
import { NodeHarnessRuntime } from "../src/lib/node-harness-runtime";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("NodeHarnessRuntime event durability", () => {
  it("tags live child streams with their thread", async () => {
    const publish = vi.fn();
    const runtime = new NodeHarnessRuntime({
      sessionId: "sess-1", log: {} as any,
      hub: { publish } as any, sandbox: {} as any,
    });
    const child = runtime.streamMethodsForThread("sthr_child");
    await child.broadcastStreamStart("msg-1");
    await child.broadcastChunk("msg-1", "hello");
    await child.broadcastThinkingStart("think-1");
    await child.broadcastToolInputStart("tool-1", "bash");
    expect(publish.mock.calls.map(([, event]) => event)).toEqual([
      expect.objectContaining({ type: "agent.message_stream_start", session_thread_id: "sthr_child" }),
      expect.objectContaining({ type: "agent.message_chunk", session_thread_id: "sthr_child" }),
      expect.objectContaining({ type: "agent.thinking_stream_start", session_thread_id: "sthr_child" }),
      expect.objectContaining({ type: "agent.tool_use_input_stream_start", session_thread_id: "sthr_child" }),
    ]);
  });

  it("flush waits for queued broadcasts before a caller may finish a turn", async () => {
    const append = deferred<void>();
    const events: SessionEvent[] = [];
    const runtime = new NodeHarnessRuntime({
      sessionId: "sess-1",
      log: {
        appendAsync: vi.fn(async (event: SessionEvent) => {
          await append.promise;
          events.push(event);
        }),
        getEventsAsync: vi.fn(async () => events),
      } as any,
      hub: { publish: vi.fn() } as any,
      sandbox: {} as any,
    });

    runtime.broadcast({ type: "agent.tool_result", tool_use_id: "tool-1", content: "ok" } as SessionEvent);
    let settled = false;
    const flushing = runtime.flush().then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    append.resolve();
    await flushing;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "agent.tool_result", tool_use_id: "tool-1" });
  });

  it("flush surfaces an event persistence failure instead of allowing a silent idle turn", async () => {
    const runtime = new NodeHarnessRuntime({
      sessionId: "sess-1",
      log: {
        appendAsync: vi.fn().mockRejectedValue(new Error("database unavailable")),
        getEventsAsync: vi.fn(),
      } as any,
      hub: { publish: vi.fn() } as any,
      sandbox: {} as any,
    });

    runtime.broadcast({ type: "agent.tool_result", tool_use_id: "tool-1", content: "ok" } as SessionEvent);
    await expect(runtime.flush()).rejects.toThrow("one or more harness events failed to persist");
  });

  it("emits a durable requires-action event after a custom tool request", async () => {
    const events: SessionEvent[] = [];
    const runtime = new NodeHarnessRuntime({
      sessionId: "sess-1",
      log: {
        appendAsync: vi.fn(async (event: SessionEvent) => { events.push(event); }),
        getEventsAsync: vi.fn(async () => events),
      } as any,
      hub: { publish: vi.fn() } as any,
      sandbox: {} as any,
    });

    runtime.broadcast({
      type: "agent.custom_tool_use",
      id: "tool-1",
      name: "send_approval_request",
      input: { ticket: "INC-42" },
    } as SessionEvent);
    await runtime.flush();

    expect(events).toMatchObject([
      { type: "agent.custom_tool_use", id: "tool-1" },
      {
        type: "session.requires_action",
        action_id: "tool-1",
        action_type: "custom_tool_result",
        tool_use_id: "tool-1",
        tool_name: "send_approval_request",
      },
    ]);
  });

  it("carries a custom tool's third-party interaction descriptor to the pending action", async () => {
    const events: SessionEvent[] = [];
    const runtime = new NodeHarnessRuntime({
      sessionId: "sess-1",
      log: {
        appendAsync: vi.fn(async (event: SessionEvent) => { events.push(event); }),
        getEventsAsync: vi.fn(async () => events),
      } as any,
      hub: { publish: vi.fn() } as any,
      sandbox: {} as any,
    });
    const renderer = {
      id: "com.json-render.ui",
      version: "1.0.0",
      mode: "form" as const,
      payload: { spec: { root: "root", elements: {} } },
      fallback_markdown: "Collect the operator result.",
    };

    runtime.broadcast({
      type: "agent.custom_tool_use",
      id: "tool-2",
      name: "request_approval",
      input: {},
      renderer,
    } as SessionEvent);
    await runtime.flush();

    expect(events[1]).toMatchObject({
      type: "session.requires_action",
      action_id: "tool-2",
      renderer,
    });
  });
});

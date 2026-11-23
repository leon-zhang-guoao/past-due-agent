// @ts-nocheck
import { describe, it, expect, vi } from "vitest";
import {
  emitToolCallEvent,
  emitToolResultEvent,
  extractMcpServerName,
  isBuiltinTool,
  normalizeToolOutputForWire,
  threadSentEventId,
} from "../../apps/agent/src/harness/shared/tool-event-bridge";

function makeRuntime() {
  const events: any[] = [];
  return {
    events,
    runtime: {
      history: { getEvents: () => [], append: () => {}, getMessages: () => [] },
      sandbox: {},
      broadcast: vi.fn((event: any) => {
        events.push(event);
      }),
      broadcastStreamStart: vi.fn(),
      broadcastChunk: vi.fn(),
      broadcastStreamEnd: vi.fn(),
      broadcastThinkingStart: vi.fn(),
      broadcastThinkingChunk: vi.fn(),
      broadcastThinkingEnd: vi.fn(),
      broadcastToolInputStart: vi.fn(),
      broadcastToolInputChunk: vi.fn(),
      broadcastToolInputEnd: vi.fn(),
    },
  };
}

describe("tool-event-bridge helpers", () => {
  it("classifies built-in, mcp, and call_agent tools as builtin", () => {
    expect(isBuiltinTool("bash")).toBe(true);
    expect(isBuiltinTool("mcp__github__call")).toBe(true);
    expect(isBuiltinTool("mcp_github_call")).toBe(true);
    expect(isBuiltinTool("call_agent_worker")).toBe(true);
    expect(isBuiltinTool("totally_custom_tool")).toBe(false);
  });

  it("extracts MCP server names", () => {
    expect(extractMcpServerName("mcp__github__call")).toBe("github");
    expect(extractMcpServerName("mcp_github_call")).toBe("github");
    expect(extractMcpServerName("mcp_github_list_tools")).toBe("github");
    expect(extractMcpServerName("mcp_company_internal_call")).toBe("company_internal");
  });

  it("normalizes tool output into wire-friendly shapes", () => {
    expect(normalizeToolOutputForWire("hello")).toBe("hello");
    expect(normalizeToolOutputForWire({ type: "json", value: { ok: true } })).toBe("{\"ok\":true}");
    expect(
      normalizeToolOutputForWire({
        type: "content",
        value: [{ type: "text", text: "alpha" }],
      }),
    ).toEqual([{ type: "text", text: "alpha" }]);
  });

  it("emits agent.tool_use for built-in tools and asks permission when execute missing", () => {
    const { runtime, events } = makeRuntime();
    emitToolCallEvent(
      runtime as any,
      { bash: {} },
      { type: "tool-call", toolName: "bash", toolCallId: "tc1", input: { cmd: "echo hi" } } as any,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "agent.tool_use",
      id: "tc1",
      name: "bash",
      evaluated_permission: "ask",
    });
  });

  it("emits mcp tool use/results with the MCP event family", () => {
    const { runtime, events } = makeRuntime();
    emitToolCallEvent(
      runtime as any,
      {},
      { type: "tool-call", toolName: "mcp__github__call", toolCallId: "tc2", input: { repo: "x" } } as any,
    );
    emitToolResultEvent(
      runtime as any,
      { type: "tool-result", toolName: "mcp__github__call", toolCallId: "tc2", output: { ok: true } } as any,
    );
    expect(events[0]).toMatchObject({
      type: "agent.mcp_tool_use",
      id: "tc2",
      mcp_server_name: "github",
    });
    expect(events[1]).toMatchObject({
      type: "agent.mcp_tool_result",
      mcp_tool_use_id: "tc2",
      parent_event_id: "tc2",
    });
  });

  it("emits thread sent/received events for call_agent tools", () => {
    const { runtime, events } = makeRuntime();
    emitToolCallEvent(
      runtime as any,
      { call_agent_worker: { execute: vi.fn() } },
      { type: "tool-call", toolName: "call_agent_worker", toolCallId: "tc3", input: { message: "hello" } } as any,
    );
    emitToolResultEvent(
      runtime as any,
      { type: "tool-result", toolName: "call_agent_worker", toolCallId: "tc3", output: "done" } as any,
    );
    expect(events[0]).toMatchObject({
      type: "agent.thread_message_sent",
      to_thread_id: "tc3",
      id: threadSentEventId("tc3"),
    });
    expect(events[1]).toMatchObject({
      type: "agent.tool_use",
      id: "tc3",
      name: "call_agent_worker",
    });
    expect(events[3]).toMatchObject({
      type: "agent.thread_message_received",
      from_thread_id: "tc3",
      parent_event_id: threadSentEventId("tc3"),
    });
  });
});

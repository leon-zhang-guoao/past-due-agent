import { describe, expect, it } from "vitest";
import { evaluateWorkflowAssertions } from "./evaluation-assertions.js";

describe("evaluateWorkflowAssertions", () => {
  it("verifies cross-turn Todo snapshots from canonical Session events", () => {
    const events = [
      { type: "user.message", seq: 1 },
      { type: "agent.tool_use", seq: 2, id: "todo-1", name: "write_todos", input: { todos: [{ content: "Continue controlled state", status: "in_progress" }] } },
      { type: "agent.tool_result", seq: 3, tool_use_id: "todo-1", is_error: false },
      { type: "user.message", seq: 4 },
      { type: "agent.tool_use", seq: 5, id: "todo-2", name: "write_todos", input: { todos: [{ content: "Continue controlled state", status: "completed" }] } },
      { type: "agent.tool_result", seq: 6, tool_use_id: "todo-2", is_error: false },
    ];

    expect(evaluateWorkflowAssertions({ sessionId: "sess-todo", output: "TODO_SECOND_TURN_READY", toolOutput: "", events }, [{
      type: "todos_rehydrated",
      content: "Continue controlled state",
      status: "completed",
      min_snapshots: 2,
    }])).toEqual([]);
  });

  it.each(["allow", "deny"] as const)("verifies the canonical HITL %s sequence", (decision) => {
    const events = [
      { type: "agent.tool_use", seq: 10, id: "call-1", name: "bash", input: {}, evaluated_permission: "ask" },
      { type: "session.requires_action", seq: 11, action_type: "tool_confirmation", tool_use_id: "call-1", tool_name: "bash" },
      { type: "user.tool_confirmation", seq: 12, tool_use_id: "call-1", result: decision },
      { type: "agent.tool_result", seq: 13, tool_use_id: "call-1", content: "result", is_error: decision === "deny" },
    ];

    expect(evaluateWorkflowAssertions({ sessionId: "sess-hitl", output: "ready", toolOutput: "", events }, [{
      type: "tool_confirmation",
      name: "bash",
      result: decision,
    }])).toEqual([]);
  });

  it("verifies custom-action resume and action renderer evidence", () => {
    const events = [
      { type: "agent.custom_tool_use", seq: 10, id: "custom-1", name: "request_review", input: {}, renderer: { id: "com.json-render.ui", version: "1.0.0" } },
      { type: "session.requires_action", seq: 11, action_type: "custom_tool_result", tool_use_id: "custom-1", tool_name: "request_review" },
      { type: "user.custom_tool_result", seq: 12, custom_tool_use_id: "custom-1", content: [{ type: "text", text: "approved" }] },
      { type: "agent.tool_result", seq: 13, tool_use_id: "custom-1", content: "approved" },
    ];
    expect(evaluateWorkflowAssertions({ sessionId: "sess-custom", output: "ready", toolOutput: "", events }, [
      { type: "tool_used", name: "request_review" },
      { type: "action_renderer", name: "request_review", id: "com.json-render.ui", version: "1.0.0" },
      { type: "custom_tool_result", name: "request_review", content: "approved" },
    ])).toEqual([]);
  });

  it("requires every observed child thread to reach its canonical idle event", () => {
    const events = [
      { type: "session.thread_created", seq: 1, session_thread_id: "sthr_child_a" },
      { type: "session.thread_created", seq: 2, session_thread_id: "sthr_child_b" },
      { type: "session.thread_idle", seq: 3, session_thread_id: "sthr_child_a" },
      { type: "session.thread_idle", seq: 4, session_thread_id: "sthr_child_b" },
    ];
    expect(evaluateWorkflowAssertions({ sessionId: "sess-delegation", output: "ready", events }, [{
      type: "child_threads_idle",
      min_count: 2,
    }])).toEqual([]);
    expect(evaluateWorkflowAssertions({ sessionId: "sess-delegation", output: "ready", events: events.slice(0, 3) }, [{
      type: "child_threads_idle",
      min_count: 2,
    }])).toEqual(["expected 2 child threads to reach idle; observed 1"]);
  });

  it("requires parallel child starts and a canonical failed tool result", () => {
    const events = [
      { type: "session.thread_created", seq: 1, session_thread_id: "sthr_child_a" },
      { type: "session.thread_created", seq: 2, session_thread_id: "sthr_child_b" },
      { type: "agent.tool_use", seq: 3, id: "bash-failed", name: "bash" },
      { type: "agent.tool_result", seq: 4, tool_use_id: "bash-failed", is_error: true },
      { type: "session.thread_idle", seq: 5, session_thread_id: "sthr_child_a" },
    ];
    expect(evaluateWorkflowAssertions({ sessionId: "sess-hardening", output: "ready", events }, [
      { type: "child_threads_parallel", min_count: 2 },
      { type: "tool_result_error", name: "bash" },
    ])).toEqual([]);
  });
});

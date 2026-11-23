import { describe, expect, it } from "vitest";
import type { Event } from "../../lib/events";
import {
  deriveDeepAgentsTodoPlans,
  sessionEventProjectionKey,
} from "./deepagents-todo-plan";

const todoEvent = (
  id: string,
  todos: Array<{ content: string; status: "pending" | "in_progress" | "completed" }>,
): Event => ({
  id,
  type: "agent.tool_use",
  name: "write_todos",
  input: { todos },
});

describe("deriveDeepAgentsTodoPlans", () => {
  it("uses the latest valid snapshot for a user turn while preserving its first anchor", () => {
    const plans = deriveDeepAgentsTodoPlans([
      { id: "user-1", type: "user.message" },
      todoEvent("todo-1", [
        { content: "Read the attachment", status: "in_progress" },
        { content: "Write the report", status: "pending" },
      ]),
      { id: "result-1", type: "agent.tool_result", tool_use_id: "todo-1" },
      todoEvent("todo-2", [
        { content: "Read the attachment", status: "completed" },
        { content: "Write the report", status: "in_progress" },
      ]),
    ]);

    expect(plans).toEqual([
      expect.objectContaining({
        anchorEventKey: "id:todo-1",
        latestEventKey: "id:todo-2",
        updates: 2,
        completed: 1,
        inProgress: 1,
        todos: [
          { content: "Read the attachment", status: "completed" },
          { content: "Write the report", status: "in_progress" },
        ],
      }),
    ]);
  });

  it("starts a separate plan after the next user message", () => {
    const plans = deriveDeepAgentsTodoPlans([
      { id: "user-1", type: "user.message" },
      todoEvent("todo-1", [{ content: "First turn", status: "completed" }]),
      { id: "user-2", type: "user.message" },
      todoEvent("todo-2", [{ content: "Second turn", status: "pending" }]),
    ]);

    expect(plans).toHaveLength(2);
    expect(plans[0].anchorEventKey).toBe("id:todo-1");
    expect(plans[1].anchorEventKey).toBe("id:todo-2");
  });

  it("ignores malformed snapshots without changing a prior valid plan", () => {
    const plans = deriveDeepAgentsTodoPlans([
      { id: "user-1", type: "user.message" },
      todoEvent("todo-1", [{ content: "Valid task", status: "pending" }]),
      { id: "todo-2", type: "agent.tool_use", name: "write_todos", input: { todos: [{ content: 42, status: "done" }] } },
    ]);

    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ updates: 1, todos: [{ content: "Valid task", status: "pending" }] });
  });

  it("does not infer completion from unrelated terminal events", () => {
    const plans = deriveDeepAgentsTodoPlans([
      { id: "user-1", type: "user.message" },
      todoEvent("todo-1", [{ content: "Still pending", status: "pending" }]),
      { id: "idle-1", type: "session.status_idle" },
    ]);

    expect(plans[0]).toMatchObject({ completed: 0, inProgress: 0, todos: [{ content: "Still pending", status: "pending" }] });
  });
});

describe("sessionEventProjectionKey", () => {
  it("prefers the persisted event id and falls back to sequence", () => {
    expect(sessionEventProjectionKey({ id: "sevt-1", seq: 9 })).toBe("id:sevt-1");
    expect(sessionEventProjectionKey({ seq: 9 })).toBe("seq:9");
    expect(sessionEventProjectionKey({})).toBeUndefined();
  });
});

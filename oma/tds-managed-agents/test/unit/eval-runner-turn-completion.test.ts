import { describe, expect, it } from "vitest";
import { latestUserTurnCompleted, pendingCustomToolResult, pendingSessionAction, pendingToolConfirmation } from "../../packages/evals-runner/src/index";
import type { StoredEvent } from "@open-managed-agents/api-types";

const event = (seq: number, type: string): StoredEvent => ({ seq, type, ts: String(seq), data: "{}" });

describe("latestUserTurnCompleted", () => {
  it("does not mistake an initial idle session for completion after queuing a user message", () => {
    expect(latestUserTurnCompleted([
      event(1, "user.message"),
    ])).toBe(false);
  });

  it("requires running followed by idle after the latest user message", () => {
    expect(latestUserTurnCompleted([
      event(1, "user.message"),
      event(2, "session.status_running"),
      event(3, "session.status_idle"),
    ])).toBe(true);
  });

  it("does not reuse an earlier turn's idle event for a queued follow-up message", () => {
    expect(latestUserTurnCompleted([
      event(1, "user.message"),
      event(2, "session.status_running"),
      event(3, "session.status_idle"),
      event(4, "user.message"),
    ])).toBe(false);
  });

  it("waits for a confirmation turn to complete before advancing", () => {
    expect(latestUserTurnCompleted([
      event(1, "user.message"), event(2, "session.status_running"), event(3, "session.status_idle"),
      event(4, "user.tool_confirmation"),
    ])).toBe(false);
    expect(latestUserTurnCompleted([
      event(1, "user.message"), event(2, "session.status_running"), event(3, "session.status_idle"),
      event(4, "user.tool_confirmation"), event(5, "session.status_running"), event(6, "session.status_idle"),
    ])).toBe(true);
  });

  it("waits for a custom-tool-result turn to complete before advancing", () => {
    expect(latestUserTurnCompleted([
      event(1, "user.message"), event(2, "session.status_running"), event(3, "session.status_idle"),
      event(4, "user.custom_tool_result"),
    ])).toBe(false);
    expect(latestUserTurnCompleted([
      event(1, "user.message"), event(2, "session.status_running"), event(3, "session.status_idle"),
      event(4, "user.custom_tool_result"), event(5, "session.status_running"), event(6, "session.status_idle"),
    ])).toBe(true);
  });

  it("selects only an unconfirmed matching requires_action event", () => {
    const events = [
      { ...event(1, "session.requires_action"), data: JSON.stringify({ action_type: "tool_confirmation", tool_name: "bash", tool_use_id: "already" }) },
      { ...event(2, "user.tool_confirmation"), data: JSON.stringify({ tool_use_id: "already", result: "allow" }) },
      { ...event(3, "session.requires_action"), data: JSON.stringify({ action_type: "tool_confirmation", tool_name: "bash", tool_use_id: "pending" }) },
    ];
    expect(pendingToolConfirmation(events, "bash")).toBe("pending");
    expect(pendingToolConfirmation(events, "read")).toBeUndefined();
  });

  it("selects only an unresolved matching custom action", () => {
    const events = [
      { ...event(1, "session.requires_action"), data: JSON.stringify({ action_type: "custom_tool_result", tool_name: "request_review", tool_use_id: "already" }) },
      { ...event(2, "user.custom_tool_result"), data: JSON.stringify({ custom_tool_use_id: "already", content: [{ type: "text", text: "done" }] }) },
      { ...event(3, "session.requires_action"), data: JSON.stringify({ action_type: "custom_tool_result", tool_name: "request_review", tool_use_id: "pending" }) },
    ];
    expect(pendingCustomToolResult(events, "request_review")).toBe("pending");
    expect(pendingCustomToolResult(events, "other_tool")).toBeUndefined();
  });

  it("keeps an unresolved canonical action pending until its matching user event lands", () => {
    const events = [
      { ...event(1, "session.requires_action"), data: JSON.stringify({ action_type: "tool_confirmation", tool_name: "bash", tool_use_id: "approval-1" }) },
      { ...event(2, "session.requires_action"), data: JSON.stringify({ action_type: "custom_tool_result", tool_name: "request_review", tool_use_id: "action-1" }) },
    ];
    expect(pendingSessionAction(events)).toEqual({ action_type: "tool_confirmation", tool_name: "bash", tool_use_id: "approval-1" });

    events.splice(1, 0, { ...event(2, "user.tool_confirmation"), data: JSON.stringify({ tool_use_id: "approval-1", result: "allow" }) });
    expect(pendingSessionAction(events)).toEqual({ action_type: "custom_tool_result", tool_name: "request_review", tool_use_id: "action-1" });

    events.push({ ...event(4, "user.custom_tool_result"), data: JSON.stringify({ custom_tool_use_id: "action-1", content: [{ type: "text", text: "done" }] }) });
    expect(pendingSessionAction(events)).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { deriveActionRequests } from "./action-requests";

describe("deriveActionRequests", () => {
  const toolUse = {
    type: "agent.tool_use",
    id: "call-1",
    name: "bash",
    input: { command: "rm -rf generated-output" },
    session_thread_id: "sthr_primary",
  };

  it("projects the explicit tool confirmation signal into an awaiting action", () => {
    const actions = deriveActionRequests({
      events: [
        toolUse,
        {
          type: "session.requires_action",
          action_id: "call-1",
          action_type: "tool_confirmation",
          tool_use_id: "call-1",
          tool_name: "bash",
        },
      ],
      harnessId: "strands",
      toolConfirmationSupported: true,
    });

    expect(actions).toEqual([expect.objectContaining({
      id: "call-1",
      status: "awaiting",
      toolName: "bash",
      supported: true,
    })]);
  });

  it("supports old trajectories that only recorded status_idle.stop_reason", () => {
    const actions = deriveActionRequests({
      events: [
        toolUse,
        {
          type: "session.status_idle",
          stop_reason: {
            type: "requires_action",
            action_type: "tool_confirmation",
            event_ids: ["call-1"],
          },
        },
      ],
      harnessId: "default",
      toolConfirmationSupported: true,
    });

    expect(actions).toHaveLength(1);
    expect(actions[0].status).toBe("awaiting");
  });

  it("does not offer an action once the tool result is durable", () => {
    const actions = deriveActionRequests({
      events: [
        toolUse,
        {
          type: "session.requires_action",
          action_type: "tool_confirmation",
          tool_use_id: "call-1",
          tool_name: "bash",
        },
        { type: "agent.tool_result", tool_use_id: "call-1", content: "done" },
      ],
      harnessId: "default",
      toolConfirmationSupported: true,
    });

    expect(actions).toEqual([]);
  });

  it("projects a pending custom tool into a result request", () => {
    const actions = deriveActionRequests({
      events: [
        {
          type: "agent.custom_tool_use",
          id: "custom-1",
          name: "request_credit_hold_approval",
          input: { customer: "Acme", amount: 12000 },
          session_thread_id: "sthr_primary",
        } as any,
        {
          type: "session.requires_action",
          action_type: "custom_tool_result",
          tool_use_id: "custom-1",
          tool_name: "request_credit_hold_approval",
        } as any,
      ],
      harnessId: "default",
      toolConfirmationSupported: true,
    });

    expect(actions).toEqual([expect.objectContaining({
      id: "custom-1",
      kind: "custom_tool_result",
      title: "Provide result for request_credit_hold_approval",
      toolInput: { customer: "Acme", amount: 12000 },
    })]);
  });

  it("preserves an optional renderer descriptor from the action event", () => {
    const renderer = {
      id: "com.json-render",
      version: "1.0.0",
      mode: "form",
      payload: { type: "form", fields: [] },
      fallback_markdown: "Provide the result in text.",
    };
    const actions = deriveActionRequests({
      events: [
        { type: "agent.custom_tool_use", id: "custom-2", name: "request_decision" } as any,
        {
          type: "session.requires_action",
          action_type: "custom_tool_result",
          tool_use_id: "custom-2",
          renderer,
        } as any,
      ],
      harnessId: "strands",
      toolConfirmationSupported: true,
    });

    expect(actions[0].renderer).toEqual(renderer);
  });

  it("hides a custom tool action after the external result is durable", () => {
    const actions = deriveActionRequests({
      events: [
        { type: "agent.custom_tool_use", id: "custom-1", name: "request_decision" } as any,
        { type: "session.requires_action", action_type: "custom_tool_result", tool_use_id: "custom-1", tool_name: "request_decision" } as any,
        { type: "agent.tool_result", tool_use_id: "custom-1", content: "approved" } as any,
      ],
      harnessId: "default",
      toolConfirmationSupported: true,
    });
    expect(actions).toEqual([]);
  });
});

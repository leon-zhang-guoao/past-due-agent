// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import { ALL_TOOLS, buildTools, getToolPermission } from "../../apps/agent/src/harness/tools";
import { TestSandbox } from "../../apps/agent/src/runtime/sandbox";

const executeOptions = { toolCallId: "tool_notification", messages: [] };

function agent(overrides: Record<string, unknown> = {}) {
  return {
    id: "agent_notification",
    name: "Notification Agent",
    model: "claude-sonnet-4-6",
    system: "Send notifications when appropriate.",
    version: 1,
    created_at: "2026-09-12T00:00:00.000Z",
    tools: [{
      type: "agent_toolset_20260401",
      configs: [{ name: "send_notification", enabled: true }],
    }],
    notification_destinations: [{
      id: "release-slack",
      name: "Release channel",
      channel: "slack",
      endpoint_id: "ntf_release",
    }],
    ...overrides,
  };
}

describe("send_notification built-in tool", () => {
  it("is opt-in and absent until the runtime delivery capability is available", async () => {
    const selected = agent();
    expect((await buildTools(selected, new TestSandbox())).send_notification).toBeUndefined();

    const disabled = agent({ tools: [{ type: "agent_toolset_20260401" }] });
    const available = await buildTools(disabled, new TestSandbox(), { sendNotification: vi.fn() });
    expect(available.send_notification).toBeUndefined();
  });

  it("delivers only a destination bound to the agent and returns a safe receipt", async () => {
    const sendNotification = vi.fn(async (input) => ({
      channel: input.destination.channel,
      destination_id: input.destination.id,
      delivered: true,
    }));
    const tools = await buildTools(agent(), new TestSandbox(), { sendNotification, preserveAlwaysAskExecute: true });

    const receipt = await tools.send_notification.execute({
      destination_id: "release-slack",
      subject: "Release complete",
      message: "Version 1.4.0 is ready.",
    }, executeOptions);

    expect(sendNotification).toHaveBeenCalledWith({
      destination: {
        id: "release-slack",
        name: "Release channel",
        channel: "slack",
        endpoint_id: "ntf_release",
      },
      subject: "Release complete",
      message: "Version 1.4.0 is ready.",
    });
    expect(receipt).toEqual({ channel: "slack", destination_id: "release-slack", delivered: true });
  });

  it("rejects an unbound destination without invoking delivery", async () => {
    const sendNotification = vi.fn();
    const tools = await buildTools(agent(), new TestSandbox(), { sendNotification, preserveAlwaysAskExecute: true });

    const result = await tools.send_notification.execute({
      destination_id: "ntf_unbound",
      subject: "Do not send",
      message: "This must not leave the workspace.",
    }, executeOptions);

    expect(result).toContain("Error: Notification destination is not bound to this agent.");
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("is classified as a built-in tool", () => {
    expect(ALL_TOOLS).toContain("send_notification");
  });

  it("requires confirmation unless that specific tool is explicitly allowed", () => {
    expect(getToolPermission(agent(), "send_notification")).toBe("always_ask");
    expect(getToolPermission(agent({
      tools: [{
        type: "agent_toolset_20260401",
        configs: [{ name: "send_notification", enabled: true, permission_policy: { type: "always_allow" } }],
      }],
    }), "send_notification")).toBe("always_allow");
  });
});

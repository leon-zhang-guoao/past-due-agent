import { describe, expect, it } from "vitest";
import {
  agentPreparationStage,
  isNewerSessionStatusEvent,
  nextAwaitingAgentActivity,
  shouldShowAgentBusyIndicator,
} from "./agent-activity";

describe("nextAwaitingAgentActivity", () => {
  it("keeps Thinking visible until the first visible agent activity", () => {
    let awaiting = nextAwaitingAgentActivity(false, "user.message");
    expect(awaiting).toBe(true);

    awaiting = nextAwaitingAgentActivity(awaiting, "session.status_running");
    expect(awaiting).toBe(true);

    awaiting = nextAwaitingAgentActivity(awaiting, "agent.tool_use");
    expect(awaiting).toBe(false);
  });

  it("starts Thinking again after a tool result until the next response", () => {
    let awaiting = nextAwaitingAgentActivity(false, "agent.tool_result");
    expect(awaiting).toBe(true);

    awaiting = nextAwaitingAgentActivity(awaiting, "agent.message_stream_start");
    expect(awaiting).toBe(false);
  });

  it("clears Thinking when a turn terminates without visible output", () => {
    expect(nextAwaitingAgentActivity(true, "session.status_idle")).toBe(false);
    expect(nextAwaitingAgentActivity(true, "session.error")).toBe(false);
  });

  it("never leaves Thinking behind after the current turn reaches idle", () => {
    expect(shouldShowAgentBusyIndicator({
      turnIsTerminal: true,
      awaitingAgentActivity: false,
      hasProvisioningActivity: false,
      hasModelActivity: true,
      status: "idle",
      sending: false,
      hasLocalPending: false,
      hasPendingOutbox: true,
      hasStreams: false,
      hasThinkingStreams: false,
      hasToolInputStreams: false,
    })).toBe(false);
  });

  it("shows activity after returning to a session whose history says it is running", () => {
    expect(shouldShowAgentBusyIndicator({
      turnIsTerminal: true, // local turn state resets when the detail page mounts
      awaitingAgentActivity: false,
      hasProvisioningActivity: false,
      hasModelActivity: false,
      status: "running", // restored from the durable session event log
      sending: false,
      hasLocalPending: false,
      hasPendingOutbox: false,
      hasStreams: false,
      hasThinkingStreams: false,
      hasToolInputStreams: false,
    })).toBe(true);
  });
});

describe("isNewerSessionStatusEvent", () => {
  it("keeps a completed session idle when an older running event arrives later", () => {
    expect(isNewerSessionStatusEvent(1_056, 16)).toBe(false);
    expect(isNewerSessionStatusEvent(16, 1_056)).toBe(true);
    expect(isNewerSessionStatusEvent(1_056, 1_056)).toBe(false);
  });
});

describe("agentPreparationStage", () => {
  it("names each observable step between submission and first tool use", () => {
    expect([
      "user.message",
      "session.status_running",
      "session.harness_configured",
      "session.harness_tools_visible",
      "span.model_request_start",
      "span.model_request_end",
    ].map(agentPreparationStage)).toEqual([
      "Waiting for session to start",
      "Preparing agent",
      "Configuring harness tools",
      "Preparing model request",
      "Waiting for model response",
      "Processing model response",
    ]);
  });
});

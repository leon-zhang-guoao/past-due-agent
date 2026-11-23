/**
 * Console-only activity state for the gap between a user turn being promoted
 * and the harness producing its next visible response or tool invocation.
 * This deliberately does not depend on session.status timing.
 */
export function nextAwaitingAgentActivity(
  current: boolean,
  eventType: string,
): boolean {
  switch (eventType) {
    case "user.message":
    case "agent.tool_result":
    case "agent.mcp_tool_result":
      return true;

    case "agent.message_stream_start":
    case "agent.thinking_stream_start":
    case "agent.tool_use_input_stream_start":
    case "agent.message":
    case "agent.thinking":
    case "agent.tool_use":
    case "agent.mcp_tool_use":
    case "agent.custom_tool_use":
    case "session.status_idle":
    case "session.status_terminated":
    case "session.error":
    case "user.interrupt":
      return false;

    default:
      return current;
  }
}

/** History pages and SSE replay may arrive out of order. Older lifecycle
 * events must not replace a newer session status in the detail header. */
export function isNewerSessionStatusEvent(latestSeq: number, incomingSeq: number | undefined): boolean {
  return incomingSeq === undefined || incomingSeq > latestSeq;
}

/** A truthful status for the otherwise silent gap before an Agent emits a
 * message or tool call. These are stages, not estimates of remaining time. */
export function agentPreparationStage(eventType: string): string | null {
  switch (eventType) {
    case "user.message": return "Waiting for session to start";
    case "session.status_running": return "Preparing agent";
    case "session.harness_configured": return "Configuring harness tools";
    case "session.harness_tools_visible": return "Preparing model request";
    case "span.model_request_start": return "Waiting for model response";
    case "span.model_request_end": return "Processing model response";
    default: return null;
  }
}

/** A terminal turn wins over stale client-side queue state. The queue is
 * eventually-consistent with SSE, so it cannot be allowed to resurrect a
 * Thinking indicator after the server has declared the turn idle. */
export function shouldShowAgentBusyIndicator(input: {
  turnIsTerminal: boolean;
  awaitingAgentActivity: boolean;
  hasProvisioningActivity: boolean;
  hasModelActivity: boolean;
  status: string;
  sending: boolean;
  hasLocalPending: boolean;
  hasPendingOutbox: boolean;
  hasStreams: boolean;
  hasThinkingStreams: boolean;
  hasToolInputStreams: boolean;
}): boolean {
  // Local turn state resets when the detail page remounts. The durable
  // running status reconstructed from history is authoritative in that case.
  if (input.turnIsTerminal && input.status !== "running") return false;
  if (input.hasStreams || input.hasThinkingStreams || input.hasToolInputStreams) return false;
  return input.hasProvisioningActivity
    || input.hasModelActivity
    || input.awaitingAgentActivity
    || input.status === "running"
    || input.sending
    || input.hasLocalPending
    || input.hasPendingOutbox;
}

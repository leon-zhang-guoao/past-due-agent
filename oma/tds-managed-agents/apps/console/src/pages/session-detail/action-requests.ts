import type { Event } from "../../lib/events";
import type { ActionRendererSpec } from "./action-renderers";

/**
 * Console's read model for a human action. It deliberately describes the
 * request, not the backend protocol used to submit it. That keeps Session,
 * Eval, and Workflow adapters independent while sharing one UI module.
 */
export type ActionRequestStatus = "awaiting" | "submitted";

export interface ActionDecision {
  id: string;
  label: string;
  tone: "primary" | "destructive";
  requiresComment?: boolean;
}

export interface ActionRequest {
  id: string;
  kind: "tool_confirmation" | "custom_tool_result" | "workflow_approval" | "evaluation_review";
  status: ActionRequestStatus;
  title: string;
  description: string;
  sessionThreadId?: string;
  toolUseId?: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  harnessId?: string;
  supported?: boolean;
  canSubmit?: boolean;
  renderer?: ActionRendererSpec;
  decisions: readonly ActionDecision[];
}

const TOOL_CONFIRMATION_DECISIONS: readonly ActionDecision[] = [
  { id: "allow", label: "Approve and run", tone: "primary" },
  { id: "deny", label: "Deny", tone: "destructive", requiresComment: true },
];

const CUSTOM_TOOL_RESULT_DECISIONS: readonly ActionDecision[] = [
  { id: "submit", label: "Submit result", tone: "primary" },
];

type ToolUseEvent = Event & {
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  session_thread_id?: string;
};

/**
 * Converts canonical Session events into action requests. The status_idle
 * fallback makes old trajectories actionable while all current runtimes move
 * to the explicit session.requires_action signal.
 */
export function deriveActionRequests(input: {
  events: readonly Event[];
  harnessId: string;
  toolConfirmationSupported: boolean;
}): ActionRequest[] {
  const requestedToolUseIds = new Set<string>();
  const requestedCustomToolUseIds = new Set<string>();
  const renderers = new Map<string, ActionRendererSpec>();

  for (const event of input.events) {
    if (event.type === "session.requires_action") {
      const action = event as Event & {
        action_type?: unknown;
        tool_use_id?: unknown;
        renderer?: unknown;
      };
      if (typeof action.tool_use_id === "string") {
        const renderer = toActionRendererSpec(action.renderer);
        if (renderer) renderers.set(action.tool_use_id, renderer);
      }
      if (action.action_type === "tool_confirmation" && typeof action.tool_use_id === "string") {
        requestedToolUseIds.add(action.tool_use_id);
      }
      if (action.action_type === "custom_tool_result" && typeof action.tool_use_id === "string") {
        requestedCustomToolUseIds.add(action.tool_use_id);
      }
      continue;
    }

    if (event.type === "session.status_idle") {
      const reason = event.stop_reason as {
        type?: unknown;
        action_type?: unknown;
        event_ids?: unknown;
      } | undefined;
      if (reason?.type !== "requires_action") continue;
      for (const id of Array.isArray(reason.event_ids) ? reason.event_ids : []) {
        if (typeof id !== "string") continue;
        if (reason.action_type === "tool_confirmation") requestedToolUseIds.add(id);
        if (reason.action_type === "custom_tool_result") requestedCustomToolUseIds.add(id);
      }
    }
  }

  const requests: ActionRequest[] = [];
  for (const toolUseId of requestedToolUseIds) {
    const toolUse = [...input.events].reverse().find((event) =>
      (event.type === "agent.tool_use" || event.type === "agent.mcp_tool_use") &&
      event.id === toolUseId,
    ) as ToolUseEvent | undefined;
    if (!toolUse) continue;

    const resolved = input.events.some((event) =>
      (event.type === "agent.tool_result" && event.tool_use_id === toolUseId) ||
      (event.type === "agent.mcp_tool_result" && event.mcp_tool_use_id === toolUseId),
    );
    if (resolved) continue;

    const confirmation = [...input.events].reverse().find((event) =>
      event.type === "user.tool_confirmation" && event.tool_use_id === toolUseId,
    );
    const threadId = toolUse.session_thread_id ?? "sthr_primary";
    const toolName = toolUse.name ?? "tool";
    requests.push({
      id: toolUseId,
      kind: "tool_confirmation",
      status: confirmation ? "submitted" : "awaiting",
      title: `Approve ${toolName}`,
      description: "This action is waiting for an operator decision before it can run.",
      sessionThreadId: threadId,
      toolUseId,
      toolName,
      toolInput: toolUse.input ?? {},
      harnessId: input.harnessId,
      supported: input.toolConfirmationSupported,
      decisions: TOOL_CONFIRMATION_DECISIONS,
      renderer: renderers.get(toolUseId),
    });
  }

  for (const toolUseId of requestedCustomToolUseIds) {
    const toolUse = [...input.events].reverse().find((event) =>
      event.type === "agent.custom_tool_use" && event.id === toolUseId,
    ) as ToolUseEvent | undefined;
    if (!toolUse) continue;
    const resolved = input.events.some((event) =>
      event.type === "agent.tool_result" && event.tool_use_id === toolUseId,
    );
    if (resolved) continue;
    const submission = [...input.events].reverse().find((event) =>
      event.type === "user.custom_tool_result"
        && (event as Event & { custom_tool_use_id?: unknown }).custom_tool_use_id === toolUseId,
    );
    requests.push({
      id: toolUseId,
      kind: "custom_tool_result",
      status: submission ? "submitted" : "awaiting",
      title: `Provide result for ${toolUse.name ?? "custom tool"}`,
      description: "This custom tool is waiting for an operator or integrated application to provide its result.",
      sessionThreadId: toolUse.session_thread_id ?? "sthr_primary",
      toolUseId,
      toolName: toolUse.name ?? "custom tool",
      toolInput: toolUse.input ?? {},
      harnessId: input.harnessId,
      supported: true,
      decisions: CUSTOM_TOOL_RESULT_DECISIONS,
      renderer: renderers.get(toolUseId),
    });
  }

  return requests;
}

function toActionRendererSpec(value: unknown): ActionRendererSpec | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const renderer = value as Record<string, unknown>;
  if (!(typeof renderer.id === "string"
    && typeof renderer.version === "string"
    && (renderer.mode === "evidence" || renderer.mode === "form")
    && "payload" in renderer)) return undefined;
  return renderer as unknown as ActionRendererSpec;
}

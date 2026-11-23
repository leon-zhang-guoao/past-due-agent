import type { SessionEvent } from "@open-managed-agents/shared";

const isResult = (event: SessionEvent) => event.type === "agent.tool_result" || event.type === "agent.mcp_tool_result";
const isCall = (event: SessionEvent) => event.type === "agent.tool_use" || event.type === "agent.mcp_tool_use" || event.type === "agent.custom_tool_use";

/** Restore SDK message grouping for historical interleaved tool execution.
 * Within a model step assistant parts keep their relative order, followed by
 * results in completion order. The event log itself is never changed.
 * Older histories without spans are bounded by overlapping call transactions.
 */
export function orderModelStepEvents(events: SessionEvent[]): SessionEvent[] {
  const ordered: SessionEvent[] = [];
  let buffered: SessionEvent[] = [];
  const pending = new Set<string>();
  let explicitStep = false;
  let thread: string | undefined;
  const flush = () => {
    ordered.push(...buffered.filter((event) => !isResult(event)));
    ordered.push(...buffered.filter(isResult));
    buffered = [];
    pending.clear();
  };
  for (const event of events) {
    const eventThread = (event as { session_thread_id?: string }).session_thread_id ?? "sthr_primary";
    const boundary = event.type.startsWith("user.") ||
      event.type === "agent.thread_context_compacted" ||
      event.type === "span.model_request_start" || event.type === "span.model_request_end" ||
      event.type.startsWith("session.status_") || event.type === "session.error";
    if (boundary || (thread !== undefined && thread !== eventThread)) {
      flush();
      explicitStep = event.type === "span.model_request_start";
    }
    thread = eventThread;
    if (boundary) {
      ordered.push(event);
      continue;
    }
    if (explicitStep || buffered.length || isCall(event)) {
      buffered.push(event);
      if (isCall(event)) pending.add((event as { id: string }).id);
      if (isResult(event)) {
        const id = event.type === "agent.tool_result" ? event.tool_use_id : (event as { mcp_tool_use_id: string }).mcp_tool_use_id;
        pending.delete(id);
        if (!explicitStep && pending.size === 0) flush();
      }
    } else {
      ordered.push(event);
    }
  }
  flush();
  return ordered;
}

type ToolCall = Extract<SessionEvent, { type: "agent.tool_use" | "agent.mcp_tool_use" | "agent.custom_tool_use" }>;
type ToolResult = Extract<SessionEvent, { type: "agent.tool_result" | "agent.mcp_tool_result" }>;

function threadId(event: SessionEvent): string {
  return (event as { session_thread_id?: string }).session_thread_id ?? "sthr_primary";
}

/**
 * Produce provider-visible tool batches from durable events. Observability and
 * approval events may sit between a call and its result. A regular user message
 * recorded during that interval is replayed after the completed batch.
 */
export function projectToolHistory(events: SessionEvent[]): SessionEvent[] {
  const visible = events.filter((event) => (event as { cancelled_at_ms?: number }).cancelled_at_ms == null);
  const ordered = orderModelStepEvents(visible);
  const pending = new Map<string, Map<string, ToolCall>>();
  const seen = new Map<string, Set<string>>();
  const matched = new Map<ToolCall, { event: ToolResult; index: number }>();
  for (const [index, event] of visible.entries()) {
    const thread = threadId(event);
    if (event.type === "user.interrupt") {
      for (const call of pending.get(thread)?.values() ?? []) {
        const content = "Tool call interrupted before its result was recorded. Execution outcome is unknown.";
        const result: ToolResult & { is_error?: boolean } = call.type === "agent.mcp_tool_use"
          ? { type: "agent.mcp_tool_result", mcp_tool_use_id: call.id, content, is_error: true }
          : { type: "agent.tool_result", tool_use_id: call.id, content, is_error: true };
        matched.set(call, { event: result, index });
      }
    }
    if (event.type === "user.interrupt" || (event.type === "agent.thread_context_compacted" &&
      event.summary?.some((part) => part.type !== "text" || part.text.trim()))) {
      pending.delete(thread);
      seen.delete(thread);
    }
    if (isCall(event)) {
      const call = event as ToolCall;
      let calls = pending.get(thread);
      if (!calls) pending.set(thread, calls = new Map());
      let ids = seen.get(thread);
      if (!ids) seen.set(thread, ids = new Set());
      if (!ids.has(call.id)) {
        calls.set(call.id, call);
        ids.add(call.id);
      }
    } else if (isResult(event)) {
      const result = event as ToolResult;
      const id = result.type === "agent.mcp_tool_result" ? result.mcp_tool_use_id : result.tool_use_id;
      const calls = pending.get(thread);
      const call = calls?.get(id);
      if (call && (result.type !== "agent.mcp_tool_result" || call.type === "agent.mcp_tool_use")) {
        // Older Strands versions persisted MCP results in the built-in family.
        const normalized: ToolResult = call.type === "agent.mcp_tool_use" && result.type === "agent.tool_result"
          ? { ...result, type: "agent.mcp_tool_result", mcp_tool_use_id: id,
              content: typeof result.content === "string" ? result.content
                : result.content.map((block) => block.type === "text" ? block.text : `[${block.type}]`).join("\n") }
          : result;
        matched.set(call, { event: normalized, index });
        calls!.delete(id);
      }
    }
  }

  const projected: SessionEvent[] = [];
  const sourceIndex = new Map(visible.map((event, index) => [event, index]));
  let batch: Array<{ event: ToolResult; index: number }> = [];
  let waitingFor = new Set<number>();
  let deferred: SessionEvent[] = [];
  let batchThread: string | undefined;
  const runningThreads = new Set<string>();
  let explicitStepThread: string | undefined;
  const flush = () => {
    for (const result of batch.sort((a, b) => a.index - b.index)) projected.push(result.event);
    projected.push(...deferred);
    batch = [];
    waitingFor = new Set();
    deferred = [];
    batchThread = undefined;
  };
  for (const event of ordered) {
    const thread = threadId(event);
    if (event.type === "session.status_running") runningThreads.add(thread);
    if (event.type === "session.status_idle" || event.type === "session.error" || event.type === "user.interrupt") runningThreads.delete(thread);
    if (event.type === "span.model_request_start") explicitStepThread = thread;
    if (event.type === "span.model_request_end" && explicitStepThread === thread) explicitStepThread = undefined;
    const modelVisible = isCall(event) || isResult(event) ||
      event.type === "agent.message" || event.type === "agent.thinking" || event.type === "user.message";
    if (modelVisible && batchThread !== undefined && threadId(event) !== batchThread) flush();
    if (isCall(event)) {
      const result = matched.get(event as ToolCall);
      if (result) {
        projected.push(event);
        batch.push(result);
        waitingFor.add(result.index);
        batchThread = threadId(event);
      }
    } else if (isResult(event)) {
      if (waitingFor.delete(sourceIndex.get(event)!) && waitingFor.size === 0) flush();
    } else if (event.type === "user.message" && (runningThreads.has(thread) || explicitStepThread === thread) &&
      [...waitingFor].some((index) => index > sourceIndex.get(event)!)) {
      deferred.push(event);
    } else {
      if (event.type === "user.message" || event.type === "user.interrupt" ||
        event.type === "agent.thread_context_compacted" || event.type === "span.model_request_start" ||
        event.type === "span.model_request_end" || event.type.startsWith("session.status_") ||
        event.type === "session.error") flush();
      projected.push(event);
    }
  }
  flush();
  return projected;
}

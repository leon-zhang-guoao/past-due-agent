export interface TimedSessionEvent { type: string; ts: number | string; data: Record<string, unknown> | string; }
export interface TrialPerformance { model_ms: number; model_requests: number; sandbox_ms: number; sandbox_operations: number; mcp_ms: number; mcp_calls: number; }

/** Projects only explicit start/result pairs. Event timestamps remain the
 * source of truth; unpaired or malformed spans are deliberately omitted. */
export function projectTrialPerformance(events: TimedSessionEvent[]): TrialPerformance {
  const result: TrialPerformance = { model_ms: 0, model_requests: 0, sandbox_ms: 0, sandbox_operations: 0, mcp_ms: 0, mcp_calls: 0 };
  const starts = new Map<string, number>();
  for (const rawEvent of events) {
    const ts = typeof rawEvent.ts === "number" ? rawEvent.ts : Number(rawEvent.ts);
    const data = parseEventData(rawEvent.data);
    const id = data?.id ?? data?.tool_use_id ?? data?.mcp_tool_use_id;
    if (!id || !Number.isFinite(ts)) continue;
    if (rawEvent.type === "span.model_request_start") starts.set(`model:${id}`, ts);
    if (rawEvent.type === "agent.tool_use") starts.set(`sandbox:${id}`, ts);
    if (rawEvent.type === "agent.mcp_tool_use") starts.set(`mcp:${id}`, ts);
    const category = rawEvent.type === "span.model_request_end" ? "model" : rawEvent.type === "agent.tool_result" ? "sandbox" : rawEvent.type === "agent.mcp_tool_result" ? "mcp" : undefined;
    if (!category) continue;
    const start = starts.get(`${category}:${id}`);
    if (start === undefined || ts < start) continue;
    const duration = ts - start;
    if (category === "model") { result.model_ms += duration; result.model_requests++; }
    if (category === "sandbox") { result.sandbox_ms += duration; result.sandbox_operations++; }
    if (category === "mcp") { result.mcp_ms += duration; result.mcp_calls++; }
  }
  return result;
}

function parseEventData(value: TimedSessionEvent["data"]): Record<string, unknown> | null {
  if (value && typeof value === "object") return value;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

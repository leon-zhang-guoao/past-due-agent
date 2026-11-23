import type { Event } from "./events";

/**
 * Session event categories used by SessionDetail's filter tabs and the
 * new EventsView master/detail panel. Categories are broad — the tab
 * bar surfaces ~5 buttons, not one per wire type — so operators can
 * narrow the timeline quickly without a 20-item dropdown.
 *
 * Categorization is by `event.type` prefix + a few known-suffix rules:
 *   user.*         → "user"    (user.message, user.interrupt, user.tool_confirmation, …)
 *   agent.thinking → "agent"   (reasoning belongs with the agent's own talk)
 *   agent.message* → "agent"
 *   agent.*tool*   → "tool"    (tool_use / tool_result / mcp_ / custom_ variants)
 *   session.error  → "error"
 *   session.*      → "system"  (status_*, thread_created, warning, …)
 *   span.*         → "system"  (observability spans — model_request, outcome_eval)
 *   system.*       → "system"  (pending-queue notifications)
 *   anything else  → "system"  (defensive fallback — new server events default here)
 */
export type EventCategory = "user" | "agent" | "tool" | "error" | "system";

export const EVENT_CATEGORIES: readonly EventCategory[] = [
  "user",
  "agent",
  "tool",
  "error",
  "system",
] as const;

/** Human-friendly label for a category. Used by filter tab buttons and
 *  the EventsView left-panel badge next to each event row. */
export const CATEGORY_LABELS: Record<EventCategory, string> = {
  user: "User",
  agent: "Agent",
  tool: "Tool",
  error: "Error",
  system: "System",
};

/** Tailwind color classes for the category badge. Uses the OMA palette
 *  tokens already declared in the console's theme; no bespoke colors. */
export const CATEGORY_COLORS: Record<EventCategory, string> = {
  user: "bg-brand-subtle text-brand",
  agent: "bg-info-subtle text-info",
  tool: "bg-accent-violet-subtle text-accent-violet",
  error: "bg-danger-subtle text-danger",
  system: "bg-bg-surface text-fg-muted",
};

/** Map a wire event to its display category. Kept pure + synchronous so
 *  callers can invoke it inside a filter/map without memo dance. */
export function classifyEvent(event: Event): EventCategory {
  const t = event.type ?? "";

  if (t === "session.error") return "error";
  if (t.startsWith("user.")) return "user";

  // Tool-shaped agent events. Covers built-in, MCP, and custom tool
  // both use + result variants, plus the streaming input frames.
  if (
    t === "agent.tool_use" ||
    t === "agent.tool_result" ||
    t === "agent.mcp_tool_use" ||
    t === "agent.mcp_tool_result" ||
    t === "agent.custom_tool_use" ||
    t === "agent.tool_use_input_stream_start" ||
    t === "agent.tool_use_input_chunk" ||
    t === "agent.tool_use_input_stream_end"
  ) {
    return "tool";
  }

  // Everything else agent.* is the agent's own talk (message + thinking
  // + their stream frames).
  if (t.startsWith("agent.")) return "agent";

  // session.warning / status_* / thread_created / etc. → system chatter
  if (t.startsWith("session.")) return "system";
  // span.model_request_* / span.outcome_evaluation_* etc.
  if (t.startsWith("span.")) return "system";
  // system.user_message_pending / _promoted / _cancelled
  if (t.startsWith("system.")) return "system";

  // Unknown / future event type. Route to system so it stays visible
  // via the "System" tab without polluting the higher-signal tabs.
  return "system";
}

/**
 * Group counts across an event list. Returns a full record — categories
 * with zero events get 0 rather than being omitted — so the filter tabs
 * can render a stable "All / User (0) / Agent (12) / …" bar without
 * conditional keys.
 */
export function countByCategory(events: readonly Event[]): Record<EventCategory, number> {
  const counts: Record<EventCategory, number> = {
    user: 0,
    agent: 0,
    tool: 0,
    error: 0,
    system: 0,
  };
  for (const e of events) {
    counts[classifyEvent(e)]++;
  }
  return counts;
}

/**
 * Filter an event list by category. `null` = show all (no filter);
 * pass a category to keep only events of that type. Preserves the
 * original array order so caller-side seq/ts ordering carries through.
 */
export function filterByCategory(
  events: readonly Event[],
  category: EventCategory | null,
): Event[] {
  if (!category) return [...events];
  return events.filter((e) => classifyEvent(e) === category);
}

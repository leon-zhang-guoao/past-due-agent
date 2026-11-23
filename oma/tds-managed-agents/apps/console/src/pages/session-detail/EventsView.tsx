import { useMemo, useState } from "react";
import type { Event } from "../../lib/events";
import { classifyEvent, CATEGORY_COLORS, CATEGORY_LABELS } from "../../lib/event-classify";
import { CodeBlock } from "../../components/ai-elements/code-block";

/**
 * Master/detail events browser. Complementary to the Conversation and
 * Timeline views — those render events into semantic UI (chat bubbles,
 * span waterfalls); this one exposes the raw wire event for debugging
 * and audit.
 *
 * Layout:
 *   ┌────────────────────┬─────────────────────────────┐
 *   │ event list (left)  │  detail panel (right)       │
 *   │ - type badge       │  - Preview vs Raw JSON tab  │
 *   │ - timestamp        │  - full event payload       │
 *   │ - one-line summary │                             │
 *   └────────────────────┴─────────────────────────────┘
 *
 * Parent (SessionDetail) is responsible for filter-by-category —
 * this component just consumes the pre-filtered array so the filter
 * state stays shared with the Conversation + Timeline views.
 */
export function EventsView({ events }: { events: Event[] }) {
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [detailMode, setDetailMode] = useState<"preview" | "raw">("preview");

  // Clamp the selected index whenever the events array shrinks (filter
  // change, session reset). Rebinds on every render but the map avoids
  // an out-of-range read hitting the detail panel.
  const clampedIdx = Math.min(selectedIdx, Math.max(0, events.length - 1));
  const selected = events.length > 0 ? events[clampedIdx] : null;

  // Stable id generator — server-stamped `id` (sevt_*) wins, seq is the
  // fallback for legacy events that pre-date stamping, and index-based
  // synthesis is the last resort. Same pattern used in SessionDetail's
  // Conversation view keyer.
  const rowKey = (e: Event, i: number) =>
    (e as { id?: string }).id ?? (e as { seq?: number }).seq ?? `${e.type}-${i}`;

  return (
    <div className="flex-1 flex min-h-0">
      {/* Left panel — event list. Fixed width so long payloads on the
          right don't push it around; scrolls internally when the list
          overflows the viewport. */}
      <div className="w-80 shrink-0 overflow-y-auto border-r border-border">
        {events.length === 0 ? (
          <div className="p-6 text-sm text-fg-subtle">
            No events match the current filter.
          </div>
        ) : (
          <ul role="listbox" aria-label="Session events">
            {events.map((e, i) => (
              <EventRow
                key={rowKey(e, i)}
                event={e}
                active={i === clampedIdx}
                onSelect={() => {
                  setSelectedIdx(i);
                  // Reset detail mode when switching events so the user
                  // isn't dropped into raw JSON they didn't ask for on
                  // the previous one.
                  setDetailMode("preview");
                }}
              />
            ))}
          </ul>
        )}
      </div>

      {/* Right panel — detail view. Header row switches between the
          Preview (semantic, one-line summary + payload highlights) and
          Raw JSON (full pretty-printed payload) modes. */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {selected ? (
          <>
            <DetailHeader
              event={selected}
              mode={detailMode}
              onModeChange={setDetailMode}
            />
            <div className="flex-1 overflow-y-auto p-4">
              {detailMode === "raw" ? (
                <CodeBlock
                  code={JSON.stringify(selected, null, 2)}
                  language="json"
                />
              ) : (
                <EventPreview event={selected} />
              )}
            </div>
          </>
        ) : (
          <div className="p-6 text-sm text-fg-subtle">
            Select an event to inspect.
          </div>
        )}
      </div>
    </div>
  );
}

/** One row in the left-panel event list. Category badge + timestamp +
 *  one-line summary. Active row gets an accent background so the user
 *  always knows what the right panel is showing. */
function EventRow({
  event,
  active,
  onSelect,
}: {
  event: Event;
  active: boolean;
  onSelect: () => void;
}) {
  const cat = classifyEvent(event);
  const summary = eventSummary(event);
  const ts = event.ts ? new Date(event.ts) : null;

  return (
    <li>
      <button
        type="button"
        role="option"
        aria-selected={active}
        onClick={onSelect}
        className={`w-full text-left px-3 py-2 border-b border-border/40 transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
          active
            ? "bg-bg-surface"
            : "hover:bg-bg-surface/60"
        }`}
      >
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider ${CATEGORY_COLORS[cat]}`}
          >
            {CATEGORY_LABELS[cat]}
          </span>
          <span className="font-mono text-[11px] text-fg-subtle truncate">
            {event.type}
          </span>
          {ts && (
            <span
              className="ml-auto text-[11px] text-fg-subtle shrink-0"
              title={ts.toLocaleString()}
            >
              {ts.toLocaleTimeString()}
            </span>
          )}
        </div>
        {summary && (
          <div className="mt-1 text-xs text-fg-muted truncate">{summary}</div>
        )}
      </button>
    </li>
  );
}

/** Detail-panel header: event.type + Preview/Raw toggle. */
function DetailHeader({
  event,
  mode,
  onModeChange,
}: {
  event: Event;
  mode: "preview" | "raw";
  onModeChange: (m: "preview" | "raw") => void;
}) {
  const cat = classifyEvent(event);
  return (
    <div className="px-4 py-3 border-b border-border flex items-center gap-3 shrink-0">
      <span
        className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${CATEGORY_COLORS[cat]}`}
      >
        {CATEGORY_LABELS[cat]}
      </span>
      <span className="font-mono text-sm text-fg truncate">{event.type}</span>
      <div className="ml-auto flex items-center gap-0.5 bg-bg-surface rounded-md p-0.5 shrink-0">
        {(["preview", "raw"] as const).map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => onModeChange(m)}
            className={`inline-flex items-center justify-center px-2 py-1 text-xs rounded transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
              mode === m
                ? "bg-bg text-fg font-medium shadow-sm"
                : "text-fg-muted hover:text-fg"
            }`}
          >
            {m === "preview" ? "Preview" : "Raw JSON"}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Preview mode: pulls the semantically-most-interesting fields out
 *  of the event and lays them out as a labeled property grid, then
 *  offers the full payload as a collapsible CodeBlock below. This
 *  is the "human-readable" cousin of the Raw JSON view. */
function EventPreview({ event }: { event: Event }) {
  const highlights = useMemo(() => extractHighlights(event), [event]);
  return (
    <div className="space-y-4 max-w-4xl">
      {/* Highlights property grid — only rendered when we found at
          least one meaningful field. Otherwise fall straight through
          to the raw payload below (no empty placeholder). */}
      {highlights.length > 0 && (
        <div className="grid grid-cols-[140px_1fr] gap-x-4 gap-y-2 text-sm">
          {highlights.map(({ label, value }) => (
            <div key={label} className="contents">
              <span className="text-fg-muted">{label}</span>
              <span className="text-fg break-words">{value}</span>
            </div>
          ))}
        </div>
      )}

      {/* Full payload as JSON — kept in Preview mode so operators can
          still see everything without switching tabs, but visually
          de-emphasized (smaller heading, no expand affordance since
          CodeBlock scrolls internally). */}
      <div>
        <h3 className="text-xs uppercase tracking-wider text-fg-subtle mb-1.5">
          Payload
        </h3>
        <CodeBlock code={JSON.stringify(event, null, 2)} language="json" />
      </div>
    </div>
  );
}

/** One-line summary of an event, used in the left-panel row body. Best-
 *  effort — returns "" when there's nothing useful to say (in which
 *  case the row is just badge + type + timestamp). */
function eventSummary(event: Event): string {
  const t = event.type ?? "";

  // user.message / agent.message → first text block preview
  if (t === "user.message" || t === "agent.message") {
    const txt = Array.isArray(event.content)
      ? event.content.find((c) => c.type === "text")?.text ?? ""
      : "";
    return txt.slice(0, 120);
  }

  // Tool events → tool name + optional MCP server
  if (t === "agent.tool_use" || t === "agent.custom_tool_use") {
    return String(event.name ?? "tool");
  }
  if (t === "agent.mcp_tool_use") {
    const server = (event as { mcp_server_name?: string }).mcp_server_name;
    const name = event.name ?? "tool";
    return server ? `${server} · ${name}` : String(name);
  }
  if (t === "agent.tool_result" || t === "agent.mcp_tool_result") {
    const id = event.tool_use_id ?? event.mcp_tool_use_id ?? "";
    return id ? `→ ${id}` : "";
  }

  // Errors / warnings → the message field
  if (t === "session.error") return String(event.error ?? "");
  if (t === "session.warning") return String(event.message ?? "");

  // Thinking → text preview
  if (t === "agent.thinking") {
    const txt = (event as { text?: string }).text;
    return typeof txt === "string" ? txt.slice(0, 120) : "";
  }

  return "";
}

/** Extract labeled highlight fields from an event for the preview grid.
 *  Kept intentionally sparse — the full JSON is shown below, so this
 *  only surfaces the fields worth calling out at a glance. */
function extractHighlights(event: Event): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string }> = [];
  const t = event.type ?? "";

  if (event.id) rows.push({ label: "Event ID", value: String(event.id) });
  if (event.seq !== undefined) rows.push({ label: "Seq", value: String(event.seq) });
  if (event.ts) rows.push({ label: "Timestamp", value: new Date(event.ts).toLocaleString() });
  const executionContext = event.execution_context;
  if (executionContext?.type === "sandbox") {
    rows.push({
      label: "Sandbox",
      value: executionContext.sandbox_name ?? executionContext.sandbox_id,
    });
    rows.push({ label: "Generation", value: String(executionContext.generation) });
    rows.push({ label: "Provider", value: executionContext.provider });
    if (executionContext.worker_id) {
      rows.push({ label: "Worker", value: executionContext.worker_id });
    }
  }

  if (t === "user.message" || t === "agent.message") {
    const txt = Array.isArray(event.content)
      ? event.content.find((c) => c.type === "text")?.text
      : undefined;
    if (txt) rows.push({ label: "Text", value: txt });
    if (event.message_id) rows.push({ label: "Message ID", value: String(event.message_id) });
  }

  if (
    t === "agent.tool_use" ||
    t === "agent.custom_tool_use" ||
    t === "agent.mcp_tool_use"
  ) {
    if (event.name) rows.push({ label: "Tool", value: String(event.name) });
    if ((event as { mcp_server_name?: string }).mcp_server_name) {
      rows.push({
        label: "MCP Server",
        value: String((event as { mcp_server_name?: string }).mcp_server_name),
      });
    }
    if (event.input) {
      rows.push({ label: "Input", value: JSON.stringify(event.input).slice(0, 200) });
    }
  }

  if (t === "agent.tool_result" || t === "agent.mcp_tool_result") {
    const id = event.tool_use_id ?? event.mcp_tool_use_id;
    if (id) rows.push({ label: "Tool Use ID", value: String(id) });
    const isErr = Boolean((event as { is_error?: boolean }).is_error);
    if (isErr) rows.push({ label: "Status", value: "Error" });
  }

  if (t === "session.error" && event.error) {
    rows.push({ label: "Error", value: String(event.error) });
  }
  if (t === "session.warning") {
    if (event.source) rows.push({ label: "Source", value: String(event.source) });
    if (event.message) rows.push({ label: "Message", value: String(event.message) });
  }

  return rows;
}

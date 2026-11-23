type EventIdentity = {
  type: string;
  id?: unknown;
  seq?: unknown;
  content?: unknown;
  tool_use_id?: unknown;
  error?: unknown;
};

/**
 * Stable identity for merging the initial event fetch with SSE delivery.
 *
 * Some user-message events from older/external session producers do not
 * carry an event id, but the event log's sequence number is still unique.
 * Never fall back to content before seq: users are allowed to submit the
 * same text in two distinct turns.
 */
export function sessionEventKey(event: EventIdentity): string {
  if (typeof event.id === "string" && event.id) return `id:${event.id}`;
  if (typeof event.seq === "number") return `seq:${event.seq}`;
  return `legacy:${event.type}:${JSON.stringify(
    event.content ?? event.tool_use_id ?? event.error ?? "",
  ).slice(0, 120)}`;
}

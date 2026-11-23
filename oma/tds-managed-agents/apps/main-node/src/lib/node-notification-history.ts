export interface NotificationEventRow {
  type: string;
  data: string;
}

export type SentNotificationSource =
  | { contentSource: "previous_response"; responseEventSeq: number }
  | { contentSource: "message"; message: string };

/** Find the body source of the most recent successfully delivered notification. */
export function lastDeliveredNotificationSource(rows: NotificationEventRow[]): SentNotificationSource | null {
  const delivered = new Set<string>();
  for (const row of rows) {
    if (row.type === "agent.tool_result") {
      try {
        const event = JSON.parse(row.data) as { tool_use_id?: unknown; content?: unknown; is_error?: unknown };
        if (typeof event.tool_use_id !== "string" || event.is_error === true) continue;
        const content = typeof event.content === "string"
          ? event.content
          : Array.isArray(event.content)
            ? event.content.filter((block) => block?.type === "text").map((block) => block.text).join("")
            : null;
        if (!content) continue;
        const receipt = JSON.parse(content) as { delivered?: unknown };
        if (receipt.delivered === true) delivered.add(event.tool_use_id);
      } catch { /* Ignore malformed or non-notification results. */ }
      continue;
    }
    if (row.type !== "agent.tool_use") continue;
    try {
      const event = JSON.parse(row.data) as { id?: unknown; name?: unknown; input?: Record<string, unknown> };
      if (event.name !== "send_notification" || typeof event.id !== "string" || !delivered.has(event.id)) continue;
      const input = event.input;
      if (input?.content_source === "previous_response" && Number.isInteger(input.response_event_seq) && (input.response_event_seq as number) >= 0) {
        return { contentSource: "previous_response", responseEventSeq: input.response_event_seq as number };
      }
      if (input && (input.content_source === undefined || input.content_source === "message") && typeof input.message === "string" && input.message.trim()) {
        return { contentSource: "message", message: input.message };
      }
    } catch { /* Ignore malformed tool calls. */ }
  }
  return null;
}

import type {
  NormalizedSlackEvent,
  RawEventCallback,
  RawSlackEnvelope,
} from "../webhook/parse";
import { parseWebhook } from "../webhook/parse";

/** The Socket Mode envelope sent by Slack over the app-level WebSocket. */
export interface RawSocketModeEnvelope {
  type: string;
  envelope_id?: string;
  accepts_response_payload?: boolean;
  payload?: unknown;
  reason?: string;
  debug_info?: unknown;
  [key: string]: unknown;
}

export interface SocketModeAck {
  envelope_id: string;
}

export interface SocketModeEvent {
  envelopeId: string;
  event: NormalizedSlackEvent;
}

/**
 * Return the minimal acknowledgement Slack expects for a Socket Mode
 * envelope. ACKs deliberately contain no payload: business processing must
 * happen asynchronously after the ACK has been sent.
 */
export function buildSocketModeAck(
  envelope: RawSocketModeEnvelope,
): SocketModeAck | null {
  return typeof envelope.envelope_id === "string" && envelope.envelope_id.length > 0
    ? { envelope_id: envelope.envelope_id }
    : null;
}

/**
 * Convert an `events_api` Socket Mode envelope to the same normalized event
 * shape consumed by the HTTP Events API path. Unknown envelope types and
 * malformed payloads return null; the caller may still ACK them.
 */
export function parseSocketModeEvent(
  envelope: RawSocketModeEnvelope,
): SocketModeEvent | null {
  if (envelope.type !== "events_api" || typeof envelope.envelope_id !== "string") {
    return null;
  }

  const payload = envelope.payload;
  if (!isEventCallback(payload)) return null;

  const event = parseWebhook(payload);
  return event ? { envelopeId: envelope.envelope_id, event } : null;
}

function isEventCallback(value: unknown): value is RawEventCallback {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record.type === "event_callback" &&
    typeof record.event_id === "string" &&
    typeof record.team_id === "string" &&
    !!record.event &&
    typeof record.event === "object"
  );
}

// Keep the RawSlackEnvelope import in the module's public type graph so
// consumers can use this protocol alongside the existing webhook parser.
export type SocketModePayload = RawSlackEnvelope;

import { describe, expect, it } from "vitest";
import {
  buildSocketModeAck,
  parseSocketModeEvent,
  SlackSocketModeClient,
} from "@open-managed-agents/slack";

describe("Slack Socket Mode protocol", () => {
  it("builds an ACK without echoing the payload", () => {
    expect(buildSocketModeAck({
      type: "events_api",
      envelope_id: "env-1",
      payload: { secret: "must-not-be-echoed" },
    })).toEqual({ envelope_id: "env-1" });
  });

  it("returns null when Slack did not provide an envelope id", () => {
    expect(buildSocketModeAck({ type: "hello" })).toBeNull();
  });

  it("normalizes events_api payloads through the webhook parser", () => {
    const parsed = parseSocketModeEvent({
      type: "events_api",
      envelope_id: "env-2",
      payload: {
        type: "event_callback",
        event_id: "Ev123",
        event_time: 123,
        team_id: "T123",
        api_app_id: "A123",
        event: {
          type: "app_mention",
          user: "U123",
          text: "<@Ubot> hello",
          channel: "C123",
          ts: "1710000000.000001",
        },
      },
    });

    expect(parsed?.envelopeId).toBe("env-2");
    expect(parsed?.event).toMatchObject({
      kind: "app_mention",
      deliveryId: "Ev123",
      workspaceId: "T123",
      channelId: "C123",
      userId: "U123",
    });
  });

  it("ACKs but does not dispatch malformed or non-event envelopes", () => {
    expect(parseSocketModeEvent({
      type: "hello",
      envelope_id: "hello-1",
    })).toBeNull();
    expect(parseSocketModeEvent({
      type: "events_api",
      envelope_id: "env-3",
      payload: { type: "event_callback", team_id: "T123" },
    })).toBeNull();
  });

  it("opens, ACKs, and dispatches events on a Socket Mode connection", async () => {
    let socket: {
      onopen: (() => void) | null;
      onmessage: ((event: { data: string }) => void) | null;
      onclose: (() => void) | null;
      onerror: (() => void) | null;
      send(data: string): void;
      close(): void;
    } | null = null;
    const sent: string[] = [];
    const events: string[] = [];
    const envelopes: Array<{ envelopeType: string; parsed: boolean; eventType: string | null }> = [];
    const client = new SlackSocketModeClient({
      appToken: "xapp-test",
      fetchImpl: (async () => new Response(JSON.stringify({ ok: true, url: "wss://slack.test" }), { status: 200 })) as typeof fetch,
      socketFactory: () => {
        socket = {
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send(data) { sent.push(data); },
          close() {},
        };
        return socket;
      },
      onEvent: ({ event }) => { events.push(event.deliveryId); },
      onEnvelope: ({ envelopeType, parsed, eventType }) => {
        envelopes.push({ envelopeType, parsed, eventType });
      },
    });

    await client.start();
    socket?.onopen?.();
    socket?.onmessage?.({ data: JSON.stringify({
      type: "events_api",
      envelope_id: "env-client",
      payload: {
        type: "event_callback",
        event_id: "Ev-client",
        event_time: 123,
        team_id: "T123",
        api_app_id: "A123",
        event: { type: "app_mention", user: "U123", channel: "C123", text: "hi", ts: "1.2" },
      },
    }) });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sent).toEqual([JSON.stringify({ envelope_id: "env-client" })]);
    expect(events).toEqual(["Ev-client"]);
    expect(envelopes).toEqual([{
      envelopeType: "events_api",
      parsed: true,
      eventType: "app_mention",
    }]);
    client.stop();
  });
});

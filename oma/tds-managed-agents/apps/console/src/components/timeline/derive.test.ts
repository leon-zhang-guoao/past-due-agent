import { describe, expect, it } from "vitest";

import { bucketIntoTurns, deriveSpans, resolveTurnDurationMs } from "./derive";
import type { Event } from "../../lib/events";

describe("deriveSpans model timing", () => {
  it("uses the persisted event timestamps when the payload is JSON text", () => {
    const events: Event[] = [
      {
        type: "span.model_request_start",
        ts: "1757000000",
        data: JSON.stringify({
          id: "model-1",
          processed_at: "2025-08-28T00:00:00.000Z",
        }),
      },
      {
        type: "span.model_first_token",
        ts: "1757000001",
        data: JSON.stringify({
          model_request_start_id: "model-1",
          processed_at: "2025-08-28T00:00:01.200Z",
        }),
      },
      {
        type: "span.model_request_end",
        ts: "1757000002",
        data: JSON.stringify({
          model_request_start_id: "model-1",
          processed_at: "2025-08-28T00:00:05.000Z",
        }),
      },
    ];

    const { spans } = deriveSpans(events);
    const model = spans.find((span) => span.family === "model");

    expect(model?.durationMs).toBe(5_000);
    expect(model?.ttftMs).toBe(1_200);
  });

  it("keeps model and MCP durations on the same millisecond clock", () => {
    const base = Date.parse("2025-08-28T00:00:00.000Z");
    const events: Event[] = [
      { type: "span.model_request_start", id: "model-2", processed_at_ms: base },
      { type: "span.model_first_token", model_request_start_id: "model-2", processed_at_ms: base + 750 },
      { type: "span.model_request_end", model_request_start_id: "model-2", processed_at_ms: base + 2_000 },
      { type: "agent.mcp_tool_use", id: "mcp-1", name: "lookup", processed_at_ms: base + 2_500 },
      { type: "agent.mcp_tool_result", mcp_tool_use_id: "mcp-1", processed_at_ms: base + 5_500 },
    ];

    const { spans } = deriveSpans(events);

    expect(spans.find((span) => span.family === "model")?.durationMs).toBe(2_000);
    expect(spans.find((span) => span.family === "model")?.ttftMs).toBe(750);
    expect(spans.find((span) => span.family === "mcp")?.durationMs).toBe(3_000);
  });

  it("treats numeric millisecond timestamps as milliseconds, not seconds", () => {
    const events: Event[] = [
      { type: "user.message", ts: "1757000000000" },
      { type: "span.model_request_start", ts: "1757000001000", id: "model-3" },
      { type: "span.model_request_end", ts: "1757000006000", model_request_start_id: "model-3" },
      { type: "session.status_idle", ts: "1757000007000" },
    ];

    const turns = bucketIntoTurns(events);
    const { spans } = deriveSpans(events);
    const model = spans.find((span) => span.family === "model");

    expect(turns[0]?.triggerTs).toBe(1_757_000_000_000);
    expect(turns[0]?.endedAt).toBe(1_757_000_007_000);
    expect(model?.durationMs).toBe(5_000);
  });

  it("falls back to span time when turn boundary timestamps are invalid", () => {
    expect(resolveTurnDurationMs({ triggerTs: 2_000, endedAt: 1_000 }, 7_500)).toBe(7_500);
    expect(resolveTurnDurationMs({ triggerTs: 2_000, endedAt: Number.NaN }, 7_500)).toBe(7_500);
    expect(resolveTurnDurationMs({ triggerTs: 2_000, endedAt: 9_500 }, 7_500)).toBe(7_500);
  });
});

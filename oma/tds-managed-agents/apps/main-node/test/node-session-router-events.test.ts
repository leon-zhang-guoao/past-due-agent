import { describe, expect, it } from "vitest";
import { NodeSessionRouter } from "../src/lib/node-session-router.js";

const storedEvents = Array.from({ length: 1_056 }, (_, index) => ({
  type: index === 1_055 ? "session.status_idle" : "agent.tool_result",
  seq: index + 1,
  ts: index + 1,
}));

describe("NodeSessionRouter event history", () => {
  it("returns a cursor so the Console can load the terminal event beyond its first page", async () => {
    const router = new NodeSessionRouter({
      newEventLog: () => ({
        getEventsAsync: async (afterSeq = 0) => storedEvents.filter((event) => event.seq > afterSeq),
      }) as never,
    } as never);

    const first = await router.getEvents("sess-1", { afterSeq: 0, limit: 200 });
    expect(first.has_more).toBe(true);
    expect(first.next_page).toBe("seq_200");

    const last = await router.getEvents("sess-1", { afterSeq: 1_000, limit: 200 });
    expect(last.data.at(-1)?.type).toBe("session.status_idle");
    expect(last.next_page).toBeNull();
  });

  it("replays every event, including status_idle beyond the old 1024-frame buffer", async () => {
    const router = new NodeSessionRouter({
      newEventLog: () => ({ getEventsAsync: async () => storedEvents }) as never,
      hub: {
        attach: (_sessionId: string, writer: { close: () => void }) => {
          writer.close();
          return () => undefined;
        },
      },
    } as never);

    const stream = await router.streamEvents("sess-1", { replay: true, include: ["chunks"] });
    const received: Array<{ type: string; seq: number }> = [];
    for await (const frame of stream) {
      received.push(JSON.parse(frame.data) as { type: string; seq: number });
    }
    expect(received).toHaveLength(1_056);
    expect(received.at(-1)).toMatchObject({ type: "session.status_idle", seq: 1_056 });
  });
});

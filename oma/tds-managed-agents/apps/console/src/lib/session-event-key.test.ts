import { describe, expect, it } from "vitest";
import { sessionEventKey } from "./session-event-key";

describe("sessionEventKey", () => {
  it("keeps identical user messages when their event-log sequences differ", () => {
    const first = sessionEventKey({
      type: "user.message",
      seq: 11,
      content: [{ type: "text", text: "repeat this" }],
    });
    const second = sessionEventKey({
      type: "user.message",
      seq: 23,
      content: [{ type: "text", text: "repeat this" }],
    });

    expect(first).not.toBe(second);
  });

  it("prefers an event id when one is present", () => {
    expect(sessionEventKey({ type: "user.message", id: "sevt-1", seq: 11 }))
      .toBe("id:sevt-1");
  });
});

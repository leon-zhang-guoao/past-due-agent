import { afterEach, describe, expect, it, vi } from "vitest";
import { SlackSessionReplyRelay } from "../../apps/main-node/src/lib/slack-session-reply-relay";

describe("SlackSessionReplyRelay", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts an agent response in a Slack Markdown Block", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const sql = {
      prepare: () => ({
        bind: () => ({
          first: async () => ({
            data: JSON.stringify({
              metadata: { slack: { channelId: "D123", threadTs: "123.456" } },
            }),
          }),
        }),
      }),
    };
    const relay = new SlackSessionReplyRelay({
      sql: sql as never,
      getBotToken: async () => "xoxb-test",
    });

    await relay.deliver("sess_1", {
      type: "agent.message",
      content: [{ type: "text", text: "*Rendered heading*" }],
    } as never);

    expect(fetchMock).toHaveBeenCalledOnce();
    const request = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(request.body as string)).toEqual({
      channel: "D123",
      thread_ts: "123.456",
      text: "*Rendered heading*",
      mrkdwn: true,
      blocks: [{ type: "markdown", text: "*Rendered heading*" }],
    });
  });
});

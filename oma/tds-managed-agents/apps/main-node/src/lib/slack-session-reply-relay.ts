import type { SessionEvent } from "@open-managed-agents/shared";
import type { SqlClient } from "@open-managed-agents/sql-client";

export interface SlackSessionReplyRelayOptions {
  sql: SqlClient;
  getBotToken: (sessionId: string) => Promise<string | null>;
  onResult?: (input: { sessionId: string; channelId?: string; threadTs?: string; ok: boolean; error?: string }) => void;
}

/** Posts final assistant text from Slack-originated sessions back to Slack. */
export class SlackSessionReplyRelay {
  constructor(private readonly opts: SlackSessionReplyRelayOptions) {}

  async deliver(sessionId: string, event: SessionEvent): Promise<void> {
    if (event.type !== "agent.message") return;
    const text = event.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();
    if (!text) return;

    const source = await this.latestSlackSource(sessionId);
    if (!source?.channelId) return;
    const token = await this.opts.getBotToken(sessionId);
    if (!token) {
      this.opts.onResult?.({ sessionId, channelId: source.channelId, threadTs: source.threadTs, ok: false, error: "missing_bot_token" });
      return;
    }

    try {
      const response = await fetch("https://slack.com/api/chat.postMessage", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          channel: source.channelId,
          ...(source.threadTs ? { thread_ts: source.threadTs } : {}),
          text,
          mrkdwn: true,
          blocks: [{ type: "markdown", text }],
        }),
      });
      const body = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
      this.opts.onResult?.({ sessionId, channelId: source.channelId, threadTs: source.threadTs, ok: true });
    } catch (error) {
      this.opts.onResult?.({ sessionId, channelId: source.channelId, threadTs: source.threadTs, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async latestSlackSource(sessionId: string): Promise<{ channelId: string; threadTs?: string } | null> {
    const row = await this.opts.sql.prepare(
      "SELECT data FROM session_events WHERE session_id = ? AND type = 'user.message' ORDER BY seq DESC LIMIT 1",
    ).bind(sessionId).first<{ data: string }>();
    if (!row?.data) return null;
    try {
      const data = JSON.parse(row.data) as { metadata?: { slack?: { channelId?: unknown; threadTs?: unknown } } };
      const slack = data.metadata?.slack;
      return typeof slack?.channelId === "string"
        ? { channelId: slack.channelId, ...(typeof slack.threadTs === "string" ? { threadTs: slack.threadTs } : {}) }
        : null;
    } catch { return null; }
  }
}

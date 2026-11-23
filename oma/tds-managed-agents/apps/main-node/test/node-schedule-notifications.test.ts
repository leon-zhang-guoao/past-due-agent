import { describe, expect, it, vi } from "vitest";
import { formatNotificationText, limitNotificationText, markdownToEmailHtml, postSlackIncomingWebhook, slackIncomingWebhookPayload, slackLegacyWebhookPayload, teamsAdaptiveCard, throwWebhookDeliveryError } from "../src/lib/node-schedule-notifications.js";

describe("formatNotificationText", () => {
  const run = { id: "run_1", tenant_id: "tenant_1", schedule_id: "sch_1", session_id: "sess_1", trigger: "cron" as const, outcome: "success" as const };

  it("includes the final agent response instead of only an opaque session id", () => {
    expect(formatNotificationText({ run, sessionUrl: "https://console.example/sessions/sess_1", finalResponse: "Processed 42 tickets.", errorMessage: null })).toContain("Result\nProcessed 42 tickets.");
  });

  it("keeps an oversized response intact for email", () => {
    const text = formatNotificationText({ run, sessionUrl: "https://console.example/sessions/sess_1", finalResponse: "x".repeat(4_100), errorMessage: null });
    expect(text).toContain("x".repeat(4_100));
    expect(text).not.toContain("…(truncated; open the session for the full response)");
    expect(text).toContain("https://console.example/sessions/sess_1");
  });

  it("keeps webhook payloads within their existing limit", () => {
    const text = limitNotificationText("x".repeat(4_100));
    expect(text).toContain("…(truncated; open the session for the full response)");
    expect(text.length).toBeLessThan(4_200);
  });

  it("uses the recorded failure detail for failed runs", () => {
    const text = formatNotificationText({ run: { ...run, outcome: "failure" }, sessionUrl: null, finalResponse: null, errorMessage: "MCP server timed out" });
    expect(text).toContain("Error\nMCP server timed out");
  });

  it("renders Markdown safely for email", () => {
    const html = markdownToEmailHtml("# Daily digest\n\n- **42** tickets\n- [Open session](https://console.example/sessions/1)\n\n<script>alert(1)</script>");
    expect(html).toContain('<h1 style="margin:20px 0 10px;font-size:20px;line-height:1.25;color:#111827">Daily digest</h1>');
    expect(html).toContain("<strong>42</strong>");
    expect(html).toContain('href="https://console.example/sessions/1"');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("renders GFM tables with email-client-safe inline styles", () => {
    const html = markdownToEmailHtml("| Region | Status |\n| --- | --- |\n| US | Healthy |");
    expect(html).toContain('<table role="table" style="width:100%;max-width:1120px;margin:16px 0;border-collapse:collapse;table-layout:auto;font-size:12px;line-height:1.4">');
    expect(html).toContain('<th scope="col" style="padding:6px 8px;border:1px solid #d1d5db;background:#f3f4f6;color:#111827;font-size:12px;line-height:1.3;font-weight:600;vertical-align:top">Region</th>');
    expect(html).toContain('<td style="padding:6px 8px;border:1px solid #d1d5db;color:#1f2937;font-size:12px;line-height:1.4;vertical-align:top;overflow-wrap:break-word;word-break:normal">US</td>');
  });

  it("preserves Markdown table alignment while styling cells", () => {
    const html = markdownToEmailHtml("| Label | Count |\n| :--- | ---: |\n| Open | 42 |");
    expect(html).toContain('<th scope="col" style="padding:6px 8px;border:1px solid #d1d5db;background:#f3f4f6;color:#111827;font-size:12px;line-height:1.3;font-weight:600;vertical-align:top" align="right">Count</th>');
    expect(html).toContain('<td style="padding:6px 8px;border:1px solid #d1d5db;color:#1f2937;font-size:12px;line-height:1.4;vertical-align:top;overflow-wrap:break-word;word-break:normal" align="right">42</td>');
  });

  it("uses compact density for wide tables", () => {
    const html = markdownToEmailHtml("| A | B | C | D | E | F | G |\n| --- | --- | --- | --- | --- | --- | --- |\n| 1 | 2 | 3 | 4 | 5 | 6 | 7 |");
    expect(html).toContain('max-width:1120px;margin:16px 0;border-collapse:collapse;table-layout:auto;font-size:12px;line-height:1.4');
    expect(html).toContain('padding:5px 6px;border:1px solid #d1d5db');
  });

  it("uses compact email typography for headings and body text", () => {
    const html = markdownToEmailHtml("# Title\n\n## Section\n\n### Detail\n\nBody");
    expect(html).toContain('font-size:13px;line-height:1.5');
    expect(html).toContain('<h1 style="margin:20px 0 10px;font-size:20px;line-height:1.25;color:#111827">Title</h1>');
    expect(html).toContain('<h2 style="margin:18px 0 8px;font-size:16px;line-height:1.3;color:#111827">Section</h2>');
    expect(html).toContain('<h3 style="margin:16px 0 6px;font-size:14px;line-height:1.35;color:#111827">Detail</h3>');
  });

  it("does not render unsafe Markdown links as clickable URLs", () => {
    const html = markdownToEmailHtml("[bad](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("bad");
  });

  it("uses Slack's Markdown Block for an incoming webhook", () => {
    expect(slackIncomingWebhookPayload("# Daily digest\n\n- **42** tickets")).toEqual({
      text: "# Daily digest\n\n- **42** tickets",
      mrkdwn: true,
      blocks: [{ type: "markdown", text: "# Daily digest\n\n- **42** tickets" }],
    });
  });

  it("converts common standard Markdown to Slack mrkdwn for legacy webhook fallback", () => {
    expect(slackLegacyWebhookPayload("# Daily digest\n\n**42** tickets · [Open session](https://console.example/sessions/1)")).toEqual({
      text: "*Daily digest*\n\n*42* tickets · <https://console.example/sessions/1|Open session>",
      mrkdwn: true,
    });
  });

  it("makes escaped Markdown tables readable in Slack's legacy text renderer", () => {
    expect(slackLegacyWebhookPayload("**Metrics**\\\n\\\n| Country | Status |\\n|---|---|\\n| US | NORMAL |\\n\\n\\- Healthy")).toEqual({
      text: "*Metrics*\n\n```\nCountry | Status\n--------|-------\nUS      | NORMAL\n```\n\n- Healthy",
      mrkdwn: true,
    });
  });

  it("retries a 500 Markdown Block response with the compatible text payload", async () => {
    const send = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    await postSlackIncomingWebhook("https://hooks.slack.com/services/secret", "**Done**", send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(send.mock.calls[0][1].body as string)).toMatchObject({ blocks: [{ type: "markdown", text: "**Done**" }] });
    expect(JSON.parse(send.mock.calls[1][1].body as string)).toEqual({ text: "*Done*", mrkdwn: true });
  });

  it("adds configured Teams recipients as real Adaptive Card mentions", () => {
    expect(teamsAdaptiveCard({
      subject: "OMA scheduled run completed",
      text: "Finished successfully.",
      sessionUrl: null,
      mentionRecipients: [{ id: "adele@contoso.com", name: "Adele Vance" }],
    })).toMatchObject({
      msteams: {
        width: "Full",
        entities: [{
          type: "mention",
          text: "<at>Adele Vance</at>",
          mentioned: { id: "adele@contoso.com", name: "Adele Vance" },
        }],
      },
      body: [
        { type: "TextBlock", text: "OMA scheduled run completed" },
        { type: "TextBlock", text: "Attention: <at>Adele Vance</at>" },
        { type: "TextBlock", text: "Finished successfully." },
      ],
    });
  });

  it("reports a safe provider error body without exposing a webhook URL", async () => {
    await expect(throwWebhookDeliveryError(new Response("invalid_payload", { status: 500 }), { channel: "slack", url: "https://hooks.slack.com/services/secret" }))
      .rejects.toThrow("Slack webhook hooks.slack.com returned 500: invalid_payload");
  });
});

import { describe, expect, it } from "vitest";
import { formatResponseShareText, responseShareEmailHtml, responseShareTeamsAdaptiveCard, slackResponseSharePayload } from "../src/lib/node-response-share.js";

describe("response sharing notifications", () => {
  it("uses a full-width Teams Adaptive Card", () => {
    expect(responseShareTeamsAdaptiveCard("Agent response", "# Result", "https://console.example/sessions/sess_1")).toMatchObject({
      type: "AdaptiveCard",
      msteams: { width: "Full" },
    });
  });

  it("renders shared response email as safe HTML", () => {
    const html = responseShareEmailHtml("# Result\n\n- **Done**\n- [Open](https://console.example/sessions/sess_1)\n\n<script>alert(1)</script>");
    expect(html).toContain('<h1 style="margin:20px 0 10px;font-size:20px;line-height:1.25;color:#111827">Result</h1>');
    expect(html).toContain("<strong>Done</strong>");
    expect(html).toContain('href="https://console.example/sessions/sess_1"');
    expect(html).not.toContain("<script>");
  });

  it("keeps a long response intact when sharing by email", () => {
    const text = formatResponseShareText("x".repeat(4_100), "https://console.example/sessions/sess_1");
    expect(text).toContain("x".repeat(4_100));
    expect(text).not.toContain("…(truncated; open the session for the full response)");
  });

  it("uses Slack's Markdown Block when sharing a response to a webhook", () => {
    expect(slackResponseSharePayload("## Result\n\n**Done**")).toMatchObject({
      text: "## Result\n\n**Done**",
      mrkdwn: true,
      blocks: [{ type: "markdown", text: "## Result\n\n**Done**" }],
    });
  });

  it("keeps Teams mentions when sharing a response", () => {
    expect(responseShareTeamsAdaptiveCard("OMA Agent response", "Done", null, [{ id: "3f1265e5-5538-4b71-95f3-d2574ff246e6", name: "Sam Lee" }])).toMatchObject({
      msteams: {
        entities: [{
          type: "mention",
          text: "<at>Sam Lee</at>",
          mentioned: { id: "3f1265e5-5538-4b71-95f3-d2574ff246e6", name: "Sam Lee" },
        }],
      },
    });
  });
});

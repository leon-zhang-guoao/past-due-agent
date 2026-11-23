import { describe, expect, it, vi } from "vitest";
import { buildTools } from "../../agent/src/harness/tools.js";
import { extractAgentResponse } from "../src/lib/node-response-share.js";
import { markdownToEmailHtml } from "../src/lib/node-schedule-notifications.js";
import { lastDeliveredNotificationSource } from "../src/lib/node-notification-history.js";

const originalResponse = [
  "## 总体汇总",
  "",
  "| 日期 | Covered | Gap |",
  "| --- | ---: | ---: |",
  "| 2026-09-25 中秋节 | 228 | 120 |",
].join("\n");

describe("send_notification response sharing", () => {
  it("keeps table Markdown when reading an agent response event", () => {
    const event = JSON.stringify({ content: [{ type: "text", text: originalResponse }] });
    expect(extractAgentResponse(event)).toBe(originalResponse);
    expect(markdownToEmailHtml(originalResponse)).toContain('<table role="table"');
  });

  it("sends the stored session response with its Markdown table intact", async () => {
    const getAgentResponse = vi.fn(async (eventSeq?: number) => eventSeq === 42
      ? { eventSeq: 42, text: originalResponse }
      : { eventSeq: 99, text: "Email sent successfully." });
    const sendNotification = vi.fn(async () => ({
      channel: "email" as const, destination_id: "smtp_primary", delivered: true as const,
    }));
    const tools = await buildTools({
      id: "agent_1", name: "Assistant", model: "claude-sonnet-4-6", system: "",
      version: 1, created_at: "2026-09-24T00:00:00Z",
      tools: [{ type: "agent_toolset_20260401", configs: [{
        name: "send_notification", enabled: true, permission_policy: { type: "always_ask" },
      }] }],
    }, {} as never, {
      listNotificationTransports: async () => ({
        smtp: [{ id: "smtp_primary", name: "Primary" }], endpoints: [],
      }),
      getAgentResponse,
      listAgentResponses: async () => [
        { eventSeq: 99, preview: "Email sent successfully." },
        { eventSeq: 42, preview: "## 总体汇总 | 日期 | Covered | Gap |" },
      ],
      sendNotification,
      preserveAlwaysAskExecute: true,
    });
    expect(tools.send_notification.description).toContain("42: ## 总体汇总");

    await tools.send_notification.execute({
      channel: "email", email_recipients: ["recipient@example.com"],
      subject: "Holiday coverage", content_source: "previous_response",
      response_event_seq: 42,
      message: "日期 | Covered | Gap 2026-09-25 中秋节 | 228 | 120",
    }, { toolCallId: "call_1", messages: [] });

    expect(sendNotification).toHaveBeenCalledWith(expect.objectContaining({
      message: originalResponse,
      emailRecipients: ["recipient@example.com"],
    }));
    expect(getAgentResponse).toHaveBeenCalledWith(42);
    expect(markdownToEmailHtml(sendNotification.mock.calls[0][0].message)).toContain('<table role="table"');
  });

  it("rejects a missing saved response instead of emailing reconstructed text", async () => {
    const sendNotification = vi.fn();
    const tools = await buildTools({
      id: "agent_1", name: "Assistant", model: "claude-sonnet-4-6", system: "",
      version: 1, created_at: "2026-09-24T00:00:00Z",
      tools: [{ type: "agent_toolset_20260401", configs: [{
        name: "send_notification", enabled: true, permission_policy: { type: "always_ask" },
      }] }],
    }, {} as never, {
      listNotificationTransports: async () => ({ smtp: [{ id: "smtp_primary", name: "Primary" }], endpoints: [] }),
      getAgentResponse: async () => null,
      sendNotification,
      preserveAlwaysAskExecute: true,
    });

    const result = await tools.send_notification.execute({
      channel: "email", email_recipients: ["recipient@example.com"], subject: "Holiday coverage",
      content_source: "previous_response", response_event_seq: 42, message: "flattened text",
    }, { toolCallId: "call_1", messages: [] });
    expect(result).toContain("unavailable");
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("keeps the existing message body behavior for new notifications", async () => {
    const sendNotification = vi.fn(async () => ({
      channel: "email" as const, destination_id: "smtp_primary", delivered: true as const,
    }));
    const tools = await buildTools({
      id: "agent_1", name: "Assistant", model: "claude-sonnet-4-6", system: "",
      version: 1, created_at: "2026-09-24T00:00:00Z",
      tools: [{ type: "agent_toolset_20260401", configs: [{
        name: "send_notification", enabled: true, permission_policy: { type: "always_ask" },
      }] }],
    }, {} as never, {
      listNotificationTransports: async () => ({ smtp: [{ id: "smtp_primary", name: "Primary" }], endpoints: [] }),
      getAgentResponse: async () => ({ eventSeq: 42, text: originalResponse }),
      sendNotification,
      preserveAlwaysAskExecute: true,
    });

    await tools.send_notification.execute({
      channel: "email", email_recipients: ["recipient@example.com"], subject: "New notification",
      message: "A new message",
    }, { toolCallId: "call_1", messages: [] });
    expect(sendNotification).toHaveBeenCalledWith(expect.objectContaining({ message: "A new message" }));
  });

  it("resends the last delivered body instead of the delivery acknowledgement", async () => {
    const sendNotification = vi.fn(async () => ({
      channel: "email" as const, destination_id: "smtp_primary", delivered: true as const,
    }));
    const tools = await buildTools({
      id: "agent_1", name: "Assistant", model: "claude-sonnet-4-6", system: "",
      version: 1, created_at: "2026-09-24T00:00:00Z",
      tools: [{ type: "agent_toolset_20260401", configs: [{
        name: "send_notification", enabled: true, permission_policy: { type: "always_ask" },
      }] }],
    }, {} as never, {
      listNotificationTransports: async () => ({ smtp: [{ id: "smtp_primary", name: "Primary" }], endpoints: [] }),
      getAgentResponse: async () => ({ eventSeq: 99, text: "Email sent successfully." }),
      listAgentResponses: async () => [
        { eventSeq: 99, preview: "Email sent successfully." },
        { eventSeq: 42, preview: "## 总体汇总 | 日期 | Covered | Gap |" },
      ],
      getLastNotificationContent: async () => originalResponse,
      sendNotification,
      preserveAlwaysAskExecute: true,
    });

    await tools.send_notification.execute({
      channel: "email", email_recipients: ["recipient@example.com"], subject: "Holiday coverage",
      content_source: "last_notification", message: "Email sent successfully.",
    }, { toolCallId: "call_2", messages: [] });

    expect(tools.send_notification.description).toContain("42: ## 总体汇总");
    expect(sendNotification).toHaveBeenCalledWith(expect.objectContaining({ message: originalResponse }));
  });

  it("finds the most recent successful send and ignores failed or pending attempts", () => {
    const row = (type: string, data: object) => ({ type, data: JSON.stringify(data) });
    const rows = [
      row("agent.tool_use", { id: "call_pending", name: "send_notification", input: { content_source: "previous_response", response_event_seq: 99 } }),
      row("agent.tool_result", { tool_use_id: "call_failed", content: "Error: SMTP unavailable", is_error: true }),
      row("agent.tool_use", { id: "call_failed", name: "send_notification", input: { content_source: "previous_response", response_event_seq: 88 } }),
      row("agent.tool_result", { tool_use_id: "call_sent", content: JSON.stringify({ delivered: true, channel: "email" }) }),
      row("agent.tool_use", { id: "call_sent", name: "send_notification", input: { content_source: "previous_response", response_event_seq: 42 } }),
    ];
    expect(lastDeliveredNotificationSource(rows)).toEqual({ contentSource: "previous_response", responseEventSeq: 42 });
  });

  it("can resend a successful custom message without selecting an Agent reply", () => {
    const rows = [
      { type: "agent.tool_result", data: JSON.stringify({ tool_use_id: "call_1", content: JSON.stringify({ delivered: true }) }) },
      { type: "agent.tool_use", data: JSON.stringify({ id: "call_1", name: "send_notification", input: { message: "Custom report" } }) },
    ];
    expect(lastDeliveredNotificationSource(rows)).toEqual({ contentSource: "message", message: "Custom report" });
  });
});

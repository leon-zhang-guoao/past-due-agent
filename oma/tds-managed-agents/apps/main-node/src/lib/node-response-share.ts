import { SqlNotificationSettingsStore, type NotificationChannel } from "./notification-settings-store.js";
import { limitNotificationText, markdownToEmailHtml, slackIncomingWebhookPayload, teamsAdaptiveCard } from "./node-schedule-notifications.js";
import { NodeNotificationDeliveryService } from "./node-notification-delivery.js";
import { createResponsePdf } from "./response-pdf.js";

export type ResponseShareChannel = "email" | NotificationChannel;

export class NodeResponseShareService {
  constructor(private readonly deps: { store: SqlNotificationSettingsStore; consoleUrl?: string }) {}

  async share(input: {
    tenantId: string; sessionId: string; responseText: string; channel: ResponseShareChannel;
    smtpConfigId?: string; recipients?: string[]; endpointId?: string; includePdf?: boolean;
  }): Promise<void> {
    const subject = "OMA Agent response";
    const sessionUrl = this.deps.consoleUrl ? `${this.deps.consoleUrl.replace(/\/$/, "")}/sessions/${input.sessionId}` : null;
    const text = formatResponseShareText(input.responseText, sessionUrl);
    const delivery = new NodeNotificationDeliveryService({ store: this.deps.store });
    if (input.channel === "email") {
      if (!input.smtpConfigId || !input.recipients?.length) throw new Error("Choose an email transport and at least one recipient.");
      await delivery.deliver({ tenantId: input.tenantId, sessionUrl, subject, message: text,
        ...(input.includePdf ? { attachments: [{ filename: "oma-agent-response.pdf", content: await createResponsePdf(text), contentType: "application/pdf" }] } : {}), destination: {
        id: `share:${input.smtpConfigId}`,
        name: "Session share email",
        channel: "email",
        smtp_config_id: input.smtpConfigId,
        email_recipients: input.recipients,
      } });
      return;
    }
    if (!input.endpointId) throw new Error("Choose a configured destination.");
    await delivery.deliver({ tenantId: input.tenantId, sessionUrl, subject, message: limitNotificationText(text), destination: {
      id: `share:${input.endpointId}`,
      name: "Session share destination",
      channel: input.channel,
      endpoint_id: input.endpointId,
    } });
  }
}

export function extractAgentResponse(raw: string): string | null {
  try {
    const event = JSON.parse(raw) as { content?: unknown; blocks?: unknown };
    const text = Array.isArray(event.content)
      ? event.content.filter((block): block is { type?: unknown; text?: unknown } => typeof block === "object" && block !== null)
        .filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n").trim()
      : Array.isArray(event.blocks)
        ? event.blocks.filter((block): block is { type?: unknown; markdown?: unknown; fallback_markdown?: unknown } => typeof block === "object" && block !== null)
          .map((block) => block.type === "markdown" ? block.markdown : block.fallback_markdown)
          .filter((value): value is string => typeof value === "string" && value.trim().length > 0).join("\n\n").trim()
        : "";
    return text || null;
  } catch { return null; }
}

export function formatResponseShareText(response: string, sessionUrl: string | null): string {
  const value = response.replace(/\u0000/g, "").trim();
  return `Agent response\n\n${value}${sessionUrl ? `\n\nSession: ${sessionUrl}` : ""}`;
}

export function responseShareEmailHtml(text: string): string {
  return markdownToEmailHtml(text);
}

/** Kept as the response-sharing payload seam; delivery uses the shared sender. */
export function slackResponseSharePayload(text: string) {
  return slackIncomingWebhookPayload(text);
}

export function responseShareTeamsAdaptiveCard(subject: string, text: string, sessionUrl: string | null, mentionRecipients: import("./notification-settings-store.js").TeamsMentionRecipient[] = []) {
  return teamsAdaptiveCard({ subject, text, sessionUrl, mentionRecipients });
}

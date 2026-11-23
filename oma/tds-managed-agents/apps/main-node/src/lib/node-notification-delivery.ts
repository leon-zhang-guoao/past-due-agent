import { NodemailerSender } from "@open-managed-agents/email/adapters/nodemailer";
import type { NotificationDestinationBinding } from "@open-managed-agents/shared";
import { SqlNotificationSettingsStore } from "./notification-settings-store.js";
import { markdownToEmailHtml, postSlackIncomingWebhook, teamsAdaptiveCard, throwWebhookDeliveryError } from "./node-schedule-notifications.js";

export interface NotificationDeliveryReceipt {
  channel: "email" | "slack" | "teams";
  destination_id: string;
  delivered: true;
}

/**
 * The only Node-host boundary that resolves notification credentials. Callers
 * pass an Agent-version binding, never a webhook URL or SMTP secret.
 */
export class NodeNotificationDeliveryService {
  constructor(private readonly deps: { store: SqlNotificationSettingsStore }) {}

  async listTransports(tenantId: string): Promise<{
    smtp: Array<{ id: string; name: string }>;
    endpoints: Array<{ id: string; name: string; channel: "slack" | "teams" }>;
  }> {
    const [smtp, endpoints] = await Promise.all([
      this.deps.store.listSmtp(tenantId),
      this.deps.store.listEndpoints(tenantId),
    ]);
    return {
      smtp: smtp.filter((entry) => entry.status === "active").map(({ id, name }) => ({ id, name })),
      endpoints: endpoints
        .filter((entry) => entry.status === "active")
        .map(({ id, name, channel }) => ({ id, name, channel })),
    };
  }

  async deliverImmediate(input: {
    tenantId: string;
    channel: "email" | "slack" | "teams";
    smtpConfigId?: string;
    emailRecipients?: string[];
    endpointId?: string;
    subject: string;
    message: string;
    sessionUrl?: string | null;
    attachments?: Array<{ filename: string; content: Buffer | Uint8Array; contentType: string }>;
  }): Promise<NotificationDeliveryReceipt> {
    const subject = cleanSubject(input.subject);
    const text = input.channel === "email"
      ? cleanEmailMessage(input.message)
      : cleanEndpointMessage(input.message);
    if (input.channel === "email") {
      if (!input.smtpConfigId) throw new Error("Email transport is required.");
      const smtp = await this.deps.store.getSmtpDeliveryConfig(input.tenantId, input.smtpConfigId);
      if (!smtp) throw new Error("Email transport is unavailable.");
      const recipients = (input.emailRecipients ?? []).filter(isEmail);
      if (recipients.length === 0) throw new Error("At least one valid email recipient is required.");
      const sender = new NodemailerSender({
        host: smtp.host, port: smtp.port, fromAddress: smtp.fromAddress,
        user: smtp.username, pass: smtp.password, secure: smtp.security === "tls",
        requireTLS: smtp.security === "starttls",
      });
      const html = markdownToEmailHtml(text);
      for (const recipient of recipients) await sender.send({ to: recipient, subject, text, html, attachments: input.attachments });
      return { channel: "email", destination_id: input.smtpConfigId, delivered: true };
    }
    if (!input.endpointId) throw new Error("Notification destination is required.");
    const endpoint = await this.deps.store.getEndpointDeliveryUrl(input.tenantId, input.endpointId);
    if (!endpoint || endpoint.channel !== input.channel) throw new Error("Notification destination is unavailable.");
    if (endpoint.channel === "slack") {
      await postSlackIncomingWebhook(endpoint.url, text);
    } else {
      const response = await fetch(endpoint.url, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(teamsAdaptiveCard({ subject, text, sessionUrl: input.sessionUrl ?? null, mentionRecipients: endpoint.mentionRecipients })),
      });
      if (!response.ok) await throwWebhookDeliveryError(response, endpoint);
    }
    return { channel: input.channel, destination_id: input.endpointId, delivered: true };
  }

  async deliver(input: {
    tenantId: string;
    destination: NotificationDestinationBinding;
    subject: string;
    message: string;
    sessionUrl?: string | null;
    attachments?: Array<{ filename: string; content: Buffer | Uint8Array; contentType: string }>;
  }): Promise<NotificationDeliveryReceipt> {
    const subject = cleanSubject(input.subject);
    // Email delivers the full Markdown response. Endpoint payloads retain the
    // existing 12,000-character guard because their providers impose tighter
    // message limits.
    const text = input.destination.channel === "email"
      ? cleanEmailMessage(input.message)
      : cleanEndpointMessage(input.message);
    if (input.destination.channel === "email") {
      const smtp = await this.deps.store.getSmtpDeliveryConfig(input.tenantId, input.destination.smtp_config_id);
      if (!smtp) throw new Error("Email transport is unavailable.");
      const recipients = input.destination.email_recipients.filter(isEmail);
      if (recipients.length === 0) throw new Error("Notification destination has no valid email recipients.");
      const sender = new NodemailerSender({
        host: smtp.host,
        port: smtp.port,
        fromAddress: smtp.fromAddress,
        user: smtp.username,
        pass: smtp.password,
        secure: smtp.security === "tls",
        requireTLS: smtp.security === "starttls",
      });
      const html = markdownToEmailHtml(text);
      for (const recipient of recipients) await sender.send({ to: recipient, subject, text, html, attachments: input.attachments });
      return { channel: "email", destination_id: input.destination.id, delivered: true };
    }

    const endpoint = await this.deps.store.getEndpointDeliveryUrl(input.tenantId, input.destination.endpoint_id);
    if (!endpoint || endpoint.channel !== input.destination.channel) {
      throw new Error("Notification destination is unavailable.");
    }
    if (endpoint.channel === "slack") {
      await postSlackIncomingWebhook(endpoint.url, text);
    } else {
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(teamsAdaptiveCard({ subject, text, sessionUrl: input.sessionUrl ?? null, mentionRecipients: endpoint.mentionRecipients })),
      });
      if (!response.ok) await throwWebhookDeliveryError(response, endpoint);
    }
    return { channel: input.destination.channel, destination_id: input.destination.id, delivered: true };
  }
}

function cleanSubject(value: string): string {
  const result = value.replace(/[\r\n\0]/g, " ").trim();
  if (!result) throw new Error("Notification subject is required.");
  return result.slice(0, 200);
}

function cleanEmailMessage(value: string): string {
  const result = value.replace(/\0/g, "").trim();
  if (!result) throw new Error("Notification message is required.");
  return result;
}

function cleanEndpointMessage(value: string): string {
  const result = cleanEmailMessage(value);
  return result.slice(0, 12_000);
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

import { nanoid } from "nanoid";
import { Renderer, marked } from "marked";
import { NodemailerSender } from "@open-managed-agents/email/adapters/nodemailer";
import { SqlNotificationSettingsStore, type ScheduleRun, type TeamsMentionRecipient } from "./notification-settings-store.js";
import { createResponsePdf } from "./response-pdf.js";

/** Delivers the small, control-plane completion notice for a scheduled run.
 * It intentionally does not include the conversation transcript or credentials. */
export class NodeScheduleNotificationWorker {
  constructor(private readonly deps: { store: SqlNotificationSettingsStore; consoleUrl?: string }) {}

  async pruneRunHistory(): Promise<number> {
    return this.deps.store.pruneScheduleRunHistory();
  }

  async tick(): Promise<void> {
    for (const run of await this.deps.store.listCompletedScheduleRuns()) {
      await this.deliver(run);
      await this.deps.store.markScheduleRunNotified(run.id);
    }
  }

  private async deliver(run: ScheduleRun): Promise<void> {
    const rule = await this.deps.store.getScheduleRule(run.tenant_id, run.schedule_id);
    if (!rule || (rule.notify_on !== "always" && rule.notify_on !== run.outcome)) return;
    const outcomeLabel = run.outcome === "success" ? "completed" : "failed";
    const subject = `OMA scheduled run ${outcomeLabel}`;
    const sessionUrl = this.deps.consoleUrl ? `${this.deps.consoleUrl.replace(/\/$/, "")}/sessions/${run.session_id}` : null;
    const content = await this.deps.store.getScheduleRunNotificationContent(run);
    // Email can carry the complete response. Webhooks retain the existing
    // compact payload so their provider-specific size limits do not affect
    // what an email recipient can review.
    const text = formatNotificationText({ run, sessionUrl, finalResponse: content.finalResponse, errorMessage: content.errorMessage });
    const webhookText = limitNotificationText(text);
    if (rule.smtp_config_id) {
      const smtp = await this.deps.store.getSmtpDeliveryConfig(run.tenant_id, rule.smtp_config_id);
      if (smtp) {
        const sender = new NodemailerSender({ host: smtp.host, port: smtp.port, fromAddress: smtp.fromAddress,
          user: smtp.username, pass: smtp.password, secure: smtp.security === "tls", requireTLS: smtp.security === "starttls" });
        const html = markdownToEmailHtml(text);
        const attachments = rule.include_pdf ? [{ filename: "oma-scheduled-run.pdf", content: await createResponsePdf(text), contentType: "application/pdf" }] : undefined;
        for (const recipient of rule.email_recipients) await this.tryDelivery(run, `email:${recipient}`, "email", async () => sender.send({ to: recipient, subject, text, html, attachments }));
      }
    }
    for (const endpointId of rule.endpoint_ids) {
      const endpoint = await this.deps.store.getEndpointDeliveryUrl(run.tenant_id, endpointId);
      if (!endpoint) continue;
      await this.tryDelivery(run, `endpoint:${endpointId}`, endpoint.channel, async () => {
        // Teams workflow's "Post card" action consumes the request body as an
        // Adaptive Card. Slack incoming webhooks receive a Markdown Block so
        // Slack, rather than mrkdwn, translates the agent's standard Markdown.
        if (endpoint.channel === "slack") {
          await postSlackIncomingWebhook(endpoint.url, webhookText);
          return;
        }
        const response = await fetch(endpoint.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(teamsAdaptiveCard({ subject, text: webhookText, sessionUrl, mentionRecipients: endpoint.mentionRecipients })) });
        if (!response.ok) await throwWebhookDeliveryError(response, endpoint);
      });
    }
  }

  private async tryDelivery(run: ScheduleRun, destinationId: string, destinationType: string, send: () => Promise<void>): Promise<void> {
    if (!await this.deps.store.claimDelivery({ id: `snd_${nanoid(16)}`, scheduleId: run.schedule_id, sessionId: run.session_id, destinationId, destinationType })) return;
    try { await send(); await this.deps.store.finishDelivery(run.session_id, destinationId, "sent"); }
    catch (error) { await this.deps.store.finishDelivery(run.session_id, destinationId, "failed", error instanceof Error ? error.message : String(error)); }
  }
}

export function formatNotificationText(input: { run: ScheduleRun; sessionUrl: string | null; finalResponse: string | null; errorMessage: string | null }): string {
  const outcome = input.run.outcome === "success" ? "completed" : "ended with an error";
  const result = input.run.outcome === "success"
    ? input.finalResponse ? `\n\nResult\n${cleanNotificationText(input.finalResponse)}` : "\n\nResult\nRun completed without a final response."
    : `\n\nError\n${cleanNotificationText(input.errorMessage ?? "No failure detail was recorded.")}`;
  return `Scheduled run ${input.run.schedule_id} ${outcome}.${result}\n\nSession: ${input.run.session_id}${input.sessionUrl ? `\n${input.sessionUrl}` : ""}`;
}

/**
 * Incoming webhooks accept Block Kit. The Markdown Block is Slack's official
 * translation path for standard Markdown emitted by an LLM; `text` remains
 * the required notification/accessibility fallback.
 */
export function slackIncomingWebhookPayload(text: string) {
  return {
    text,
    mrkdwn: true,
    blocks: [{ type: "markdown" as const, text }],
  };
}

/**
 * Some legacy Slack webhook installations reject newer Block Kit payloads
 * with a body-less 500. Retry only that response with Slack's text/mrkdwn
 * payload so notifications continue to arrive without weakening modern apps.
 */
export async function postSlackIncomingWebhook(
  url: string,
  text: string,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<void> {
  const init = (payload: object): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
  });
  const response = await send(url, init(slackIncomingWebhookPayload(text)));
  if (response.ok) return;
  if (response.status !== 500) await throwWebhookDeliveryError(response, { channel: "slack", url });
  const fallback = await send(url, init(slackLegacyWebhookPayload(text)));
  if (!fallback.ok) await throwWebhookDeliveryError(fallback, { channel: "slack", url });
}

export function slackLegacyWebhookPayload(text: string) {
  return { text: standardMarkdownToSlackMrkdwn(text), mrkdwn: true };
}

function standardMarkdownToSlackMrkdwn(text: string): string {
  const normalized = formatMarkdownTables(
    text
      // Some LLMs escape newlines and Markdown punctuation for transport.
      // Slack mrkdwn would display those escapes literally.
      .replace(/\\n/g, "\n")
      .replace(/\\\r?\n/g, "\n")
      .replace(/\\([\\`*_[\]{}()#+\-.!|])/g, "$1"),
  );
  return normalized
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "<$2|$1>")
    .replace(/\*\*([^*]+)\*\*/g, "*$1*")
    .replace(/__([^_]+)__/g, "*$1*")
    .replace(/~~([^~]+)~~/g, "~$1~");
}

/** Slack mrkdwn has no table syntax; use a fixed-width code block instead. */
function formatMarkdownTables(value: string): string {
  const lines = value.split("\n");
  const output: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (!isMarkdownTableRow(lines[index]) || !isMarkdownTableDivider(lines[index + 1] ?? "")) {
      output.push(lines[index]);
      continue;
    }
    const rows = [parseMarkdownTableRow(lines[index])];
    index += 2;
    while (index < lines.length && isMarkdownTableRow(lines[index])) {
      rows.push(parseMarkdownTableRow(lines[index]));
      index++;
    }
    index--;
    const columnCount = rows[0].length;
    if (rows.some((row) => row.length !== columnCount)) {
      output.push(lines[index]);
      continue;
    }
    const widths = Array.from({ length: columnCount }, (_, column) => Math.max(...rows.map((row) => row[column].length)));
    const format = (row: string[]) => row.map((cell, column) => cell.padEnd(widths[column])).join(" | ");
    output.push("```", format(rows[0]), widths.map((width) => "-".repeat(width)).join("-| -").replace(/\| /g, "|"), ...rows.slice(1).map(format), "```");
  }
  return output.join("\n");
}

function isMarkdownTableRow(line: string): boolean {
  return /^\s*\|.*\|\s*$/.test(line);
}

function isMarkdownTableDivider(line: string): boolean {
  return /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(line);
}

function parseMarkdownTableRow(line: string): string[] {
  return line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
}

/** Preserve provider diagnostics for operators without recording webhook secrets. */
export async function throwWebhookDeliveryError(response: Response, endpoint: { channel: "slack" | "teams"; url: string }): Promise<never> {
  const provider = endpoint.channel === "slack" ? "Slack" : "Teams";
  const host = new URL(endpoint.url).hostname;
  const detail = redactWebhookResponse(await response.text());
  throw new Error(`${provider} webhook ${host} returned ${response.status}${detail ? `: ${detail}` : ""}`);
}

function redactWebhookResponse(value: string): string {
  return value.replace(/https?:\/\/\S+/gi, "[redacted URL]").replace(/[\r\n]+/g, " ").trim().slice(0, 500);
}

export function limitNotificationText(value: string): string {
  const normalized = cleanNotificationText(value);
  const maxChars = 4_000;
  return normalized.length <= maxChars ? normalized : `${normalized.slice(0, maxChars).trimEnd()}\n…(truncated; open the session for the full response)`;
}

function cleanNotificationText(value: string): string {
  return value.replace(/\u0000/g, "").trim();
}

/** Render agent Markdown for email without allowing it to inject HTML, images, or unsafe links. */
export function markdownToEmailHtml(markdown: string): string {
  const renderer = new Renderer();
  renderer.link = ({ href, title, tokens }) => {
    const label = renderer.parser.parseInline(tokens);
    if (!isSafeEmailUrl(href)) return label;
    const titleAttr = title ? ` title="${escapeHtmlAttribute(title)}"` : "";
    return `<a href="${escapeHtmlAttribute(href)}"${titleAttr}>${label}</a>`;
  };
  renderer.image = ({ text }) => escapeRawHtml(text);
  const body = marked.parse(escapeRawHtml(markdown), { async: false, renderer }) as string;
  return `<div style="width:100%;max-width:1120px;margin:0 auto;padding:0 24px;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:13px;line-height:1.5;color:#1f2937">${styleEmailHtml(body)}</div>`;
}

/**
 * Email clients discard most style sheets and do not share the console's CSS.
 * Apply the equivalent presentation as inline styles to the safe HTML emitted
 * by marked, with particular care for GFM tables.
 */
function styleEmailHtml(html: string): string {
  return html
    .replace(/<h1>/g, '<h1 style="margin:20px 0 10px;font-size:20px;line-height:1.25;color:#111827">')
    .replace(/<h2>/g, '<h2 style="margin:18px 0 8px;font-size:16px;line-height:1.3;color:#111827">')
    .replace(/<h3>/g, '<h3 style="margin:16px 0 6px;font-size:14px;line-height:1.35;color:#111827">')
    .replace(/<p>/g, '<p style="margin:0 0 12px">')
    .replace(/<ul>/g, '<ul style="margin:0 0 12px;padding-left:24px">')
    .replace(/<ol>/g, '<ol style="margin:0 0 12px;padding-left:24px">')
    .replace(/<li>/g, '<li style="margin:4px 0">')
    .replace(/<blockquote>/g, '<blockquote style="margin:16px 0;padding-left:12px;border-left:3px solid #d1d5db;color:#4b5563">')
    .replace(/<pre>/g, '<pre style="margin:16px 0;padding:12px;overflow:auto;background:#f3f4f6;border:1px solid #d1d5db;border-radius:6px;white-space:pre-wrap;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;line-height:1.45">')
    .replace(/<code(?=[ >])/g, '<code style="padding:1px 4px;background:#f3f4f6;border-radius:3px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:0.9em"')
    .replace(/<table>([\s\S]*?)<\/table>/g, (_match, inner: string) => styleEmailTable(inner))
    .replace(/<a href=/g, '<a style="color:#2563eb;text-decoration:underline" href=');
}

function styleEmailTable(inner: string): string {
  const columnCount = (inner.match(/<th(?=[ >])/g) ?? []).length;
  const compact = columnCount > 6;
  const cellPadding = compact ? "5px 6px" : "6px 8px";
  const tableStyle = `width:100%;max-width:1120px;margin:16px 0;border-collapse:collapse;table-layout:auto;font-size:12px;line-height:1.4`;
  const headerStyle = `padding:${cellPadding};border:1px solid #d1d5db;background:#f3f4f6;color:#111827;font-size:12px;line-height:1.3;font-weight:600;vertical-align:top`;
  const cellStyle = `padding:${cellPadding};border:1px solid #d1d5db;color:#1f2937;font-size:12px;line-height:1.4;vertical-align:top;overflow-wrap:break-word;word-break:normal`;
  const styledInner = inner
    .replace(/<th(?=[ >])/g, `<th scope="col" style="${headerStyle}"`)
    .replace(/<td(?=[ >])/g, `<td style="${cellStyle}"`);
  return `<table role="table" style="${tableStyle}">${styledInner}</table>`;
}

function escapeRawHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function isSafeEmailUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:";
  } catch { return false; }
}

export function teamsAdaptiveCard(input: { subject: string; text: string; sessionUrl: string | null; mentionRecipients: TeamsMentionRecipient[] }) {
  const mentionText = input.mentionRecipients.length
    ? `Attention: ${input.mentionRecipients.map((recipient) => `<at>${recipient.name}</at>`).join(", ")}`
    : null;
  return {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    type: "AdaptiveCard",
    version: "1.4",
    // Teams host extension: use the available chat/channel canvas instead of
    // the default narrow card. Teams still constrains narrow/mobile layouts.
    msteams: {
      width: "Full",
      ...(input.mentionRecipients.length ? { entities: input.mentionRecipients.map((recipient) => ({
        type: "mention" as const,
        text: `<at>${recipient.name}</at>`,
        mentioned: recipient,
      })) } : {}),
    },
    body: [
      { type: "TextBlock", text: input.subject, weight: "Bolder", size: "Medium", wrap: true },
      ...(mentionText ? [{ type: "TextBlock", text: mentionText, wrap: true }] : []),
      { type: "TextBlock", text: input.text, wrap: true },
    ],
    ...(input.sessionUrl ? { actions: [{ type: "Action.OpenUrl", title: "Open session", url: input.sessionUrl }] } : {}),
  };
}

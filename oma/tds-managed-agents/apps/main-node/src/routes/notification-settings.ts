import { Hono } from "hono";
import { nanoid } from "nanoid";
import type { ScheduleActor } from "@open-managed-agents/agent-schedules";
import {
  SqlNotificationSettingsStore,
  type NotificationChannel,
  type SmtpSecurity,
  type TeamsMentionRecipient,
} from "../lib/notification-settings-store.js";
import { NodemailerSender } from "@open-managed-agents/email/adapters/nodemailer";

type Vars = { Variables: { tenant_id: string; auth_actor?: ScheduleActor } };

export function buildNotificationSettingsRoutes(deps: {
  store: SqlNotificationSettingsStore;
  authorizeAdmin: (input: { tenantId: string; actor?: ScheduleActor }) => Promise<boolean>;
}) {
  const app = new Hono<Vars>();
  const adminOnly = async (c: import("hono").Context<Vars>) => {
    if (await deps.authorizeAdmin({ tenantId: c.var.tenant_id, actor: c.var.auth_actor })) return null;
    return c.json({ error: "Only workspace owners and admins can manage notification settings." }, 403);
  };

  app.get("/smtp", async (c) => {
    const denied = await adminOnly(c); if (denied) return denied;
    return c.json({ data: await deps.store.listSmtp(c.var.tenant_id) });
  });
  app.post("/smtp", async (c) => {
    const denied = await adminOnly(c); if (denied) return denied;
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const security = body.security;
    if (!isSmtpSecurity(security) || !nonEmpty(body.name) || !nonEmpty(body.host) ||
        !Number.isInteger(body.port) || Number(body.port) < 1 || Number(body.port) > 65535 ||
        !nonEmpty(body.from_address) || (body.username !== undefined && body.username !== null && !nonEmpty(body.username)) ||
        (body.password !== undefined && body.password !== null && typeof body.password !== "string")) {
      return c.json({ error: "name, host, port, security, and from_address are required; security must be none, starttls, or tls" }, 400);
    }
    const result = await deps.store.createSmtp({
      tenantId: c.var.tenant_id, id: `smtp_${nanoid(16)}`, name: body.name as string,
      host: body.host as string, port: Number(body.port), security,
      fromAddress: body.from_address as string, username: body.username as string | undefined,
      password: body.password as string | undefined,
    });
    return c.json(result, 201);
  });
  app.patch("/smtp/:id", async (c) => {
    const denied = await adminOnly(c); if (denied) return denied;
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const security = body.security;
    if (!isSmtpSecurity(security) || !nonEmpty(body.name) || !nonEmpty(body.host) ||
        !Number.isInteger(body.port) || Number(body.port) < 1 || Number(body.port) > 65535 || !nonEmpty(body.from_address) ||
        (body.password !== undefined && body.password !== null && typeof body.password !== "string")) {
      return c.json({ error: "Invalid SMTP configuration" }, 400);
    }
    const result = await deps.store.updateSmtp({
      tenantId: c.var.tenant_id, id: c.req.param("id"), name: body.name as string,
      host: body.host as string, port: Number(body.port), security,
      fromAddress: body.from_address as string, username: body.username as string | null | undefined,
      password: body.password as string | undefined,
    });
    return result ? c.json(result) : c.json({ error: "SMTP configuration not found" }, 404);
  });
  app.post("/smtp/:id/test", async (c) => {
    const denied = await adminOnly(c); if (denied) return denied;
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    if (!validEmail(body.recipient)) return c.json({ error: "A valid test recipient is required" }, 400);
    const smtp = await deps.store.getSmtpDeliveryConfig(c.var.tenant_id, c.req.param("id"));
    if (!smtp) return c.json({ error: "SMTP configuration not found" }, 404);
    try {
      const sender = new NodemailerSender({ host: smtp.host, port: smtp.port, fromAddress: smtp.fromAddress,
        user: smtp.username, pass: smtp.password, secure: smtp.security === "tls", requireTLS: smtp.security === "starttls" });
      await sender.send({ to: body.recipient, subject: "OMA SMTP test", text: "This is a test email from OMA notification settings.", html: "<p>This is a test email from OMA notification settings.</p>" });
      return c.json({ sent: true });
    } catch (error) {
      return c.json({ error: "SMTP test failed", message: error instanceof Error ? error.message : String(error) }, 422);
    }
  });

  app.get("/endpoints", async (c) => {
    const denied = await adminOnly(c); if (denied) return denied;
    return c.json({ data: await deps.store.listEndpoints(c.var.tenant_id) });
  });
  app.post("/endpoints", async (c) => {
    const denied = await adminOnly(c); if (denied) return denied;
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const mentionRecipients = validMentionRecipients(body.mention_recipients);
    if (!nonEmpty(body.name) || !isChannel(body.channel) || !validWebhookUrl(body.url) || mentionRecipients === null) {
      return c.json({ error: "name, channel, and an http(s) url are required" }, 400);
    }
    return c.json(await deps.store.createEndpoint({
      tenantId: c.var.tenant_id, id: `ntf_${nanoid(16)}`, name: body.name as string,
      channel: body.channel, url: body.url as string, mentionRecipients: mentionRecipients ?? [],
    }), 201);
  });
  app.patch("/endpoints/:id", async (c) => {
    const denied = await adminOnly(c); if (denied) return denied;
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const mentionRecipients = validMentionRecipients(body.mention_recipients);
    if (!nonEmpty(body.name) || !isChannel(body.channel) || (body.url !== undefined && !validWebhookUrl(body.url)) || mentionRecipients === null) {
      return c.json({ error: "Invalid notification endpoint" }, 400);
    }
    const result = await deps.store.updateEndpoint({
      tenantId: c.var.tenant_id, id: c.req.param("id"), name: body.name as string,
      channel: body.channel, url: body.url as string | undefined, mentionRecipients,
    });
    return result ? c.json(result) : c.json({ error: "Notification endpoint not found" }, 404);
  });
  app.delete("/endpoints/:id", async (c) => {
    const denied = await adminOnly(c); if (denied) return denied;
    const deleted = await deps.store.archiveEndpoint(c.var.tenant_id, c.req.param("id"));
    return deleted ? c.json({ deleted: true }) : c.json({ error: "Notification endpoint not found" }, 404);
  });
  return app;
}

function nonEmpty(value: unknown): value is string { return typeof value === "string" && value.trim().length > 0; }
function isSmtpSecurity(value: unknown): value is SmtpSecurity { return value === "none" || value === "starttls" || value === "tls"; }
function isChannel(value: unknown): value is NotificationChannel { return value === "slack" || value === "teams"; }
function validWebhookUrl(value: unknown): value is string {
  if (!nonEmpty(value)) return false;
  try { const u = new URL(value); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; }
}
function validEmail(value: unknown): value is string { return nonEmpty(value) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }
function validMentionRecipients(value: unknown): TeamsMentionRecipient[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 20) return null;
  const seen = new Set<string>();
  const recipients: TeamsMentionRecipient[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const { id, name } = item as { id?: unknown; name?: unknown };
    if (!nonEmpty(id) || !nonEmpty(name) || id.length > 255 || name.length > 100 || /[<>\r\n]/.test(name)) return null;
    const key = id.toLocaleLowerCase();
    if (seen.has(key)) return null;
    seen.add(key); recipients.push({ id: id.trim(), name: name.trim() });
  }
  return recipients;
}

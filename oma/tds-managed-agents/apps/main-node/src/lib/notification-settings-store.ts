import type { SqlClient } from "@open-managed-agents/sql-client";

export type SmtpSecurity = "none" | "starttls" | "tls";
export type NotificationChannel = "slack" | "teams";
export type ScheduleNotifyOn = "always" | "success" | "failure";

/** Stable Microsoft Entra user identifier and the label rendered by Teams. */
export interface TeamsMentionRecipient {
  id: string;
  name: string;
}

export interface ScheduleNotificationRule {
  schedule_id: string;
  notify_on: ScheduleNotifyOn;
  smtp_config_id: string | null;
  email_recipients: string[];
  endpoint_ids: string[];
  include_pdf: boolean;
}

export interface SecretCipher {
  encrypt(value: string): Promise<string>;
  decrypt(value: string): Promise<string>;
}

export interface SmtpConfigView {
  id: string;
  name: string;
  host: string;
  port: number;
  security: SmtpSecurity;
  from_address: string;
  username: string | null;
  has_password: boolean;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface NotificationEndpointView {
  id: string;
  name: string;
  channel: NotificationChannel;
  mention_recipients: TeamsMentionRecipient[];
  has_url: boolean;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface ScheduleRun {
  id: string;
  tenant_id: string;
  schedule_id: string;
  session_id: string;
  trigger: "manual" | "cron";
  outcome: "success" | "failure";
}

export interface ScheduleRunNotificationContent {
  /** The final user-visible response, never a tool result or raw transcript. */
  finalResponse: string | null;
  /** A safe failure reason when the session did not reach idle. */
  errorMessage: string | null;
}

type SmtpRow = SmtpConfigView & { password_cipher: string | null };
type EndpointRow = Omit<NotificationEndpointView, "mention_recipients"> & {
  url_cipher: string;
  mention_recipients_json: string;
};

export class SqlNotificationSettingsStore {
  constructor(private readonly db: SqlClient, private readonly cipher: SecretCipher) {}

  async listSmtp(tenantId: string): Promise<SmtpConfigView[]> {
    const rows = await this.db.prepare(
      `SELECT id, name, host, port, security, from_address, username,
              password_cipher, status, created_at, updated_at
         FROM notification_smtp_configs
        WHERE tenant_id = ? AND status != 'archived'
        ORDER BY name ASC`,
    ).bind(tenantId).all<SmtpRow>();
    return (rows.results ?? []).map(({ password_cipher, ...row }) => ({
      ...row, has_password: Boolean(password_cipher),
    }));
  }

  async createSmtp(input: {
    tenantId: string; id: string; name: string; host: string; port: number;
    security: SmtpSecurity; fromAddress: string; username?: string; password?: string;
  }): Promise<SmtpConfigView> {
    const passwordCipher = input.password ? await this.cipher.encrypt(input.password) : null;
    const now = new Date().toISOString();
    await this.db.prepare(
      `INSERT INTO notification_smtp_configs
       (id, tenant_id, name, host, port, secure, security, from_address, username,
        password_cipher, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    ).bind(input.id, input.tenantId, input.name, input.host, input.port, input.security === "tls" ? 1 : 0,
      input.security, input.fromAddress, input.username ?? null, passwordCipher, now, now).run();
    return (await this.getSmtp(input.tenantId, input.id))!;
  }

  async getSmtp(tenantId: string, id: string): Promise<SmtpConfigView | null> {
    const row = await this.db.prepare(
      `SELECT id, name, host, port, security, from_address, username,
              password_cipher, status, created_at, updated_at
         FROM notification_smtp_configs WHERE tenant_id = ? AND id = ?`,
    ).bind(tenantId, id).first<SmtpRow>();
    if (!row) return null;
    const { password_cipher, ...view } = row;
    return { ...view, has_password: Boolean(password_cipher) };
  }

  async updateSmtp(input: {
    tenantId: string; id: string; name: string; host: string; port: number;
    security: SmtpSecurity; fromAddress: string; username?: string | null; password?: string;
  }): Promise<SmtpConfigView | null> {
    const current = await this.db.prepare(
      `SELECT password_cipher FROM notification_smtp_configs WHERE tenant_id = ? AND id = ? AND status != 'archived'`,
    ).bind(input.tenantId, input.id).first<{ password_cipher: string | null }>();
    if (!current) return null;
    const passwordCipher = input.password ? await this.cipher.encrypt(input.password) : current.password_cipher;
    await this.db.prepare(
      `UPDATE notification_smtp_configs SET name = ?, host = ?, port = ?, secure = ?, security = ?,
       from_address = ?, username = ?, password_cipher = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
    ).bind(input.name, input.host, input.port, input.security === "tls" ? 1 : 0, input.security, input.fromAddress,
      input.username ?? null, passwordCipher, new Date().toISOString(), input.tenantId, input.id).run();
    return this.getSmtp(input.tenantId, input.id);
  }

  async listEndpoints(tenantId: string): Promise<NotificationEndpointView[]> {
    const rows = await this.db.prepare(
      `SELECT id, name, channel, url_cipher, mention_recipients_json, status, created_at, updated_at
         FROM notification_endpoints
        WHERE tenant_id = ? AND status != 'archived' ORDER BY name ASC`,
    ).bind(tenantId).all<EndpointRow>();
    return (rows.results ?? []).map(toEndpointView);
  }

  async createEndpoint(input: {
    tenantId: string; id: string; name: string; channel: NotificationChannel; url: string;
    mentionRecipients: TeamsMentionRecipient[];
  }): Promise<NotificationEndpointView> {
    const now = new Date().toISOString();
    const urlCipher = await this.cipher.encrypt(input.url);
    await this.db.prepare(
      `INSERT INTO notification_endpoints
       (id, tenant_id, name, channel, url_cipher, mention_recipients_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    ).bind(input.id, input.tenantId, input.name, input.channel, urlCipher, JSON.stringify(input.mentionRecipients), now, now).run();
    return (await this.getEndpoint(input.tenantId, input.id))!;
  }

  async getEndpoint(tenantId: string, id: string): Promise<NotificationEndpointView | null> {
    const row = await this.db.prepare(
      `SELECT id, name, channel, url_cipher, mention_recipients_json, status, created_at, updated_at
         FROM notification_endpoints WHERE tenant_id = ? AND id = ?`,
    ).bind(tenantId, id).first<EndpointRow>();
    if (!row) return null;
    return toEndpointView(row);
  }

  async updateEndpoint(input: {
    tenantId: string; id: string; name: string; channel: NotificationChannel; url?: string;
    mentionRecipients?: TeamsMentionRecipient[];
  }): Promise<NotificationEndpointView | null> {
    const urlCipher = input.url ? await this.cipher.encrypt(input.url) : null;
    await this.db.prepare(
      `UPDATE notification_endpoints SET name = ?, channel = ?, mention_recipients_json = COALESCE(?, mention_recipients_json),
       url_cipher = COALESCE(?, url_cipher), updated_at = ?
       WHERE tenant_id = ? AND id = ? AND status != 'archived'`,
    ).bind(input.name, input.channel, input.mentionRecipients === undefined ? null : JSON.stringify(input.mentionRecipients), urlCipher, new Date().toISOString(), input.tenantId, input.id).run();
    return this.getEndpoint(input.tenantId, input.id);
  }

  async archiveEndpoint(tenantId: string, id: string): Promise<boolean> {
    const result = await this.db.prepare(
      `UPDATE notification_endpoints SET status = 'archived', updated_at = ?
       WHERE tenant_id = ? AND id = ? AND status != 'archived'`,
    ).bind(new Date().toISOString(), tenantId, id).run();
    return result.meta.changes > 0;
  }

  async getScheduleRule(tenantId: string, scheduleId: string): Promise<ScheduleNotificationRule | null> {
    const row = await this.db.prepare(
      `SELECT schedule_id, on_outcome, smtp_config_id, email_recipients_json, endpoint_ids_json, include_pdf
         FROM agent_schedule_notification_rules WHERE tenant_id = ? AND schedule_id = ?`,
    ).bind(tenantId, scheduleId).first<{
      schedule_id: string; on_outcome: ScheduleNotifyOn; smtp_config_id: string | null;
      email_recipients_json: string; endpoint_ids_json: string; include_pdf?: number | boolean;
    }>();
    if (!row) return null;
    return {
      schedule_id: row.schedule_id,
      notify_on: row.on_outcome,
      smtp_config_id: row.smtp_config_id,
      email_recipients: parseStringArray(row.email_recipients_json),
      endpoint_ids: parseStringArray(row.endpoint_ids_json),
      include_pdf: row.include_pdf === 1 || row.include_pdf === true,
    };
  }

  async saveScheduleRule(input: {
    tenantId: string; scheduleId: string; notifyOn: ScheduleNotifyOn;
    smtpConfigId: string | null; emailRecipients: string[]; endpointIds: string[]; includePdf?: boolean;
  }): Promise<ScheduleNotificationRule> {
    const now = new Date().toISOString();
    await this.db.prepare(
      `INSERT INTO agent_schedule_notification_rules
       (schedule_id, tenant_id, on_outcome, smtp_config_id, email_recipients_json,
        endpoint_ids_json, include_pdf, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(schedule_id) DO UPDATE SET
         on_outcome = excluded.on_outcome, smtp_config_id = excluded.smtp_config_id,
         email_recipients_json = excluded.email_recipients_json,
         endpoint_ids_json = excluded.endpoint_ids_json, include_pdf = excluded.include_pdf, updated_at = excluded.updated_at`,
    ).bind(input.scheduleId, input.tenantId, input.notifyOn, input.smtpConfigId,
      JSON.stringify(input.emailRecipients), JSON.stringify(input.endpointIds), input.includePdf ? 1 : 0, now, now).run();
    return (await this.getScheduleRule(input.tenantId, input.scheduleId))!;
  }

  async deleteScheduleRule(tenantId: string, scheduleId: string): Promise<void> {
    await this.db.prepare(
      "DELETE FROM agent_schedule_notification_rules WHERE tenant_id = ? AND schedule_id = ?",
    ).bind(tenantId, scheduleId).run();
  }

  async recordScheduleRun(input: { id: string; tenantId: string; scheduleId: string; sessionId: string; trigger: "manual" | "cron" }): Promise<void> {
    await this.db.prepare(
      `INSERT OR IGNORE INTO agent_schedule_runs
       (id, tenant_id, schedule_id, session_id, trigger, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(input.id, input.tenantId, input.scheduleId, input.sessionId, input.trigger, new Date().toISOString()).run();
  }

  async listCompletedScheduleRuns(limit = 50): Promise<ScheduleRun[]> {
    const rows = await this.db.prepare(
      `SELECT r.id, r.tenant_id, r.schedule_id, r.session_id, r.trigger,
              CASE WHEN terminal.type = 'session.status_idle' THEN 'success' ELSE 'failure' END AS outcome
         FROM agent_schedule_runs r
         JOIN session_events terminal ON terminal.session_id = r.session_id
        WHERE r.notifications_enqueued_at IS NULL
          AND terminal.seq = (
            SELECT MAX(e.seq) FROM session_events e
             WHERE e.session_id = r.session_id
               AND e.type IN ('session.status_idle', 'session.error', 'session.status_terminated')
          )
        ORDER BY r.created_at ASC LIMIT ?`,
    ).bind(limit).all<ScheduleRun>();
    return rows.results ?? [];
  }

  async getScheduleRunNotificationContent(run: ScheduleRun): Promise<ScheduleRunNotificationContent> {
    if (run.outcome === "success") {
      const row = await this.db.prepare(
        `SELECT data FROM session_events
          WHERE session_id = ? AND type = 'agent.message'
          ORDER BY seq DESC LIMIT 1`,
      ).bind(run.session_id).first<{ data: string }>();
      return { finalResponse: row ? extractAgentMessageText(row.data) : null, errorMessage: null };
    }
    const row = await this.db.prepare(
      `SELECT data FROM session_events
        WHERE session_id = ? AND type IN ('session.error', 'session.status_terminated')
        ORDER BY seq DESC LIMIT 1`,
    ).bind(run.session_id).first<{ data: string }>();
    return { finalResponse: null, errorMessage: row ? extractFailureMessage(row.data) : null };
  }

  async markScheduleRunNotified(runId: string): Promise<void> {
    await this.db.prepare(
      "UPDATE agent_schedule_runs SET notifications_enqueued_at = ? WHERE id = ?",
    ).bind(new Date().toISOString(), runId).run();
  }

  async claimDelivery(input: { id: string; scheduleId: string; sessionId: string; destinationId: string; destinationType: string }): Promise<boolean> {
    const now = new Date().toISOString();
    const result = await this.db.prepare(
      `INSERT OR IGNORE INTO agent_schedule_notification_deliveries
       (id, schedule_id, session_id, destination_id, destination_type, state, attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'sending', 1, ?, ?)`,
    ).bind(input.id, input.scheduleId, input.sessionId, input.destinationId, input.destinationType, now, now).run();
    return result.meta.changes > 0;
  }

  async finishDelivery(sessionId: string, destinationId: string, state: "sent" | "failed", lastError?: string): Promise<void> {
    await this.db.prepare(
      `UPDATE agent_schedule_notification_deliveries
          SET state = ?, last_error = ?, updated_at = ?
        WHERE session_id = ? AND destination_id = ?`,
    ).bind(state, lastError ?? null, new Date().toISOString(), sessionId, destinationId).run();
  }

  async listScheduleDeliveries(tenantId: string, scheduleId: string): Promise<Array<{
    session_id: string; destination_id: string; destination_type: string; state: string;
    attempts: number; last_error: string | null; created_at: string; updated_at: string;
  }>> {
    const rows = await this.db.prepare(
      `SELECT d.session_id, d.destination_id, d.destination_type, d.state, d.attempts,
              d.last_error, d.created_at, d.updated_at
         FROM agent_schedule_notification_deliveries d
         JOIN agent_schedule_runs r ON r.session_id = d.session_id
        WHERE r.tenant_id = ? AND r.schedule_id = ?
        ORDER BY d.created_at DESC LIMIT 200`,
    ).bind(tenantId, scheduleId).all<{
      session_id: string; destination_id: string; destination_type: string; state: string;
      attempts: number; last_error: string | null; created_at: string; updated_at: string;
    }>();
    return rows.results ?? [];
  }

  async deleteScheduleRunHistory(tenantId: string, scheduleId: string): Promise<number> {
    const sessions = `SELECT session_id FROM agent_schedule_runs WHERE tenant_id = ? AND schedule_id = ?`;
    await this.db.prepare(`DELETE FROM agent_schedule_notification_deliveries WHERE session_id IN (${sessions})`).bind(tenantId, scheduleId).run();
    const result = await this.db.prepare(`DELETE FROM agent_schedule_runs WHERE tenant_id = ? AND schedule_id = ?`).bind(tenantId, scheduleId).run();
    return result.meta.changes;
  }

  async pruneScheduleRunHistory(nowMs = Date.now()): Promise<number> {
    const oldRuns = `SELECT r.session_id FROM agent_schedule_runs r
      JOIN agent_schedules s ON s.id = r.schedule_id AND s.tenant_id = r.tenant_id
      WHERE s.history_retention_days IS NOT NULL
        AND r.created_at < (? - (s.history_retention_days * 86400000))`;
    await this.db.prepare(`DELETE FROM agent_schedule_notification_deliveries WHERE session_id IN (${oldRuns})`).bind(nowMs).run();
    const result = await this.db.prepare(`DELETE FROM agent_schedule_runs WHERE session_id IN (${oldRuns})`).bind(nowMs).run();
    return result.meta.changes;
  }

  async listScheduleRunHistory(tenantId: string, scheduleId: string): Promise<Array<{
    id: string; session_id: string; trigger: "manual" | "cron"; created_at: string;
    session_title: string | null; session_status: string | null; outcome: "success" | "failure" | null;
    deliveries: Array<{ destination_id: string; destination_type: string; state: string; attempts: number; last_error: string | null; updated_at: string }>;
  }>> {
    const rows = await this.db.prepare(
      `SELECT r.id, r.session_id, r.trigger, r.created_at, s.title AS session_title, s.status AS session_status,
              terminal.type AS terminal_type
         FROM agent_schedule_runs r
         LEFT JOIN sessions s ON s.id = r.session_id AND s.tenant_id = r.tenant_id
         LEFT JOIN session_events terminal ON terminal.session_id = r.session_id
           AND terminal.seq = (SELECT MAX(e.seq) FROM session_events e WHERE e.session_id = r.session_id
             AND e.type IN ('session.status_idle', 'session.error', 'session.status_terminated'))
        WHERE r.tenant_id = ? AND r.schedule_id = ?
        ORDER BY r.created_at DESC LIMIT 100`,
    ).bind(tenantId, scheduleId).all<{
      id: string; session_id: string; trigger: "manual" | "cron"; created_at: string;
      session_title: string | null; session_status: string | null; terminal_type: string | null;
    }>();
    const deliveries = await this.listScheduleDeliveries(tenantId, scheduleId);
    const bySession = new Map<string, Array<{ destination_id: string; destination_type: string; state: string; attempts: number; last_error: string | null; updated_at: string }>>();
    for (const delivery of deliveries) {
      const list = bySession.get(delivery.session_id) ?? [];
      list.push({ destination_id: delivery.destination_id, destination_type: delivery.destination_type, state: delivery.state, attempts: delivery.attempts, last_error: delivery.last_error, updated_at: delivery.updated_at });
      bySession.set(delivery.session_id, list);
    }
    return (rows.results ?? []).map((row) => ({
      id: row.id, session_id: row.session_id, trigger: row.trigger, created_at: row.created_at,
      session_title: row.session_title, session_status: row.session_status,
      outcome: row.terminal_type === "session.status_idle" ? "success" : row.terminal_type ? "failure" : null,
      deliveries: bySession.get(row.session_id) ?? [],
    }));
  }

  async getSmtpDeliveryConfig(tenantId: string, id: string): Promise<{ host: string; port: number; security: SmtpSecurity; fromAddress: string; username: string | undefined; password: string | undefined } | null> {
    const row = await this.db.prepare(
      `SELECT host, port, security, from_address, username, password_cipher
         FROM notification_smtp_configs WHERE tenant_id = ? AND id = ? AND status = 'active'`,
    ).bind(tenantId, id).first<{ host: string; port: number; security: SmtpSecurity; from_address: string; username: string | null; password_cipher: string | null }>();
    if (!row) return null;
    return { host: row.host, port: row.port, security: row.security, fromAddress: row.from_address,
      username: row.username ?? undefined, password: row.password_cipher ? await this.cipher.decrypt(row.password_cipher) : undefined };
  }

  async getEndpointDeliveryUrl(tenantId: string, id: string): Promise<{ channel: NotificationChannel; url: string; mentionRecipients: TeamsMentionRecipient[] } | null> {
    const row = await this.db.prepare(
      `SELECT channel, url_cipher, mention_recipients_json FROM notification_endpoints WHERE tenant_id = ? AND id = ? AND status = 'active'`,
    ).bind(tenantId, id).first<{ channel: NotificationChannel; url_cipher: string; mention_recipients_json: string }>();
    return row ? { channel: row.channel, url: await this.cipher.decrypt(row.url_cipher), mentionRecipients: parseMentionRecipients(row.mention_recipients_json) } : null;
  }
}

function toEndpointView(row: EndpointRow): NotificationEndpointView {
  const { url_cipher, mention_recipients_json, ...view } = row;
  return { ...view, mention_recipients: parseMentionRecipients(mention_recipients_json), has_url: Boolean(url_cipher) };
}

function parseMentionRecipients(value: string): TeamsMentionRecipient[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((recipient): recipient is TeamsMentionRecipient =>
      typeof recipient === "object" && recipient !== null &&
      typeof (recipient as { id?: unknown }).id === "string" &&
      typeof (recipient as { name?: unknown }).name === "string",
    );
  } catch { return []; }
}

function parseStringArray(value: string): string[] {
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) && parsed.every((x) => typeof x === "string") ? parsed : []; }
  catch { return []; }
}

function extractAgentMessageText(raw: string): string | null {
  try {
    const event = JSON.parse(raw) as { content?: unknown };
    if (!Array.isArray(event.content)) return null;
    const text = event.content
      .filter((block): block is { type?: unknown; text?: unknown } => typeof block === "object" && block !== null)
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("\n")
      .trim();
    return text || null;
  } catch { return null; }
}

function extractFailureMessage(raw: string): string | null {
  try {
    const event = JSON.parse(raw) as { message?: unknown; error?: unknown; reason?: unknown };
    for (const value of [event.message, event.error, event.reason]) {
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  } catch { /* a missing message is a valid terminal state */ }
  return null;
}

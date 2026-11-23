import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { SessionEvent } from "@open-managed-agents/shared";
import { getLogger } from "@open-managed-agents/observability";

const log = getLogger("node-webhooks");

/**
 * Startup compatibility guard. Drizzle owns the canonical migrations, but
 * this keeps existing on-prem databases safe when an image was built with a
 * migration SQL file but without its journal entry.
 */
export async function ensureWebhookSchema(sql: SqlClient): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id TEXT PRIMARY KEY NOT NULL,
      tenant_id TEXT NOT NULL,
      url TEXT NOT NULL,
      event_types_json TEXT NOT NULL,
      app_ids_json TEXT NOT NULL DEFAULT '[]',
      agent_ids_json TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 1,
      signing_secret_cipher TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      deleted_at BIGINT
    );
    CREATE INDEX IF NOT EXISTS webhook_subscriptions_tenant_idx
      ON webhook_subscriptions (tenant_id);

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY NOT NULL,
      tenant_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      session_event_seq INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      UNIQUE (tenant_id, session_id, session_event_seq)
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id TEXT PRIMARY KEY NOT NULL,
      webhook_event_id TEXT NOT NULL,
      subscription_id TEXT NOT NULL,
      url_snapshot TEXT NOT NULL,
      signing_secret_cipher_snapshot TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at BIGINT NOT NULL,
      last_error TEXT,
      delivered_at BIGINT,
      created_at BIGINT NOT NULL,
      UNIQUE (subscription_id, webhook_event_id)
    );
    CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx
      ON webhook_deliveries (status, next_attempt_at);
  `);
  // `CREATE TABLE IF NOT EXISTS` cannot extend installations made before
  // subscription filters existed.  Keep this guard so on-prem upgrades are
  // safe even when a migration journal was not persisted with the image.
  for (const column of [
    "app_ids_json TEXT NOT NULL DEFAULT '[]'",
    "agent_ids_json TEXT NOT NULL DEFAULT '[]'",
  ]) {
    await sql.exec(`ALTER TABLE webhook_subscriptions ADD COLUMN ${column}`).catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!/duplicate column|already exists/i.test(message)) throw error;
    });
  }
}

export const WEBHOOK_SESSION_EVENT_TYPES = new Set([
  "session.status_running",
  "session.status_idle",
  "session.status_rescheduled",
  "session.status_terminated",
  "session.error",
  "session.requires_action",
]);

export type WebhookSessionEventType =
  | "session.status_running"
  | "session.status_idle"
  | "session.status_rescheduled"
  | "session.status_terminated"
  | "session.error"
  | "session.requires_action";

export interface WebhookSubscription {
  id: string;
  url: string;
  event_types: WebhookSessionEventType[];
  /** Empty means every app/agent is included. */
  app_ids: string[];
  /** Empty means every app/agent is included. */
  agent_ids: string[];
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface WebhookDelivery {
  id: string;
  webhook_event_id: string;
  event_type: WebhookSessionEventType;
  session_id: string;
  status: "pending" | "delivering" | "delivered" | "failed";
  attempt_count: number;
  last_error: string | null;
  created_at: string;
  delivered_at: string | null;
}

type SubscriptionRow = {
  id: string;
  url: string;
  event_types_json: string;
  app_ids_json: string;
  agent_ids_json: string;
  enabled: number | boolean;
  created_at: number;
  updated_at: number;
  signing_secret_cipher: string;
};

function iso(value: number): string {
  return new Date(value).toISOString();
}

function toSubscription(row: SubscriptionRow): WebhookSubscription {
  return {
    id: row.id,
    url: row.url,
    event_types: JSON.parse(row.event_types_json) as WebhookSessionEventType[],
    app_ids: parseIdList(row.app_ids_json),
    agent_ids: parseIdList(row.agent_ids_json),
    enabled: Boolean(row.enabled),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function parseIdList(value: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed : [];
  } catch { return []; }
}

function secretKey(rootSecret: string): Buffer {
  return createHash("sha256").update(rootSecret).digest();
}

function encrypt(rootSecret: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey(rootSecret), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${ciphertext.toString("base64url")}`;
}

function decrypt(rootSecret: string, value: string): string {
  const [ivValue, tagValue, ciphertextValue] = value.split(".");
  if (!ivValue || !tagValue || !ciphertextValue) throw new Error("Invalid webhook signing secret");
  const decipher = createDecipheriv("aes-256-gcm", secretKey(rootSecret), Buffer.from(ivValue, "base64url"));
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextValue, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export class NodeWebhookStore {
  constructor(
    private sql: SqlClient,
    private rootSecret: string,
  ) {}

  async create(input: {
    tenantId: string;
    url: string;
    eventTypes: WebhookSessionEventType[];
    appIds?: string[];
    agentIds?: string[];
  }): Promise<{ subscription: WebhookSubscription; signingSecret: string }> {
    const now = Date.now();
    const id = `whs_${randomUUID().replaceAll("-", "")}`;
    const signingSecret = `oma_whsec_${randomBytes(32).toString("base64url")}`;
    await this.sql.prepare(
      `INSERT INTO webhook_subscriptions
        (id, tenant_id, url, event_types_json, app_ids_json, agent_ids_json, enabled, signing_secret_cipher, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    ).bind(id, input.tenantId, input.url, JSON.stringify(input.eventTypes), JSON.stringify(input.appIds ?? []), JSON.stringify(input.agentIds ?? []), encrypt(this.rootSecret, signingSecret), now, now).run();
    return {
      subscription: { id, url: input.url, event_types: input.eventTypes, app_ids: input.appIds ?? [], agent_ids: input.agentIds ?? [], enabled: true, created_at: iso(now), updated_at: iso(now) },
      signingSecret,
    };
  }

  async list(tenantId: string): Promise<WebhookSubscription[]> {
    const rows = await this.sql.prepare(
      `SELECT id, url, event_types_json, app_ids_json, agent_ids_json, enabled, created_at, updated_at, signing_secret_cipher
       FROM webhook_subscriptions WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`,
    ).bind(tenantId).all<SubscriptionRow>();
    return (rows.results ?? []).map(toSubscription);
  }

  async get(tenantId: string, id: string): Promise<WebhookSubscription | null> {
    const row = await this.sql.prepare(
      `SELECT id, url, event_types_json, app_ids_json, agent_ids_json, enabled, created_at, updated_at, signing_secret_cipher
       FROM webhook_subscriptions WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL`,
    ).bind(tenantId, id).first<SubscriptionRow>();
    return row ? toSubscription(row) : null;
  }

  async update(input: {
    tenantId: string;
    id: string;
    url?: string;
    eventTypes?: WebhookSessionEventType[];
    appIds?: string[];
    agentIds?: string[];
    enabled?: boolean;
  }): Promise<WebhookSubscription | null> {
    const existing = await this.get(input.tenantId, input.id);
    if (!existing) return null;
    const now = Date.now();
    const url = input.url ?? existing.url;
    const eventTypes = input.eventTypes ?? existing.event_types;
    const appIds = input.appIds ?? existing.app_ids;
    const agentIds = input.agentIds ?? existing.agent_ids;
    const enabled = input.enabled ?? existing.enabled;
    await this.sql.prepare(
      `UPDATE webhook_subscriptions SET url = ?, event_types_json = ?, app_ids_json = ?, agent_ids_json = ?, enabled = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL`,
    ).bind(url, JSON.stringify(eventTypes), JSON.stringify(appIds), JSON.stringify(agentIds), enabled ? 1 : 0, now, input.tenantId, input.id).run();
    return { id: input.id, url, event_types: eventTypes, app_ids: appIds, agent_ids: agentIds, enabled, created_at: existing.created_at, updated_at: iso(now) };
  }

  async delete(tenantId: string, id: string): Promise<boolean> {
    const result = await this.sql.prepare(
      "UPDATE webhook_subscriptions SET deleted_at = ?, enabled = 0, updated_at = ? WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL",
    ).bind(Date.now(), Date.now(), tenantId, id).run();
    return result.meta.changes > 0;
  }

  async listDeliveries(tenantId: string, subscriptionId: string): Promise<WebhookDelivery[] | null> {
    const subscription = await this.get(tenantId, subscriptionId);
    if (!subscription) return null;
    const rows = await this.sql.prepare(
      `SELECT d.id, d.webhook_event_id, e.event_type, e.session_id, d.status,
              d.attempt_count, d.last_error, d.created_at, d.delivered_at
         FROM webhook_deliveries d
         JOIN webhook_events e ON e.id = d.webhook_event_id
        WHERE d.subscription_id = ?
        ORDER BY d.created_at DESC LIMIT 50`,
    ).bind(subscriptionId).all<{
      id: string;
      webhook_event_id: string;
      event_type: WebhookSessionEventType;
      session_id: string;
      status: WebhookDelivery["status"];
      attempt_count: number;
      last_error: string | null;
      created_at: number;
      delivered_at: number | null;
    }>();
    return (rows.results ?? []).map((row) => ({
      ...row,
      created_at: iso(row.created_at),
      delivered_at: row.delivered_at === null ? null : iso(row.delivered_at),
    }));
  }

  async retryFailedDelivery(input: {
    tenantId: string;
    subscriptionId: string;
    deliveryId: string;
  }): Promise<boolean> {
    const result = await this.sql.prepare(
      `UPDATE webhook_deliveries
          SET status = 'pending', attempt_count = 0, next_attempt_at = ?, last_error = NULL
        WHERE id = ? AND subscription_id = ? AND status = 'failed'
          AND EXISTS (
            SELECT 1 FROM webhook_subscriptions s
             WHERE s.id = webhook_deliveries.subscription_id
               AND s.tenant_id = ? AND s.deleted_at IS NULL
          )`,
    ).bind(Date.now(), input.deliveryId, input.subscriptionId, input.tenantId).run();
    return result.meta.changes > 0;
  }

  async enqueueSessionEvent(input: {
    tenantId: string;
    sessionId: string;
    sessionEventSeq: number;
    eventType: WebhookSessionEventType;
    agentId: string | null;
    appIds: string[];
  }): Promise<boolean> {
    const createdAt = Date.now();
    const eventId = `whe_${randomUUID().replaceAll("-", "")}`;
    const payload = JSON.stringify({
      type: "event",
      id: eventId,
      created_at: iso(createdAt),
      data: { type: input.eventType, id: input.sessionId, tenant_id: input.tenantId, agent_id: input.agentId, app_ids: input.appIds },
    });
    const inserted = await this.sql.prepare(
      `INSERT INTO webhook_events (id, tenant_id, session_id, session_event_seq, event_type, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id, session_id, session_event_seq) DO NOTHING`,
    ).bind(eventId, input.tenantId, input.sessionId, input.sessionEventSeq, input.eventType, payload, createdAt).run();
    if (inserted.meta.changes === 0) return false;

    const subscriptions = await this.sql.prepare(
      `SELECT id, url, event_types_json, app_ids_json, agent_ids_json, signing_secret_cipher FROM webhook_subscriptions
       WHERE tenant_id = ? AND enabled = 1 AND deleted_at IS NULL`,
    ).bind(input.tenantId).all<Pick<SubscriptionRow, "id" | "url" | "event_types_json" | "app_ids_json" | "agent_ids_json" | "signing_secret_cipher">>();
    const dueAt = Date.now();
    const statements = (subscriptions.results ?? [])
      .filter((row) => (JSON.parse(row.event_types_json) as string[]).includes(input.eventType))
      .filter((row) => matchesFilters(row, input.agentId, input.appIds))
      .map((row) => this.sql.prepare(
        `INSERT INTO webhook_deliveries
          (id, webhook_event_id, subscription_id, url_snapshot, signing_secret_cipher_snapshot, status, attempt_count, next_attempt_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)
         ON CONFLICT(subscription_id, webhook_event_id) DO NOTHING`,
      ).bind(`whd_${randomUUID().replaceAll("-", "")}`, eventId, row.id, row.url, row.signing_secret_cipher, dueAt, dueAt));
    if (statements.length) await this.sql.batch(statements);
    return true;
  }

  decryptSecret(value: string): string {
    return decrypt(this.rootSecret, value);
  }
}

function matchesFilters(row: Pick<SubscriptionRow, "app_ids_json" | "agent_ids_json">, agentId: string | null, appIds: string[]): boolean {
  const agents = parseIdList(row.agent_ids_json);
  const apps = parseIdList(row.app_ids_json);
  return (!agents.length || (agentId !== null && agents.includes(agentId)))
    && (!apps.length || appIds.some((appId) => apps.includes(appId)));
}

type DeliveryRow = {
  id: string;
  webhook_event_id: string;
  url_snapshot: string;
  signing_secret_cipher_snapshot: string;
  attempt_count: number;
  payload_json: string;
};

export class NodeWebhookDeliveryWorker {
  private draining: Promise<void> | null = null;

  constructor(
    private sql: SqlClient,
    private store: NodeWebhookStore,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  drainSoon(): void {
    if (!this.draining) {
      this.draining = this.drain().finally(() => { this.draining = null; });
    }
  }

  async drain(): Promise<void> {
    const now = Date.now();
    const rows = await this.sql.prepare(
      `SELECT d.id, d.webhook_event_id, d.url_snapshot, d.signing_secret_cipher_snapshot, d.attempt_count, e.payload_json
       FROM webhook_deliveries d JOIN webhook_events e ON e.id = d.webhook_event_id
       WHERE d.status = 'pending' AND d.next_attempt_at <= ? ORDER BY d.created_at LIMIT 50`,
    ).bind(now).all<DeliveryRow>();
    for (const row of rows.results ?? []) await this.deliver(row);
  }

  private async deliver(row: DeliveryRow): Promise<void> {
    const claim = await this.sql.prepare(
      "UPDATE webhook_deliveries SET status = 'delivering' WHERE id = ? AND status = 'pending'",
    ).bind(row.id).run();
    if (claim.meta.changes === 0) return;

    const timestamp = Math.floor(Date.now() / 1000).toString();
    log.info({
      op: "webhook.delivery.attempt",
      webhook_delivery_id: row.id,
      webhook_event_id: row.webhook_event_id,
      attempt: row.attempt_count + 1,
      url: row.url_snapshot,
    }, "attempting webhook delivery");
    const signature = createHmac("sha256", this.store.decryptSecret(row.signing_secret_cipher_snapshot))
      .update(`${row.webhook_event_id}.${timestamp}.${row.payload_json}`)
      .digest("base64");
    try {
      const response = await this.fetchImpl(row.url_snapshot, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/json",
          "user-agent": "OpenManagedAgents-Webhooks/1",
          "webhook-id": row.webhook_event_id,
          "webhook-timestamp": timestamp,
          "webhook-signature": `v1,${signature}`,
        },
        body: row.payload_json,
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status >= 200 && response.status < 300) {
        await this.sql.prepare("UPDATE webhook_deliveries SET status = 'delivered', delivered_at = ? WHERE id = ?")
          .bind(Date.now(), row.id).run();
        log.info({
          op: "webhook.delivery.delivered",
          webhook_delivery_id: row.id,
          webhook_event_id: row.webhook_event_id,
          status: response.status,
        }, "webhook delivery succeeded");
        return;
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        await this.fail(row, `HTTP ${response.status}`, true);
        return;
      }
      await this.fail(row, `HTTP ${response.status}`, false);
    } catch (err) {
      await this.fail(row, err instanceof Error ? err.message : String(err), false);
    }
  }

  private async fail(row: DeliveryRow, error: string, permanent: boolean): Promise<void> {
    const attempts = row.attempt_count + 1;
    const exhausted = permanent || attempts >= 4;
    const delays = [60_000, 5 * 60_000, 15 * 60_000];
    const retryDelayMs = delays[attempts - 1] ?? 0;
    await this.sql.prepare(
      "UPDATE webhook_deliveries SET status = ?, attempt_count = ?, next_attempt_at = ?, last_error = ? WHERE id = ?",
    ).bind(exhausted ? "failed" : "pending", attempts, Date.now() + retryDelayMs, error.slice(0, 1000), row.id).run();
    log.warn({
      webhook_delivery_id: row.id,
      webhook_event_id: row.webhook_event_id,
      op: exhausted ? "webhook.delivery.failed" : "webhook.delivery.retry_scheduled",
      attempt: attempts,
      retry_after_ms: exhausted ? undefined : retryDelayMs,
      error,
    }, exhausted ? "webhook delivery failed" : "webhook delivery will be retried");
  }
}

export class NodeWebhookPublisher {
  constructor(
    private sql: SqlClient,
    private store: NodeWebhookStore,
    private worker: NodeWebhookDeliveryWorker,
  ) {}

  onSessionEvent(sessionId: string, event: SessionEvent & { seq?: number }): void {
    if (!WEBHOOK_SESSION_EVENT_TYPES.has(event.type)) return;
    void this.enqueue(sessionId, event.type as WebhookSessionEventType, event.seq).catch((err) => {
      log.warn({ err, session_id: sessionId, op: "webhook.enqueue.failed" }, "webhook enqueue failed");
    });
  }

  private async enqueue(sessionId: string, eventType: WebhookSessionEventType, suppliedSeq?: number): Promise<void> {
    const session = await this.sql.prepare("SELECT tenant_id, agent_id FROM sessions WHERE id = ?").bind(sessionId).first<{ tenant_id: string; agent_id: string | null }>();
    if (!session) return;
    let seq = suppliedSeq;
    if (seq === undefined) {
      const stored = await this.sql.prepare(
        "SELECT seq FROM session_events WHERE session_id = ? AND type = ? ORDER BY seq DESC LIMIT 1",
      ).bind(sessionId, eventType).first<{ seq: number }>();
      if (!stored) return;
      seq = stored.seq;
    }
    const apps = await this.sql.prepare("SELECT app_id FROM app_sessions WHERE tenant_id = ? AND session_id = ?").bind(session.tenant_id, sessionId).all<{ app_id: string }>();
    const inserted = await this.store.enqueueSessionEvent({ tenantId: session.tenant_id, sessionId, sessionEventSeq: seq, eventType, agentId: session.agent_id, appIds: (apps.results ?? []).map((row) => row.app_id) });
    if (inserted) this.worker.drainSoon();
  }
}

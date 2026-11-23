import type { Client } from "../client.js";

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
  /** Empty means all Apps. Combined with agent_ids using AND. */
  app_ids: string[];
  /** Empty means all Agents. Combined with app_ids using AND. */
  agent_ids: string[];
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateWebhookSubscriptionInput {
  url: string;
  event_types: WebhookSessionEventType[];
  app_ids?: string[];
  agent_ids?: string[];
}

export interface CreatedWebhookSubscription extends WebhookSubscription {
  /** Returned once at creation. Persist it in the webhook consumer. */
  signing_secret: string;
}

export interface UpdateWebhookSubscriptionInput {
  url?: string;
  event_types?: WebhookSessionEventType[];
  app_ids?: string[];
  agent_ids?: string[];
  enabled?: boolean;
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

export class WebhookSubscriptionsResource {
  constructor(private readonly client: Client) {}

  async create(input: CreateWebhookSubscriptionInput): Promise<CreatedWebhookSubscription> {
    return this.client.request("POST", "/v1/webhook_subscriptions", { body: input });
  }

  async list(): Promise<{ data: WebhookSubscription[] }> {
    return this.client.request("GET", "/v1/webhook_subscriptions");
  }

  async retrieve(id: string): Promise<WebhookSubscription> {
    return this.client.request("GET", `/v1/webhook_subscriptions/${id}`);
  }

  async update(id: string, input: UpdateWebhookSubscriptionInput): Promise<WebhookSubscription> {
    return this.client.request("PATCH", `/v1/webhook_subscriptions/${id}`, { body: input });
  }

  async delete(id: string): Promise<void> {
    await this.client.request("DELETE", `/v1/webhook_subscriptions/${id}`);
  }

  async listDeliveries(id: string): Promise<{ data: WebhookDelivery[] }> {
    return this.client.request("GET", `/v1/webhook_subscriptions/${id}/deliveries`);
  }

  async retryDelivery(id: string, deliveryId: string): Promise<{ retried: true }> {
    return this.client.request("POST", `/v1/webhook_subscriptions/${id}/deliveries/${deliveryId}/retry`);
  }
}

import type { Client } from "../client.js";

export type NotificationChannel = "slack" | "teams";
export type SmtpSecurity = "none" | "starttls" | "tls";

export interface NotificationSmtp {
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

export interface NotificationEndpoint {
  id: string;
  name: string;
  channel: NotificationChannel;
  mention_recipients: Array<{ id: string; name: string }>;
  has_url: boolean;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface CreateNotificationSmtpInput {
  name: string;
  host: string;
  port: number;
  security: SmtpSecurity;
  from_address: string;
  username?: string;
  password?: string;
}

export interface CreateNotificationEndpointInput {
  name: string;
  channel: NotificationChannel;
  url: string;
  mention_recipients?: Array<{ id: string; name: string }>;
}

export class NotificationSettingsResource {
  readonly smtp: NotificationSmtpResource;
  readonly endpoints: NotificationEndpointsResource;

  constructor(client: Client) {
    this.smtp = new NotificationSmtpResource(client);
    this.endpoints = new NotificationEndpointsResource(client);
  }
}

export class NotificationSmtpResource {
  constructor(private readonly client: Client) {}
  async list(): Promise<{ data: NotificationSmtp[] }> { return this.client.request("GET", "/v1/notification-settings/smtp"); }
  async create(input: CreateNotificationSmtpInput): Promise<NotificationSmtp> { return this.client.request("POST", "/v1/notification-settings/smtp", { body: input }); }
  async update(id: string, input: CreateNotificationSmtpInput): Promise<NotificationSmtp> { return this.client.request("PATCH", `/v1/notification-settings/smtp/${id}`, { body: input }); }
  async test(id: string, recipient: string): Promise<{ sent: true }> { return this.client.request("POST", `/v1/notification-settings/smtp/${id}/test`, { body: { recipient } }); }
}

export class NotificationEndpointsResource {
  constructor(private readonly client: Client) {}
  async list(): Promise<{ data: NotificationEndpoint[] }> { return this.client.request("GET", "/v1/notification-settings/endpoints"); }
  async create(input: CreateNotificationEndpointInput): Promise<NotificationEndpoint> { return this.client.request("POST", "/v1/notification-settings/endpoints", { body: input }); }
  async update(id: string, input: Partial<CreateNotificationEndpointInput>): Promise<NotificationEndpoint> { return this.client.request("PATCH", `/v1/notification-settings/endpoints/${id}`, { body: input }); }
  async delete(id: string): Promise<{ deleted: true }> { return this.client.request("DELETE", `/v1/notification-settings/endpoints/${id}`); }
}

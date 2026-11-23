import type { Client } from "../client.js";
import type { PaginatedResponse } from "../types.js";

export interface App {
  id: string;
  name: string;
  external_id: string;
  description: string | null;
  owner: string | null;
  category: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  status: "active" | "archived";
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

export interface AppUsageSummary {
  session_count: number;
  agent_count: number;
  environment_count: number;
  last_active_at: string | null;
}

/** An App returned by the catalog list, including its managed-resource summary. */
export interface AppListItem extends App {
  usage: AppUsageSummary;
}

export interface CreateAppInput {
  name: string;
  external_id: string;
  description?: string;
  owner?: string;
  category?: string;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface UpdateAppInput {
  name?: string;
  description?: string | null;
  owner?: string | null;
  category?: string | null;
  tags?: string[];
  metadata?: Record<string, unknown>;
}

export interface AppOverview {
  app: App;
  summary: { session_count: number; last_active_at: string | null };
  agents: string[];
  environments: string[];
  recent_sessions: Array<{
    id: string;
    title: string | null;
    status: string;
    agent_id: string;
    environment_id: string;
    created_at: string;
  }>;
}

export interface UnattributedSession {
  id: string;
  title: string | null;
  status: string;
  agent_id: string;
  environment_id: string;
  created_at: string;
}

export class AppsResource {
  constructor(private readonly client: Client) {}

  async create(input: CreateAppInput): Promise<App> {
    return this.client.request<App>("POST", "/v1/apps", { body: input });
  }

  async list(opts: { include_archived?: boolean } = {}): Promise<PaginatedResponse<AppListItem>> {
    return this.client.request<PaginatedResponse<AppListItem>>("GET", "/v1/apps", { query: opts });
  }

  async get(appId: string): Promise<App> {
    return this.client.request<App>("GET", `/v1/apps/${appId}`);
  }

  async update(appId: string, input: UpdateAppInput): Promise<App> {
    return this.client.request<App>("PATCH", `/v1/apps/${appId}`, { body: input });
  }

  async overview(appId: string): Promise<AppOverview> {
    return this.client.request<AppOverview>("GET", `/v1/apps/${appId}/overview`);
  }

  async unattributedSessions(): Promise<{ data: UnattributedSession[] }> {
    return this.client.request<{ data: UnattributedSession[] }>("GET", "/v1/apps/unattributed/sessions");
  }

  async archive(appId: string): Promise<App> {
    return this.client.request<App>("POST", `/v1/apps/${appId}/archive`);
  }
}

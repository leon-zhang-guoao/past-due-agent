import type { Client } from "../client.js";
import type { EnvironmentSummary, PaginatedResponse } from "../types.js";

export interface CreateEnvironmentInput {
  name: string;
  description?: string;
  config: { type: string; [k: string]: unknown };
}

export interface UpdateEnvironmentInput {
  name?: string;
  description?: string;
  config?: { type: string; [k: string]: unknown };
  metadata?: Record<string, unknown>;
}

export interface ListEnvironmentsOptions {
  limit?: number;
  page?: string;
  cursor?: string;
  status?: "active" | "archived" | "any";
}

export class EnvironmentsResource {
  constructor(private readonly client: Client) {}

  async list(opts: ListEnvironmentsOptions = {}): Promise<PaginatedResponse<EnvironmentSummary>> {
    return this.client.request<PaginatedResponse<EnvironmentSummary>>("GET", "/v1/environments", {
      query: opts as Record<string, string | number | boolean | undefined>,
    });
  }

  async get(environmentId: string): Promise<EnvironmentSummary> {
    return this.client.request<EnvironmentSummary>("GET", `/v1/environments/${environmentId}`);
  }

  async create(input: CreateEnvironmentInput): Promise<EnvironmentSummary> {
    return this.client.request<EnvironmentSummary>("POST", "/v1/environments", { body: input });
  }

  async update(environmentId: string, input: UpdateEnvironmentInput): Promise<EnvironmentSummary> {
    return this.client.request<EnvironmentSummary>("PUT", `/v1/environments/${environmentId}`, { body: input });
  }

  async archive(environmentId: string): Promise<EnvironmentSummary> {
    return this.client.request<EnvironmentSummary>("POST", `/v1/environments/${environmentId}/archive`);
  }

  async delete(environmentId: string): Promise<void> {
    await this.client.request("DELETE", `/v1/environments/${environmentId}`);
  }
}

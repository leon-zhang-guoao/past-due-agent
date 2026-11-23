import type { Client } from "../client.js";
import type { ModelCard } from "../types.js";

export interface ProbeModelCardInput {
  provider: string;
  model: string;
  api_key: string;
  base_url?: string;
  decisions_url?: string | null;
  supports_decisions?: boolean;
  custom_headers?: Record<string, string>;
}
export interface CreateModelCardInput extends ProbeModelCardInput {
  model_id: string;
  is_default?: boolean;
}
export interface UpdateModelCardInput {
  model_id?: string;
  model?: string;
  provider?: string;
  api_key?: string;
  base_url?: string | null;
  decisions_url?: string | null;
  supports_decisions?: boolean;
  custom_headers?: Record<string, string> | null;
  is_default?: boolean;
}
export interface ModelCardProbeResult {
  ok: boolean | null;
  message?: string;
  reason?: "unsupported_provider";
  decisions?: { ok: boolean; message?: string };
  [key: string]: unknown;
}
export type CreatedModelCard = ModelCard & { probe: ModelCardProbeResult };

/** Cross-provider model credentials and routing configuration. */
export class ModelCardsResource {
  constructor(private readonly client: Client) {}

  async probe(input: ProbeModelCardInput): Promise<ModelCardProbeResult> {
    return this.client.request("POST", "/v1/model_cards/probe", { body: input });
  }
  async create(input: CreateModelCardInput): Promise<CreatedModelCard> {
    return this.client.request("POST", "/v1/model_cards", { body: input });
  }
  async list(opts: { limit?: number; offset?: number } = {}): Promise<{ data: ModelCard[]; has_more: boolean }> {
    return this.client.request("GET", "/v1/model_cards", { query: opts });
  }
  async retrieve(id: string): Promise<ModelCard> {
    return this.client.request("GET", `/v1/model_cards/${id}`);
  }
  async update(id: string, input: UpdateModelCardInput): Promise<ModelCard> {
    return this.client.request("POST", `/v1/model_cards/${id}`, { body: input });
  }
  async probeStored(id: string, input: Omit<UpdateModelCardInput, "model_id" | "api_key" | "is_default"> = {}): Promise<ModelCardProbeResult> {
    return this.client.request("POST", `/v1/model_cards/${id}/probe`, { body: input });
  }
  async delete(id: string): Promise<void> {
    await this.client.request("DELETE", `/v1/model_cards/${id}`);
  }
}

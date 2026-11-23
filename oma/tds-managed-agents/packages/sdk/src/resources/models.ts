import type { Client } from "../client.js";

export interface ListProviderModelsInput {
  provider?: "ant" | "oai" | "google";
  /** Caller-supplied provider key, sent to this deployment and the selected provider. */
  api_key: string;
}

export interface ProviderModel { id: string; name: string; }

/** Live provider discovery using an explicit caller-supplied key; no stored secret reads. */
export class ModelsResource {
  constructor(private readonly client: Client) {}

  async list(input: ListProviderModelsInput): Promise<{ data: ProviderModel[] }> {
    return this.client.request("POST", "/v1/models/list", { body: input });
  }
}

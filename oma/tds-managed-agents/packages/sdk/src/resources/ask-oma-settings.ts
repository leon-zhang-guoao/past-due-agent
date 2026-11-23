import type { Client } from "../client.js";

export interface AskOmaSettings {
  environment_id: string | null;
  status: "unconfigured" | "ready" | "unavailable";
  source: "workspace" | "legacy" | null;
  runtime_issue: "requires_external_execution" | "worker_unavailable" | null;
  environments: Array<{ id: string; name: string }>;
  model_card_id: string | null;
  model_card_status: "unconfigured" | "ready" | "unavailable";
  model_cards: Array<{
    id: string;
    model_id: string;
    provider: string;
    supports_decisions: boolean;
    is_default: boolean;
  }>;
}

export interface UpdateAskOmaSettingsInput {
  /** Select a ready isolated Environment, or null to disable Ask OMA. */
  environment_id?: string | null;
  /** Select a Model Card for Ask OMA, or null to use the organization default. */
  model_card_id?: string | null;
}

/** Workspace Ask OMA settings, available to Workspace owners and admins. */
export class AskOmaSettingsResource {
  constructor(private readonly client: Client) {}

  async retrieve(): Promise<AskOmaSettings> {
    return this.client.request("GET", "/v1/oma/workspace/ask-oma");
  }

  async update(input: UpdateAskOmaSettingsInput): Promise<AskOmaSettings> {
    return this.client.request("PUT", "/v1/oma/workspace/ask-oma", { body: input });
  }
}

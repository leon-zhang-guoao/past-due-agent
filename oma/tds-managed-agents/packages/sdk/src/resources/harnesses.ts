import type { Client } from "../client.js";

export type HarnessStatus = "stable" | "beta" | "experimental" | "deprecated";

export type HarnessCapabilityCategory =
  | "loop"
  | "tooling"
  | "memory"
  | "multistep"
  | "delegation"
  | "streaming"
  | "observability";

export type HarnessCapabilitySupport = "full" | "partial" | "planned" | "unsupported";

export type HarnessCapabilitySource = "platform" | "harness" | "hybrid";

export interface HarnessCapability {
  key: string;
  label: string;
  category: HarnessCapabilityCategory;
  support: HarnessCapabilitySupport;
  source: HarnessCapabilitySource;
  description: string;
}

export interface HarnessTool {
  key: string;
  label: string;
  kind: "intrinsic" | "bridge";
  configurable: boolean;
  default_enabled: boolean;
  description: string;
  requires?: string[];
}

export interface HarnessManifest {
  id: string;
  display_name: string;
  provider: string;
  version: string;
  status: HarnessStatus;
  description: string;
  docs_url?: string;
  upstream?: {
    name: string;
    attribution: string;
    url: string;
  };
  capabilities: HarnessCapability[];
  tools?: HarnessTool[];
  compatibility?: {
    agent_versions?: string[];
    requires?: string[];
    conflicts?: string[];
    supported_oma_tools?: string[];
  };
  installed: boolean;
  enabled: boolean;
}

export interface HarnessRegistryResponse {
  data: HarnessManifest[];
}

export class HarnessesResource {
  constructor(private readonly client: Client) {}

  async list(): Promise<HarnessRegistryResponse> {
    return this.client.request("GET", "/v1/harnesses");
  }

  async retrieve(harnessId: string): Promise<HarnessManifest> {
    return this.client.request("GET", `/v1/harnesses/${encodeURIComponent(harnessId)}`);
  }
}

import type { Client } from "../client.js";

export type AnalyticsGroup = "api_key_id" | "account_id" | "workspace_id" | "model" | "app_id";
export interface AnalyticsReportOptions {
  starting_at?: string;
  ending_at?: string;
  bucket_width?: "1m" | "1h" | "1d";
  api_key_ids?: string[];
  account_ids?: string[];
  app_ids?: string[];
  group_by?: AnalyticsGroup[];
}
export interface UsageReportRow {
  [key: string]: unknown;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}
export interface AnalyticsReport<T extends UsageReportRow = UsageReportRow> {
  data: T[];
  data_refreshed_at: string;
  has_more: false;
  next_page: null;
}

export type ResourceUsageWindow = "7d" | "30d" | "90d" | "all";
export interface ResourceUsageRecord {
  id: string;
  name: string;
  count: number;
  measure?: "agent_bindings" | "session_usage_proxy" | "observed_calls";
  sample_size?: number;
}
export interface WorkspaceResourceUsage {
  window: ResourceUsageWindow;
  starting_at: string | null;
  ending_at: string;
  sample_size: number;
  agents: ResourceUsageRecord[];
  skills: ResourceUsageRecord[];
  mcp: ResourceUsageRecord[];
  custom_tools: ResourceUsageRecord[];
  environments: ResourceUsageRecord[];
}
export interface WorkspaceAgentUsage {
  window: "30d";
  starting_at: string;
  ending_at: string;
  sample_size: number;
  agents: Array<{ agent_id: string; session_count: number }>;
}

export interface WorkspaceSessionExample {
  task_type: "Data & reporting" | "Research & writing" | "Engineering & IT" | "Customer & operations" | "General work";
  session_count: number;
  resources: { agent: boolean; skills: number; mcp_servers: number; mcp_calls: number; custom_tools: number; custom_tool_calls: number };
  environment_category: "Cloud environment" | "Self-hosted environment" | "Built-in local environment" | "Other environment" | "Environment not recorded";
  output_type: "Text response observed" | "Structured presentation observed" | "Text and structured presentation observed" | "No output event observed";
  result_signal: "Reached idle" | "Outcome evaluation recorded" | "Reached idle; outcome evaluation recorded" | "No lifecycle signal observed";
  source_session_url?: string;
}
export interface WorkspaceSessionExamples {
  window: ResourceUsageWindow;
  sample_size: number;
  examples: WorkspaceSessionExample[];
}

/** OMA usage and cost reporting, independent of any model provider. */
export class AnalyticsResource {
  constructor(private readonly client: Client) {}

  async usageReport(opts: AnalyticsReportOptions = {}): Promise<AnalyticsReport> {
    return this.client.request("GET", "/v1/oma/analytics/usage_report", { query: encodeReportQuery(opts) });
  }

  async costReport(opts: AnalyticsReportOptions = {}): Promise<AnalyticsReport<UsageReportRow & {
    currency: "USD"; token_cost: number; cost: number; list_cost: number;
  }>> {
    return this.client.request("GET", "/v1/oma/analytics/cost_report", { query: encodeReportQuery(opts) });
  }

  /** Workspace resource adoption summary. Requires an admin or owner principal. */
  async resourceUsage(window: ResourceUsageWindow = "30d"): Promise<{ data: WorkspaceResourceUsage; data_refreshed_at: string }> {
    return this.client.request("GET", "/v1/oma/analytics/resource_usage", { query: { window } });
  }

  /** Return 30-day Session counts for Agents the current Workspace user can use. */
  async agentUsage(): Promise<{ data: WorkspaceAgentUsage; data_refreshed_at: string }> {
    return this.client.request("GET", "/v1/oma/analytics/agent_usage");
  }

  /** Return anonymized usage patterns from Workspace Sessions. Source links are included only when currently authorized. */
  async sessionExamples(window: ResourceUsageWindow = "30d"): Promise<{ data: WorkspaceSessionExamples; data_refreshed_at: string }> {
    return this.client.request("GET", "/v1/oma/analytics/session_examples", { query: { window } });
  }
}

function encodeReportQuery(opts: AnalyticsReportOptions): Record<string, string | undefined> {
  return {
    starting_at: opts.starting_at,
    ending_at: opts.ending_at,
    bucket_width: opts.bucket_width,
    api_key_ids: opts.api_key_ids?.join(","),
    account_ids: opts.account_ids?.join(","),
    app_ids: opts.app_ids?.join(","),
    group_by: opts.group_by?.join(","),
  };
}

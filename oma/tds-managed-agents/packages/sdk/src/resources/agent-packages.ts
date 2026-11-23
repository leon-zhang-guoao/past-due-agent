import type { Client } from "../client.js";
import type { AgentPackageDraft, AgentPackageInput, AgentPackagePublication, PackageValidationResult } from "../package-types.js";

export interface StartPackageTestInput {
  environment_id: string;
  prompt: string;
  agent_key?: string;
}
export type PackageTestResponse = { package_id: string; restricted: true } & (
  | { workflow_run_id: string; session_id?: never }
  | { session_id: string; workflow_run_id?: never }
);

/** Portable drafts and immutable revisions; publication creates formal Agents.
 * Restricted tests are explicit execution requests and may start a Workflow.
 */
export class AgentPackagesResource {
  constructor(private readonly client: Client) {}
  async create(input: AgentPackageInput): Promise<AgentPackageDraft> {
    return this.client.request("POST", "/v1/agent-packages", { body: input });
  }
  async list(): Promise<{ data: AgentPackageDraft[]; has_more: false; next_page: null }> {
    return this.client.request("GET", "/v1/agent-packages");
  }
  async retrieve(id: string): Promise<AgentPackageDraft> {
    return this.client.request("GET", `/v1/agent-packages/${encodeURIComponent(id)}`);
  }
  /** Replace the complete manifest and persist a new immutable revision. */
  async update(id: string, input: AgentPackageInput): Promise<AgentPackageDraft> {
    return this.client.request("PUT", `/v1/agent-packages/${encodeURIComponent(id)}`, { body: input });
  }
  async retrieveRevision(id: string, revision: number): Promise<AgentPackageDraft> {
    return this.client.request("GET", `/v1/agent-packages/${encodeURIComponent(id)}/revisions/${revision}`);
  }
  /** Check manifest structure and target Workspace models, Harnesses, and callable Agent versions on Node. */
  async validate(id: string): Promise<PackageValidationResult> {
    return this.client.request("POST", `/v1/agent-packages/${encodeURIComponent(id)}/validate`, { body: {} });
  }
  /** Publication is idempotent for the current immutable revision. */
  async publish(id: string): Promise<AgentPackagePublication> {
    return this.client.request("POST", `/v1/agent-packages/${encodeURIComponent(id)}/publish`, { body: {} });
  }
  async startTest(id: string, input: StartPackageTestInput, opts: { idempotencyKey?: string } = {}): Promise<PackageTestResponse> {
    return this.client.request("POST", `/v1/agent-packages/${encodeURIComponent(id)}/test-sessions`, {
      body: input,
      headers: opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : undefined,
    });
  }
}

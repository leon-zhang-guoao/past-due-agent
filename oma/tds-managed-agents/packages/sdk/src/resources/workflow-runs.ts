import type { Client } from "../client.js";

export type WorkflowRunStatus = "start_pending" | "running" | "waiting" | "completed" | "failed" | "cancelled";
export interface WorkflowRun { id: string; status: WorkflowRunStatus; [key: string]: unknown; }
export interface CreateWorkflowRunInput {
  application_id?: string;
  workflow_type?: string;
  input: { goal: string; context_refs?: string[]; expected_artifact_paths?: string[] };
}
/** Durable, user-facing workflow lifecycle. Worker projection routes remain internal. */
export class WorkflowRunsResource {
  constructor(private readonly client: Client) {}
  async create(input: CreateWorkflowRunInput, options: { idempotencyKey?: string } = {}): Promise<WorkflowRun> {
    return this.client.request("POST", "/v1/workflow-runs", { body: input, headers: options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : undefined });
  }
  async list(opts: { limit?: number } = {}): Promise<{ data: WorkflowRun[] }> { return this.client.request("GET", "/v1/workflow-runs", { query: opts }); }
  async retrieve(id: string, opts: { refresh?: boolean } = {}): Promise<WorkflowRun> { return this.client.request("GET", `/v1/workflow-runs/${id}`, { query: opts }); }
  async catalog(): Promise<{ data: unknown[] }> { return this.client.request("GET", "/v1/workflow-runs/catalog"); }
  async status(): Promise<{ temporal: unknown }> { return this.client.request("GET", "/v1/workflow-runs/status"); }
  async approve(id: string, input: { decision: "approved" | "rejected"; comment?: string }, options: { idempotencyKey?: string } = {}): Promise<void> { await this.client.request("POST", `/v1/workflow-runs/${id}/signals/approval`, { body: input, headers: options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : undefined }); }
  async cancel(id: string, input: { reason?: string } = {}, options: { idempotencyKey?: string } = {}): Promise<void> { await this.client.request("POST", `/v1/workflow-runs/${id}/cancel`, { body: input, headers: options.idempotencyKey ? { "idempotency-key": options.idempotencyKey } : undefined }); }
  async delete(id: string): Promise<void> { await this.client.request("DELETE", `/v1/workflow-runs/${id}`); }
}

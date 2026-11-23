import type { WorkflowEngine } from "./contracts.js";
import type { WorkflowRunRef, WorkflowRunSnapshot } from "./types.js";

/** Test-only adapter. It proves Control Plane callers do not need Temporal SDK types. */
export class InMemoryWorkflowEngine implements WorkflowEngine {
  private readonly runs = new Map<string, WorkflowRunSnapshot & { idempotency_key: string }>();
  findByIdempotencyKey(tenantId: string, key: string): WorkflowRunSnapshot | undefined {
    return [...this.runs.values()].find((run) => run.tenant_id === tenantId && run.idempotency_key === key);
  }
  async start(input: Parameters<WorkflowEngine["start"]>[0]): Promise<WorkflowRunRef> {
    const existing = this.findByIdempotencyKey(input.tenantId, input.idempotencyKey);
    if (existing) return { workflowRunId: existing.id, status: existing.status === "start_pending" ? "start_pending" : "running" };
    const id = `wr_mem_${this.runs.size + 1}`;
    const now = new Date().toISOString();
    this.runs.set(id, { id, tenant_id: input.tenantId, application_id: input.applicationId ?? null, workflow_type: input.workflowType, temporal_namespace: "in-memory", temporal_workflow_id: `oma/${id}`, temporal_run_id: null, status: "running", current_step: "planner", projection_revision: 1, requested_by_type: input.requestedBy.type, requested_by_id: input.requestedBy.id, input: input.input, result: null, failure_summary: null, created_at: now, updated_at: now, completed_at: null, sessions: [], idempotency_key: input.idempotencyKey });
    return { workflowRunId: id, status: "running" as const };
  }
  async signal(): Promise<void> {}
  async cancel(input: Parameters<WorkflowEngine["cancel"]>[0]): Promise<void> { const run = await this.describe({ tenantId: input.tenantId, workflowRunId: input.workflowRunId }); if (run) { run.status = "cancelled"; run.completed_at = new Date().toISOString(); } }
  async describe(input: Parameters<WorkflowEngine["describe"]>[0]) { const run = this.runs.get(input.workflowRunId); return run?.tenant_id === input.tenantId ? run : null; }
}

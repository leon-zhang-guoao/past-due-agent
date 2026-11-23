import { randomUUID } from "node:crypto";
import { Client } from "@temporalio/client";
import {
  requestFingerprint,
  SqlIdempotencyStore,
  SqlWorkflowRunStore,
  type StartWorkflowInput,
  type WorkflowEngine,
  type WorkflowRunRef,
  type WorkflowRunSnapshot,
  workflowDefinition,
} from "@open-managed-agents/workflow-engine";

export interface TemporalWorkflowEngineOptions {
  client: Client;
  runs: SqlWorkflowRunStore;
  idempotency: SqlIdempotencyStore;
  namespace: string;
  taskQueue: string;
}

/** OMA Control Plane adapter. Workflow definitions intentionally live in the Worker app. */
export class TemporalWorkflowEngine implements WorkflowEngine {
  constructor(private readonly options: TemporalWorkflowEngineOptions) {}

  async start(input: StartWorkflowInput): Promise<WorkflowRunRef> {
    const definition = workflowDefinition(input.workflowType);
    if (!definition) throw new Error(`Unsupported workflow_type: ${input.workflowType}`);
    const fingerprint = requestFingerprint({
      applicationId: input.applicationId ?? null,
      workflowType: input.workflowType,
      requestedBy: input.requestedBy,
      input: input.input,
    });
    const operation = "workflow.start";
    const begun = await this.options.idempotency.begin({ tenantId: input.tenantId, operation, key: input.idempotencyKey, fingerprint });
    if (begun === "exists") {
      const record = await this.options.idempotency.get({ tenantId: input.tenantId, operation, key: input.idempotencyKey });
      if (!record || record.request_fingerprint !== fingerprint) throw new WorkflowIdempotencyConflictError();
      if (record.resource_id) {
        const existing = await this.options.runs.get({ tenantId: input.tenantId, workflowRunId: record.resource_id });
        if (existing) return { workflowRunId: existing.id, status: existing.status === "start_pending" ? "start_pending" : "running" };
      }
      throw new WorkflowStartInProgressError();
    }

    const workflowRunId = `wr_${randomUUID().replaceAll("-", "")}`;
    const workflowId = `oma/${workflowRunId}`;
    await this.options.runs.create({
      id: workflowRunId,
      tenant_id: input.tenantId,
      application_id: input.applicationId ?? null,
      workflow_type: input.workflowType,
      temporal_namespace: this.options.namespace,
      temporal_workflow_id: workflowId,
      temporal_run_id: null,
      status: "start_pending",
      current_step: definition.initialStep,
      projection_revision: 0,
      requested_by_type: input.requestedBy.type,
      requested_by_id: input.requestedBy.id,
      input: input.input,
    });
    try {
      const handle = await this.options.client.workflow.start(definition.temporalWorkflowType, {
        taskQueue: this.options.taskQueue,
        workflowId,
        args: [{ tenantId: input.tenantId, workflowRunId, workflowType: input.workflowType, input: input.input }],
      });
      await this.options.runs.publish({ tenantId: input.tenantId, workflowRunId, revision: 1, status: "running", currentStep: definition.initialStep, temporalRunId: handle.firstExecutionRunId });
      const response: WorkflowRunRef = { workflowRunId, status: "running" };
      await this.options.idempotency.complete({ tenantId: input.tenantId, operation, key: input.idempotencyKey, resourceType: "workflow_run", resourceId: workflowRunId, responseStatus: 201, response });
      return response;
    } catch (error) {
      await this.options.runs.publish({ tenantId: input.tenantId, workflowRunId, revision: 1, status: "failed", currentStep: "start", failureSummary: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  async signal(input: Parameters<WorkflowEngine["signal"]>[0]): Promise<void> {
    const run = await this.options.runs.get({ tenantId: input.tenantId, workflowRunId: input.workflowRunId });
    if (!run) throw new WorkflowRunNotFoundError();
    const operation = `workflow.${input.signal}`;
    const fingerprint = requestFingerprint(input.payload);
    const begun = await this.options.idempotency.begin({ tenantId: input.tenantId, operation, key: input.idempotencyKey, fingerprint });
    if (begun === "exists") {
      const record = await this.options.idempotency.get({ tenantId: input.tenantId, operation, key: input.idempotencyKey });
      if (record?.request_fingerprint !== fingerprint) throw new WorkflowIdempotencyConflictError();
      return;
    }
    await this.options.client.workflow.getHandle(run.temporal_workflow_id).signal(input.signal, input.payload);
    await this.options.idempotency.complete({ tenantId: input.tenantId, operation, key: input.idempotencyKey, resourceType: "workflow_run", resourceId: run.id, responseStatus: 202, response: {} });
  }

  async cancel(input: Parameters<WorkflowEngine["cancel"]>[0]): Promise<void> {
    const run = await this.options.runs.get({ tenantId: input.tenantId, workflowRunId: input.workflowRunId });
    if (!run) throw new WorkflowRunNotFoundError();
    const operation = "workflow.cancel";
    const fingerprint = requestFingerprint({ requestedBy: input.requestedBy, reason: input.reason ?? null });
    const begun = await this.options.idempotency.begin({ tenantId: input.tenantId, operation, key: input.idempotencyKey, fingerprint });
    if (begun === "exists") return;
    await this.options.client.workflow.getHandle(run.temporal_workflow_id).cancel();
    // Temporal accepts cancellation asynchronously. Project the accepted
    // request immediately so the OMA control plane does not leave the Run
    // visibly running when no Worker is available to emit a terminal Activity.
    await this.options.runs.publish({
      tenantId: input.tenantId,
      workflowRunId: run.id,
      revision: run.projection_revision + 1,
      status: "cancelled",
      currentStep: "cancelled",
      result: { cancellation: { requested_by: input.requestedBy, reason: input.reason ?? null } },
    });
    await this.options.idempotency.complete({ tenantId: input.tenantId, operation, key: input.idempotencyKey, resourceType: "workflow_run", resourceId: run.id, responseStatus: 202, response: {} });
  }

  async describe(input: Parameters<WorkflowEngine["describe"]>[0]): Promise<WorkflowRunSnapshot | null> {
    const snapshot = await this.options.runs.snapshot({ tenantId: input.tenantId, workflowRunId: input.workflowRunId });
    if (!snapshot || !input.refresh) return snapshot;
    try {
      const description = await this.options.client.workflow.getHandle(snapshot.temporal_workflow_id).describe();
      if (description.runId && description.runId !== snapshot.temporal_run_id) {
        await this.options.runs.publish({ tenantId: input.tenantId, workflowRunId: snapshot.id, revision: snapshot.projection_revision + 1, status: snapshot.status, currentStep: snapshot.current_step, temporalRunId: description.runId });
      }
    } catch { /* Projection remains useful while Temporal is temporarily unavailable. */ }
    return this.options.runs.snapshot({ tenantId: input.tenantId, workflowRunId: input.workflowRunId });
  }
}

export class WorkflowRunNotFoundError extends Error { constructor() { super("Workflow Run not found"); } }
export class WorkflowIdempotencyConflictError extends Error { constructor() { super("Idempotency-Key was reused with a different request"); } }
export class WorkflowStartInProgressError extends Error { constructor() { super("Workflow start is still in progress; retry with the same Idempotency-Key"); } }

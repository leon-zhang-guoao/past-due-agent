import type {
  ApprovalSignal,
  WorkflowRequestedBy,
  WorkflowRunRef,
  WorkflowRunSnapshot,
  WorkflowInput,
  WorkflowType,
} from "./types.js";

export interface StartWorkflowInput {
  tenantId: string;
  applicationId?: string;
  workflowType: WorkflowType;
  requestedBy: WorkflowRequestedBy;
  input: WorkflowInput;
  idempotencyKey: string;
}

export interface WorkflowEngine {
  start(input: StartWorkflowInput): Promise<WorkflowRunRef>;
  signal(input: {
    tenantId: string;
    workflowRunId: string;
    signal: "approval" | "evaluation_review";
    payload: ApprovalSignal | EvaluationReviewSignal;
    idempotencyKey: string;
  }): Promise<void>;
  cancel(input: {
    tenantId: string;
    workflowRunId: string;
    requestedBy: string;
    reason?: string;
    idempotencyKey: string;
  }): Promise<void>;
  describe(input: {
    tenantId: string;
    workflowRunId: string;
    refresh?: boolean;
  }): Promise<WorkflowRunSnapshot | null>;
}

export interface EvaluationReviewSignal {
  decision: "passed" | "failed" | "inconclusive";
  checklist?: Record<string, boolean>;
  comment?: string;
  reviewedBy: string;
}

export const WORKFLOW_TYPES = [
  "agent-delivery-v1",
  "request-fulfillment-v1",
  "agent-research-brief-v1",
  "agent-research-program-v1",
  "evaluation-plan-v1",
  "ask-oma-read-v1",
  "agent-package-test-v1",
] as const;
export type WorkflowType = (typeof WORKFLOW_TYPES)[number];
/** Immutable per-Run execution request passed from OMA Control Plane to Temporal. */
export interface WorkflowExecutionInput {
  tenantId: string;
  workflowRunId: string;
  workflowType: WorkflowType;
  input: WorkflowInput;
}

/** Fixed POC policy; a production definition will carry its own versioned input schema. */
export const REQUEST_FULFILLMENT_APPROVAL_TIMEOUT_SECONDS = 300;

/**
 * Product-facing catalog of Workflow Definitions deployed in the Temporal
 * worker. This is intentionally code-owned in the POC: it is an allow-list,
 * not a low-code workflow builder or a user-supplied code execution surface.
 */
export interface WorkflowDefinitionCatalogEntry {
  type: WorkflowType;
  temporalWorkflowType: string;
  displayName: string;
  description: string;
  bestFor: string[];
  logicalSteps: Array<{ role: string; description: string }>;
  agentBinding: { description: string };
  requiredEnvironment: { description: string };
  initialStep: string;
  requiresHumanApproval: boolean;
  defaultApprovalTimeoutSeconds?: number;
  /** Generic Workflow Runs accept input.goal. Evaluation Plans have their own launch contract. */
  launchMode?: "generic" | "evaluation_plan";
}

export const WORKFLOW_CATALOG: readonly WorkflowDefinitionCatalogEntry[] = [{
  type: "agent-delivery-v1",
  temporalWorkflowType: "agentDeliveryWorkflowV1",
  displayName: "Agent Delivery",
  description: "Builds a plan, runs parallel research and risk assessment, pauses for human approval, then executes and reviews the approved result.",
  bestFor: [
    "Work that benefits from independent research and risk review before execution",
    "Deliverables that need an explicit human go/no-go decision",
    "Long-running, multi-session agent work that must survive worker restarts",
  ],
  logicalSteps: [
    { role: "planner", description: "Creates the execution plan." },
    { role: "research", description: "Finds facts and constraints in parallel." },
    { role: "risk", description: "Assesses risks and controls in parallel." },
    { role: "executor", description: "Performs the approved plan." },
    { role: "reviewer", description: "Reviews the delivery against the requested goal." },
  ],
  agentBinding: { description: "POC: every logical step uses the Agent bound to this Workflow Definition when the Run starts." },
  requiredEnvironment: { description: "The Environment configured for OMA_WORKFLOW_ENVIRONMENT_ID; it must be ready and have a compatible sandbox worker." },
  initialStep: "planner",
  requiresHumanApproval: true,
  defaultApprovalTimeoutSeconds: 86_400,
}, {
  type: "request-fulfillment-v1",
  temporalWorkflowType: "requestFulfillmentWorkflowV1",
  displayName: "Request Fulfillment",
  description: "Validates a business request, prepares a plan and readiness checks in parallel, waits for human approval or expiry, then fulfills and verifies the result.",
  bestFor: [
    "Governed business, IT, operations, or delivery requests",
    "Work that needs prerequisite checks and an explicit approval deadline",
    "Demonstrating durable approval-or-expiry and cancellation behavior",
  ],
  logicalSteps: [
    { role: "validator", description: "Checks request completeness and acceptance criteria." },
    { role: "planner", description: "Builds the fulfillment plan." },
    { role: "readiness", description: "Checks prerequisites and dependencies." },
    { role: "risk", description: "Assesses controls and rollback considerations." },
    { role: "fulfiller", description: "Performs the approved request." },
    { role: "verifier", description: "Verifies the fulfilled result." },
  ],
  agentBinding: { description: "POC: every logical step uses the Agent bound to this Workflow Definition when the Run starts." },
  requiredEnvironment: { description: "The Environment configured for OMA_WORKFLOW_ENVIRONMENT_ID; it must be ready and have a compatible sandbox worker." },
  initialStep: "validate_request",
  requiresHumanApproval: true,
  defaultApprovalTimeoutSeconds: REQUEST_FULFILLMENT_APPROVAL_TIMEOUT_SECONDS,
}, {
  type: "agent-research-brief-v1",
  temporalWorkflowType: "agentResearchBriefWorkflowV1",
  displayName: "Research Brief",
  description: "Runs independent research, constraint analysis, and risk assessment in parallel, then asks a synthesis agent for one decision-ready brief.",
  bestFor: [
    "Early discovery before committing to an execution plan",
    "Topics that need separate factual, technical, and risk perspectives",
    "Validating parallel Activity fan-out and fan-in with OMA Agent Sessions",
  ],
  logicalSteps: [
    { role: "research", description: "Collects relevant facts and evidence." },
    { role: "constraints", description: "Identifies technical and operational constraints." },
    { role: "risk", description: "Assesses risks, controls, and open questions." },
    { role: "synthesizer", description: "Produces a concise brief from the parallel findings." },
  ],
  agentBinding: { description: "POC: every logical step uses the Agent bound to this Workflow Definition when the Run starts." },
  requiredEnvironment: { description: "The Environment configured for OMA_WORKFLOW_ENVIRONMENT_ID; it must be ready and have a compatible sandbox worker." },
  initialStep: "research",
  requiresHumanApproval: false,
}, {
  type: "agent-research-program-v1",
  temporalWorkflowType: "agentResearchProgramWorkflowV1",
  displayName: "Research Program",
  description: "Uses a parent Workflow to fan out independent research Child Workflows and combines their findings into a final program brief.",
  bestFor: [
    "Validating Child Workflows, parent/child histories, and durable aggregation",
    "Independent workstreams that may evolve into separately owned workflow definitions",
    "Validating isolated child histories, cancellation propagation, and parent aggregation",
  ],
  logicalSteps: [
    { role: "market_research", description: "Runs the external and business research workstream." },
    { role: "technical_research", description: "Runs the technical feasibility workstream." },
    { role: "risk_research", description: "Runs the risk and governance workstream." },
    { role: "program_synthesizer", description: "Combines child workflow results into a final brief." },
  ],
  agentBinding: { description: "POC: every logical step uses the Agent bound to this Workflow Definition when the Run starts." },
  requiredEnvironment: { description: "The Environment configured for OMA_WORKFLOW_ENVIRONMENT_ID; it must be ready and have a compatible sandbox worker." },
  initialStep: "research_program",
  requiresHumanApproval: false,
}, {
  type: "ask-oma-read-v1",
  temporalWorkflowType: "askOmaReadWorkflowV1",
  displayName: "Ask OMA Read",
  description: "Runs a platform-owned, read-only Ask OMA request durably when it needs attachment extraction or extended evidence synthesis.",
  bestFor: ["Attachment-backed Ask OMA requests", "Long-running read-only analysis that must survive worker restarts"],
  logicalSteps: [{ role: "ask_oma", description: "Executes the capability-bounded platform request and records the private Ask OMA session." }],
  agentBinding: { description: "Platform-owned Ask OMA capability; no user Agent binding is permitted or required." },
  requiredEnvironment: { description: "The platform-owned Ask OMA execution profile selects its isolated environment when sandbox extraction is authorized." },
  initialStep: "ask_oma",
  requiresHumanApproval: false,
}, {
  type: "agent-package-test-v1",
  temporalWorkflowType: "agentPackageTestWorkflowV1",
  displayName: "Restricted Agent Package Test",
  description: "Creates one explicitly requested, capability-reduced test Session for a published Agent Package and records it durably.",
  bestFor: ["A user-confirmed smoke test after publishing an Agent Package", "A sandbox-backed test that must be cancellable and retry-safe"],
  logicalSteps: [{ role: "restricted_test", description: "Creates and starts the selected package Agent in a user-selected ready Environment with credentials, MCP, delegation, and external actions disabled." }],
  agentBinding: { description: "Platform-owned package test; the immutable Run input references the Agent published from the reviewed package. No workflow Agent binding is used." },
  requiredEnvironment: { description: "The user selects a ready Environment when explicitly requesting the restricted test Session." },
  initialStep: "restricted_test",
  requiresHumanApproval: false,
}, {
  type: "evaluation-plan-v1",
  temporalWorkflowType: "evaluationPlanWorkflowV1",
  displayName: "Evaluation Plan",
  description: "Executes a published OMA Evaluation Plan against operator-provided Agent and Environment inputs, recording Case evidence and a verdict in the Eval Run.",
  bestFor: [
    "OMA platform conformance for Memory, Files, Skills, MCP, and Sandbox capabilities",
    "Deployment diagnostics against a selected Agent and Environment",
    "Durable multi-Session tests with retries, timeouts, and cleanup",
  ],
  logicalSteps: [
    { role: "preflight", description: "Validates the frozen Plan, Agent, Environment, and resource prerequisites." },
    { role: "case_execution", description: "Runs each Plan Case in one or more isolated OMA Sessions." },
    { role: "verification", description: "Records Case evidence and computes the evaluation verdict." },
    { role: "cleanup", description: "Stops Sessions and cleans up only Run-managed resources." },
  ],
  agentBinding: { description: "Deployment diagnostics freeze the selected Agent ID and version. Platform-conformance Plans use an Eval Runner-owned temporary Agent; the Worker never uses a global Agent binding." },
  requiredEnvironment: { description: "Launch the published Plan from Evaluation Plans. The Eval Run supplies one ready Environment with a compatible runtime binding and sandbox-worker." },
  initialStep: "preflight",
  requiresHumanApproval: false,
  launchMode: "evaluation_plan",
}];

export function workflowDefinition(type: string): WorkflowDefinitionCatalogEntry | undefined {
  return WORKFLOW_CATALOG.find((entry) => entry.type === type);
}

export const WORKFLOW_RUN_STATUSES = [
  "start_pending",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
] as const;
export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

export interface AgentDeliveryInput {
  goal: string;
  context_refs?: string[];
  expected_artifact_paths?: string[];
}

/** Immutable, capability-bounded request for the platform-owned Ask OMA workflow. */
export interface AskOmaReadWorkflowInput {
  goal: string;
  capability: "ask_oma.read";
  intent: "explain" | "diagnose" | "evaluate" | "compare" | "inspect";
  resource_refs: Array<{ type: "agent" | "session" | "eval_run" | "file"; id: string }>;
  /** Immutable selection of the isolated Environment allowed to process files. */
  file_extraction?: { environment_id: string; environment_snapshot: unknown };
  /**
   * Optional Builder-only projection. It is deliberately data, rather than a
   * separate user-configurable Agent binding: the platform-owned workflow
   * extracts approved Files and then asks the internal Builder to draft an
   * editable proposal.
   */
  business_brief?: {
    audience?: string;
    output_format?: string;
    skills?: string[];
    connections?: string[];
    approval_required?: boolean;
  };
}

/** Immutable, user-confirmed request for one reduced-capability package test Session. */
export interface AgentPackageTestWorkflowInput {
  package_id: string;
  agent_id: string;
  agent_key: string;
  environment_id: string;
  prompt: string;
}

export type EvaluationPlanAssertion =
  | { type: "answer_contains"; value: string }
  | { type: "tool_output_contains"; value: string }
  | { type: "sandbox_command"; command: string; expect_contains?: string; expect_exit_code?: number }
  | { type: "tool_used"; name: string }
  | { type: "child_threads_idle"; min_count?: number }
  | { type: "child_threads_parallel"; min_count?: number }
  | { type: "todos_rehydrated"; content: string; status: "pending" | "in_progress" | "completed"; min_snapshots?: number }
  | { type: "tool_result_error"; name: string }
  | { type: "model_request_budget"; max_requests: number }
  | { type: "tool_confirmation"; name: string; result: "allow" | "deny" }
  | { type: "custom_tool_result"; name: string; content?: string }
  | { type: "action_renderer"; name: string; id?: string; version?: string; present?: boolean };

/**
 * Frozen execution payload for an Evaluation Run. The Plan Revision and
 * target/resource snapshots are resolved by Main-node before Workflow start;
 * the Temporal worker never reads a mutable Plan definition.
 */
export interface EvaluationPlanWorkflowInput {
  goal: string;
  eval_run_id: string;
  plan_id: string;
  plan_revision: number;
  plan_digest: string;
  agent_id: string;
  environment_id: string;
  evaluation_review?: {
    mode: "auto" | "human" | "hybrid";
    checklist?: Array<{ id: string; label: string; required?: boolean }>;
  };
  cases: Array<{
    id: string;
    /** Legacy single-turn form retained for in-flight workflow compatibility. */
    prompt?: string;
    /** Ordered user turns. Every message runs in the same isolated Trial Session. */
    messages?: string[];
    /** Canonical OMA decisions applied in order when a turn pauses for approval. */
    confirmations?: Array<{ tool_name: string; result: "allow" | "deny" }>;
    /** Canonical external/custom-tool results supplied after matching pauses. */
    custom_tool_results?: Array<{ tool_name: string; content: string }>;
    tags?: string[];
    trials?: number;
    resources?: Array<{
      type: "memory_store" | "file";
      memory_store_id?: string;
      file_id?: string;
      mount_path?: string;
      access?: "read_write" | "read_only";
      instructions?: string;
    }>;
    setup_files?: Array<{ path: string; content: string }>;
    setup_script?: string;
    pre_agent_assertions?: Array<{
      command: string;
      expect_contains?: string;
      expect_exit_code?: number;
    }>;
    assertions?: EvaluationPlanAssertion[];
  }>;
  managed_memory_store_ids?: string[];
  managed_file_ids?: string[];
}

export type WorkflowInput = AgentDeliveryInput | EvaluationPlanWorkflowInput | AskOmaReadWorkflowInput | AgentPackageTestWorkflowInput;

export function isEvaluationPlanInput(input: WorkflowInput): input is EvaluationPlanWorkflowInput {
  return typeof (input as EvaluationPlanWorkflowInput).eval_run_id === "string";
}

export interface WorkflowRequestedBy {
  type: "account" | "application" | "system";
  id: string;
}

export interface WorkflowRunRecord {
  id: string;
  tenant_id: string;
  application_id: string | null;
  workflow_type: WorkflowType;
  temporal_namespace: string;
  temporal_workflow_id: string;
  temporal_run_id: string | null;
  status: WorkflowRunStatus;
  current_step: string | null;
  projection_revision: number;
  requested_by_type: WorkflowRequestedBy["type"];
  requested_by_id: string;
  input: WorkflowInput;
  result: unknown | null;
  failure_summary: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface WorkflowRunSnapshot extends WorkflowRunRecord {
  sessions: WorkflowRunSessionRecord[];
}

export interface WorkflowRunSessionRecord {
  workflow_run_id: string;
  step_key: string;
  attempt: number;
  session_id: string;
  created_at: string;
  completed_at: string | null;
}

export interface WorkflowRunRef {
  workflowRunId: string;
  status: "start_pending" | "running";
}

export interface ApprovalSignal {
  decision: "approved" | "rejected";
  comment?: string;
  decidedBy: string;
}

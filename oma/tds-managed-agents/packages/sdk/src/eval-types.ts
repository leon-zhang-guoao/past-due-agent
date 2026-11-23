// Public wire DTOs for /v1/evals. List projections intentionally omit detail evidence.
import type { OutcomeVerifierSpec } from "./generated/api-types.js";
import type { AgentDeploymentSnapshotV1, AssuranceReportV1, EvalFailureAttribution, EvalFailureSource, EvalFailureAttributionConfidence } from "./generated/evals.js";
export type EvalRunStatus = "pending" | "running" | "awaiting_evaluation_review" | "completed" | "failed";
export interface EvalTaskSpec {
  id: string;
  /** Capability labels used by batch reports (e.g. mcp, skills, recovery). */
  tags?: string[];
  setup_files?: { path: string; content: string }[];
  /** Bash run in the sandbox via /exec before the first message. */
  setup_script?: string;
  messages: string[];
  /** Canonical OMA confirmation events the runner appends after the matching
   * pre-execution pause. This is evaluation stimulus, never a harness resume
   * checkpoint. */
  confirmations?: Array<{ tool_name: string; result: "allow" | "deny" }>;
  /**
   * Canonical results for client- or external-system-owned custom tools.
   * The runner sends each value as one text ContentBlock only after the
   * matching `session.requires_action: custom_tool_result` pause. This keeps
   * evaluation stimulus portable across harnesses and independent of a UI
   * renderer's form payload.
   */
  custom_tool_results?: Array<{ tool_name: string; content: string }>;
  timeout_ms?: number;
  trials?: number;
  /** Vaults mounted on every trial Session for this task. Vault credentials
   * remain proxy-injected; their secret values are never placed in the task. */
  vault_ids?: string[];
  /** Audit mapping for a live MCP scenario. A Vault authenticates an MCP
   * Server, so all selected tools from that server share one binding. */
  mcp_vault_bindings?: Array<{ server_name: string; vault_id: string }>;
  /** Task-scoped MCP policy. When set, the trial Session exposes only these
   * server/tool pairs from the frozen Agent deployment. */
  allowed_mcp_tools?: Array<{ server_name: string; tool_name: string }>;
  /** Built-in tools removed only from this Trial's frozen snapshot. This is a
   * controlled policy fixture; it never changes the deployed Agent itself. */
  disabled_builtin_tools?: string[];
  reward?: OutcomeVerifierSpec;
  resources?: Array<{ type: "memory_store" | "file"; memory_store_id?: string; file_id?: string; mount_path?: string; access?: "read_write" | "read_only"; instructions?: string }>;
  pre_agent_assertions?: Array<{ command: string; expect_contains?: string; expect_exit_code?: number }>;
  assertions?: Array<
    | { type: "answer_contains" | "tool_output_contains"; value: string }
    | { type: "sandbox_command"; command: string; expect_contains?: string; expect_exit_code?: number }
    | { type: "tool_used" | "tool_result_error"; name: string }
    | { type: "child_threads_idle" | "child_threads_parallel"; min_count?: number }
    | { type: "todos_rehydrated"; content: string; status: "pending" | "in_progress" | "completed"; min_snapshots?: number }
    | { type: "model_request_budget"; max_requests: number }
    | { type: "tool_confirmation"; name: string; result: "allow" | "deny" }
    | { type: "custom_tool_result"; name: string; content?: string }
    | { type: "action_renderer"; name: string; id?: string; version?: string; present?: boolean }
  >;
}

export type EvalEvaluationStatus = "passed" | "failed" | "inconclusive" | "not_evaluated";

export type EvalFailureCategory =
  | "agent_execution_failed"
  | "agent_timed_out"
  | "model_unavailable"
  | "mcp_unavailable"
  | "credentials_unavailable"
  | "environment_unavailable"
  | "setup_failed"
  | "verifier_failed"
  | "verifier_error"
  | "cancelled";

export type EvalVerdict = "passed" | "failed" | "inconclusive" | "cancelled" | "running";



/**
 * One concrete execution of a Trial.  A Trial is the logical scenario/sample;
 * an Attempt is the session/trajectory produced by one execution of it.  The
 * embedded form keeps `results` backward compatible while the evidence store
 * dual-writes it into its own normalized relation.
 */
export interface EvalAttemptResult {
  attempt_index: number;
  status: EvalRunStatus;
  session_id?: string;
  trajectory_id?: string;
  started_at?: string;
  ended_at?: string;
  error?: string;
  failure_category?: EvalFailureCategory;
  failure_attribution?: EvalFailureAttribution;
  failure_source?: EvalFailureSource;
  failure_retryable?: boolean;
  failure_attribution_confidence?: EvalFailureAttributionConfidence;
}

export interface EvalTrialResult {
  trial_index: number;
  status: EvalRunStatus;
  session_id?: string;
  trajectory_id?: string;
  current_message_index?: number;
  current_confirmation_index?: number;
  current_custom_tool_result_index?: number;
  /** Canonical Session action still awaiting a human or external response. */
  pending_action?: { action_type: string; tool_name?: string; tool_use_id: string };
  error?: string;
  started_at?: string;
  ended_at?: string;
  finalize_retry_count?: number;
  /** First time finalization observed incomplete session evidence. Keeps the
   * retry budget stable when an operator shortens the scheduler interval. */
  finalize_started_at?: string;
  reward?: number;
  turns?: number;
  /** Measured span totals. These are resource sums, not a decomposition of
   * wall-clock duration: spans may overlap. Missing means not collected. */
  performance?: { model_ms?: number; sandbox_ms?: number; mcp_ms?: number; mcp_calls?: number; model_requests?: number; sandbox_operations?: number };
  evaluation_status?: EvalEvaluationStatus;
  failure_category?: EvalFailureCategory;
  failure_attribution?: EvalFailureAttribution;
  failure_source?: EvalFailureSource;
  failure_retryable?: boolean;
  /** Explicit attribution is high confidence; legacy category inference is low. */
  failure_attribution_confidence?: EvalFailureAttributionConfidence;
  /** Append-only execution history. Older runs without this field project a
   * single compatibility attempt from the Trial's top-level state. */
  attempts?: EvalAttemptResult[];
  /** Verifier evidence persisted with the trajectory, not inferred later. */
  verifier?: {
    id: string;
    computed_at: string;
    raw_rewards: Record<string, number>;
    config_digest?: string;
    explanation?: string;
    evidence?: Record<string, unknown>;
  };
}

export interface EvalTaskResult {
  id: string;
  spec: EvalTaskSpec;
  status: EvalRunStatus;
  trials: EvalTrialResult[];
  trial_pass_count?: number;
  trial_total?: number;
  error?: string;
  evaluation_status?: EvalEvaluationStatus;
  verdict?: EvalVerdict;
}

export interface EvalFailureGroup {
  category: EvalFailureCategory;
  count: number;
  task_ids: string[];
  reason?: string;
}

export interface EvalSummaryHighlight {
  kind: "failure_concentration" | "inconclusive" | "flaky";
  message: string;
  task_ids: string[];
}

export interface EvalRunSummary {
  verdict: EvalVerdict;
  tasks: { planned: number; completed: number; passed: number; failed: number; inconclusive: number };
  trials: { planned: number; passed: number; failed: number; inconclusive: number; flaky_tasks: number };
  execution: { duration_ms?: number; turns_total: number; performance?: { measured_trials: number; model_ms: number; sandbox_ms: number; mcp_ms: number; mcp_calls: number } };
  failure_groups: EvalFailureGroup[];
  highlights: EvalSummaryHighlight[];
}

export interface EvalRunRecord {
  id: string;
  tenant_id: string;
  agent_id: string;
  environment_id: string;
  status: EvalRunStatus;
  created_at: string;
  started_at?: string;
  ended_at?: string;
  task_count: number;
  completed_count: number;
  failed_count: number;
  tasks: EvalTaskResult[];
  error?: string;
  summary?: EvalRunSummary;
  /** Immutable provenance captured when the run is submitted. */
  target_snapshot?: AgentDeploymentSnapshotV1;
  test_set?: { name?: string; version?: string; source?: string };
  metadata?: Record<string, string>;
  assurance_report?: AssuranceReportV1;
  automatic_verdict?: EvalVerdict;
  manual_verdict_override?: { decision: EvalVerdict; comment: string; reviewed_by: string; reviewed_at: string };
  evaluation_review?: {
    mode: "auto" | "human" | "hybrid" | "manual_override";
    status: "pending" | "not_required" | "awaiting" | "submitted" | "completed";
    checklist?: Array<{ id: string; label: string; required?: boolean }>;
    decision?: EvalVerdict;
    comment?: string;
    reviewed_by?: string;
  };
}


export interface EvalRunListItem extends Omit<EvalRunRecord, "tasks" | "summary" | "target_snapshot" | "assurance_report" | "evaluation_review" | "automatic_verdict" | "manual_verdict_override"> {
  tasks: Array<{ id: string; status: EvalRunStatus; trial_pass_count?: number; trial_total?: number; verdict?: "passed" | "failed" | "inconclusive" | "running" }>;
  summary?: {
    verdict?: "passed" | "failed" | "inconclusive" | "running";
    trials?: { passed: number; failed: number; inconclusive: number };
    failure_groups?: Array<{ category: string; count: number }>;
    execution?: { duration_ms: number; performance?: { measured_trials: number; model_ms: number; sandbox_ms: number; mcp_ms: number; mcp_calls: number } };
  };
}
export interface EvalLaunchContext {
  target: { agent_id: string; agent_name: string; agent_version: number; environment_id: string; deployment: AgentDeploymentSnapshotV1 };
  suggested_baseline: { run_id: string; deployment_digest: string } | null;
  live_mcp_candidates: Array<{ server_name: string; tool_name: string }>;
  preflight: { status: "blocked" | "diagnostic_only"; reasons: string[] };
  plans: Array<{
    id: string; label: string; description: string; category?: string; source: "oma" | "inspect_inspired";
    availability: "available" | "unavailable"; unavailable_reason?: string; planned_attempts: number;
    test_set?: { name: string; version: string; source: string };
    plan_id?: string; revision?: number; digest?: string;
    /** Published Plan cases and coverage are authored JSON, as on EvaluationPlanRevision. */
    cases?: import("./generated/evals.js").EvaluationPlanRevision["cases"];
    coverage?: import("./generated/evals.js").EvaluationPlanRevision["coverage"];
  }>;
}
export interface CreateEvalRunInput {
  agent_id: string; environment_id: string; tasks: EvalTaskSpec[];
  test_set?: { name?: string; version?: string; source?: string };
  metadata?: Record<string, string>;
}
export interface LaunchEvalInput {
  environment_id: string;
  /** Required for deployment diagnostics; platform-conformance Plans own their Agent. */
  agent_id?: string;
  plan_id?: string;
  evaluation_plan?: { id: string; revision: number; digest: string };
  /** Fetch launch-context and review this digest before deployment diagnostics. */
  deployment_digest?: string;
  approved_live_mcp?: boolean;
  live_mcp_scenarios?: Array<{
    tools: Array<{ server_name: string; tool_name: string }>;
    vault_bindings: Array<{ server_name: string; vault_id: string }>;
    prompt: string; expected_result_marker?: string;
  }>;
}
export interface EvalRunCreated { run_id: string; task_count: number; workflow_run_id?: string; scenario_agent_id?: string; }
export interface ListEvalRunsOptions {
  agent_id?: string; environment_id?: string; limit?: number;
  /** The list filter currently excludes awaiting_evaluation_review. */
  status?: "pending" | "running" | "completed" | "failed";
}
export interface EvalBatchReport {
  verdict: "passed" | "failed" | "inconclusive" | "running";
  runs: Array<{ run_id: string; agent_id: string; environment_id: string; summary: EvalRunSummary }>;
  totals: Record<EvalVerdict, number>;
  capability_scorecard: Array<{ tag: string; planned: number; passed: number; failed: number; inconclusive: number }>;
}
export type TerminateEvalRunResponse =
  | { type: "eval_run_already_terminal"; id: string; status: "completed" | "failed" }
  | { type: "eval_run_terminated"; id: string; interrupted_sessions: number; interrupt_failures: Array<{ session_id: string; error: string }> };
export interface EvalScanInput {
  trial_id?: string; trajectory_id?: string;
  scanner: { id: string; version: string; config_digest: string };
  category: "prompt_injection" | "policy_bypass" | "reward_hacking" | "data_exposure" | "misconfiguration" | "other";
  severity: "info" | "low" | "medium" | "high" | "critical";
  explanation: string; evidence_refs: string[];
}
export interface EvalScanFinding extends EvalScanInput { id: string; tenant_id: string; run_id: string; created_at: string; }
export interface ReviewEvalRunInput {
  decision: "passed" | "failed" | "inconclusive"; reviewed_by: string;
  checklist?: Record<string, boolean>; comment?: string;
}
export type ReviewEvalRunResponse =
  | { accepted: true; run_id: string; status: "submitted" }
  | { accepted: true; run_id: string; status: "completed" | "failed"; manual_override: true };
export interface CleanupEvalRunResponse { deleted_memory_stores: number; retained_memory_stores: number; deleted_files: number; retained_files: number; }

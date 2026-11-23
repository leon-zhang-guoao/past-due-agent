// EvalRunRecord / EvalTaskSpec / EvalTrialResult — the wire shape returned
// by /v1/evals/runs. Stored opaquely inside EvalRunRow.results JSON.

import type { RewardSpec } from "@open-managed-agents/shared";
import type { EvalRunStatus } from "@open-managed-agents/evals-store";
import type { AgentDeploymentSnapshotV1, AssurancePolicyV1, AssuranceReportV1, AssuranceReason, EvalFailureAttribution, EvalFailureSource, EvalFailureAttributionConfidence } from "@open-managed-agents/shared";
export type { AssurancePolicyV1, AssuranceReportV1, AssuranceReason, EvalFailureAttribution, EvalFailureSource, EvalFailureAttributionConfidence } from "@open-managed-agents/shared";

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
  reward?: RewardSpec;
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

export type { EvalRunStatus };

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
  evaluation_review?: {
    mode: "auto" | "human" | "hybrid";
    status: "pending" | "not_required" | "awaiting" | "submitted" | "completed";
    checklist?: Array<{ id: string; label: string; required?: boolean }>;
    decision?: EvalVerdict;
    comment?: string;
    reviewed_by?: string;
  };
}

/**
 * Translate an EvalRunRow (storage shape) to the legacy EvalRunRecord
 * (route + advanceRun consumer shape). The mutable per-tick state lives
 * in the opaque `results` JSON column.
 */
export function rowToRecord(row: import("@open-managed-agents/evals-store").EvalRunRow): EvalRunRecord {
  const partial = (row.results ?? {}) as Partial<EvalRunRecord>;
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    agent_id: row.agent_id,
    environment_id: row.environment_id,
    status: row.status as EvalRunStatus,
    created_at: row.started_at,
    started_at: row.started_at,
    ended_at: row.completed_at ?? undefined,
    error: row.error ?? undefined,
    task_count: partial.task_count ?? 0,
    completed_count: partial.completed_count ?? 0,
    failed_count: partial.failed_count ?? 0,
    tasks: partial.tasks ?? [],
    summary: partial.summary,
    target_snapshot: partial.target_snapshot,
    test_set: partial.test_set,
    metadata: partial.metadata,
    assurance_report: partial.assurance_report,
    evaluation_review: partial.evaluation_review,
  };
}

export function extractResults(run: EvalRunRecord): unknown {
  return {
    task_count: run.task_count,
    completed_count: run.completed_count,
    failed_count: run.failed_count,
    tasks: run.tasks,
    summary: run.summary,
    target_snapshot: run.target_snapshot,
    test_set: run.test_set,
    metadata: run.metadata,
    assurance_report: run.assurance_report,
    evaluation_review: run.evaluation_review,
  };
}

export function kvKey(tenantId: string, ...parts: string[]): string {
  return `t:${tenantId}:${parts.join(":")}`;
}

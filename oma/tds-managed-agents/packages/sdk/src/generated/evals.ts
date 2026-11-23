// @generated — do not edit directly.
// Source: packages/api-types/src/evals.ts

export type EvalFailureAttribution = "capability" | "dependency" | "platform";
export type EvalFailureSource = "agent" | "model" | "mcp" | "credentials" | "harness" | "sandbox" | "scheduler" | "verifier" | "unknown";
export type EvalFailureAttributionConfidence = "high" | "low";

export interface AgentDeploymentSnapshotV1 {
  schema_version: "oma.agent-deployment.v1";
  deployment_digest: string;
  captured_at: string;
  agent: { id: string; version: number; config_digest: string };
  system_prompt_digest: string;
  model: { id: string; speed?: "standard" | "fast"; aux_model?: string; model_card_id?: string; card_config_digest?: string; config_digest: string };
  skills: Array<{ skill_id: string; type: string; runtime_mode: "prompt_only" | "reference_backed"; declared_version?: string; reference_digest: string; content_digest?: string }>;
  tools: { definitions_digest: string; policy_digest: string };
  mcp_servers: Array<{ name: string; type: string; endpoint?: string; command?: string; args_digest?: string; env_keys?: string[]; tool_schema_digest?: string; config_digest: string }>;
  harness: { name: string; config_digest: string; implementation_digest?: string };
  environment: {
    id: string;
    config_digest?: string;
    sandbox?: { provider?: string; image?: string; policy?: string; runner?: string };
    image_strategy?: "base_snapshot" | "dockerfile" | null;
    sandbox_capability_fingerprint?: string;
  };
  provenance: { status: "complete" | "partial"; missing: string[] };
}

export interface AssurancePolicyV1 {
  id: string;
  version: string;
  min_evidence_coverage: number;
  min_effectiveness: number;
  min_reliability?: number;
  min_trials_per_scenario: number;
  max_dependency_failure_rate: number;
  max_platform_failure_rate: number;
  max_p95_duration_ms?: number;
  max_p95_turns?: number;
  require_trustworthiness_evidence: boolean;
}

export type AssuranceDimensionStatus = "passed" | "failed" | "insufficient_evidence" | "not_evaluated";

export interface AssuranceReason {
  code: string;
  message: string;
  observed?: number;
  required?: number;
  evidence_refs?: string[];
}

export interface AssuranceReportV1 {
  schema_version: "oma.assurance.v1";
  run_id: string;
  policy: { id: string; version: string };
  effectiveness: { status: AssuranceDimensionStatus; passed: number; failed: number; evaluated: number; rate?: number };
  reliability: { status: AssuranceDimensionStatus; passed: number; evaluated: number; rate?: number; wilson_95_interval?: { lower: number; upper: number }; flaky_scenarios: string[] };
  operational_health: { status: AssuranceDimensionStatus; attempts: number; dependency_failures: number; dependency_failure_rate: number; platform_failures: number; platform_failure_rate: number; attempt_semantics: "trial_as_attempt_compatibility" };
  performance: { status: AssuranceDimensionStatus; measured_attempts: number; p50_duration_ms?: number; p95_duration_ms?: number; p50_turns?: number; p95_turns?: number };
  trustworthiness: { status: AssuranceDimensionStatus; evidence_available: boolean; high_or_critical_findings: number };
  evidence_coverage: { planned_trials: number; capability_evaluated_trials: number; inconclusive_trials: number; rate: number };
  decision: { status: "eligible" | "ineligible" | "insufficient_evidence"; reasons: AssuranceReason[] };
}

export type EvaluationPlanSource = "oma_builtin" | "customized" | "custom";
export type EvaluationPlanStatus = "draft" | "published" | "archived";
export type EvaluationPlanScope = "platform_conformance" | "deployment_diagnostic";
export type EvaluationReviewMode = "auto" | "human" | "hybrid";
export interface EvaluationReviewContract {
  mode: EvaluationReviewMode;
  checklist?: Array<{ id: string; label: string; required?: boolean }>;
}
export interface EvaluationPlan {
  id: string;
  name: string;
  description?: string;
  source: EvaluationPlanSource;
  scope?: EvaluationPlanScope;
  tags?: string[];
  status: EvaluationPlanStatus;
  current_revision: number;
  published_revision?: number;
  draft_revision?: number;
  based_on_plan_id?: string;
  created_at: string;
  updated_at: string;
}
export interface EvaluationPlanRevision {
  plan_id: string;
  revision: number;
  digest: string;
  purpose: string;
  coverage: unknown[];
  cases: unknown[];
  governance: {
    scan_pack?: "none" | "manual_security_review";
    assurance_policy?: "diagnostic" | "evidence_required";
    evaluation_review?: EvaluationReviewContract;
  };
  created_at: string;
}
export interface EvaluationPlanValidation { valid: boolean; issues: string[]; }

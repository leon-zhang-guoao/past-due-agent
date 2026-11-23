// Public surface — runtime-agnostic eval runner.
//
//   - `tickEvalRuns(ctx)` is the entry point both runtimes call once per
//     cron tick. CF + Node both build their EvalRunnerContext from their
//     services bundle and a sandbox-binding resolver.
//
//   - Wire types (EvalRunRecord, EvalTaskSpec, …) re-exported here so
//     tests + admin tooling can deserialize the opaque results JSON
//     without re-importing from the route file.

export {
  tickEvalRuns,
  loadRun,
  latestUserTurnCompleted,
  pendingToolConfirmation,
  pendingCustomToolResult,
  pendingSessionAction,
  scopeAgentSnapshotForTask,
  type EvalRunnerContext,
  type EvalRunnerServices,
  type SandboxFetcher,
} from "./tick";
export type {
  EvalRunRecord,
  EvalTaskSpec,
  EvalTaskResult,
  EvalTrialResult,
  EvalAttemptResult,
  EvalRunStatus,
  EvalEvaluationStatus,
  EvalFailureCategory,
  EvalFailureAttribution,
  EvalFailureSource,
  EvalVerdict,
  EvalRunSummary,
  AssurancePolicyV1,
  AssuranceReportV1,
  AssuranceReason,
} from "./types";
export { rowToRecord, extractResults, kvKey } from "./types";
export { summarizeEvalRun } from "./summary";
export { buildAssuranceReport, LEGACY_ASSURANCE_POLICY_V1 } from "./assurance";
export { projectTrialPerformance, type TimedSessionEvent, type TrialPerformance } from "./performance";
export { composeEvaluationPlan, CAPABILITY_CASE_CATALOG, SECURITY_EVALUATION_SUITES, type CapabilityCase, type ResolvedCase, type ResolvedEvaluationPlan, type PlanCoverage, type EvaluationIntent, type SecurityEvaluationSuite, type SecurityEvaluationCategory } from "./plan-composer";
export { REFERENCE_SCENARIO_CATALOG, referenceScenarioForCase, type ReferenceScenarioBlueprint } from "./reference-scenarios";
export { CMA_REFERENCE_CATALOG, cmaReferenceById, type CmaReferenceCatalogEntry, type CmaAssetStatus } from "./cma-reference-catalog";
export { BUILTIN_SCENARIO_TEMPLATES, builtinScenarioTemplateForCases, type BuiltinScenarioTemplate } from "./builtin-scenario-templates";
export { buildAgentDeploymentSnapshot, type AgentDeploymentSnapshotV1 } from "./deployment-snapshot";
export {
  normalizeEvidence,
  type EvalEvidenceSink,
  type EvalScanFinding,
  type EvalScanFindingInput,
  type NormalizedEvalEvidence,
} from "./evidence";

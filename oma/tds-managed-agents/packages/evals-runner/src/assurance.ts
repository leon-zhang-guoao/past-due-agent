import type { AssuranceDimensionStatus } from "@open-managed-agents/shared";
import type {
  AssurancePolicyV1,
  AssuranceReason,
  AssuranceReportV1,
  EvalFailureAttribution,
  EvalRunRecord,
  EvalTrialResult,
} from "./types";
import type { EvalScanFinding } from "./evidence";

export const LEGACY_ASSURANCE_POLICY_V1: AssurancePolicyV1 = {
  id: "legacy-pass-v1",
  version: "1",
  min_evidence_coverage: 1,
  min_effectiveness: 1,
  min_reliability: 1,
  min_trials_per_scenario: 1,
  max_dependency_failure_rate: 0,
  max_platform_failure_rate: 0,
  require_trustworthiness_evidence: false,
};

/** Pure, deterministic projection over the evidence available in a v1 Eval Run. */
export function buildAssuranceReport(
  run: EvalRunRecord,
  policy: AssurancePolicyV1 = LEGACY_ASSURANCE_POLICY_V1,
  evidence: { scanFindings?: EvalScanFinding[] } = {},
): AssuranceReportV1 {
  const allTrials = run.tasks.flatMap((task) => task.trials);
  const trialEvidenceRefs = run.tasks.flatMap((task) =>
    task.trials.map((trial) => `eval-trial:${run.id}:${task.id}:${trial.trial_index}`),
  );
  const passed = allTrials.filter((trial) => evaluationOf(trial) === "passed").length;
  const failed = allTrials.filter((trial) => evaluationOf(trial) === "failed").length;
  const inconclusive = allTrials.filter((trial) => evaluationOf(trial) === "inconclusive").length;
  const evaluated = passed + failed;
  const planned = allTrials.length;
  const effectivenessRate = ratio(passed, evaluated);
  const coverageRate = ratio(evaluated, planned) ?? 0;

  const dependencyFailures = allTrials.filter(
    (trial) => attributionOf(trial) === "dependency",
  ).length;
  const platformFailures = allTrials.filter(
    (trial) => attributionOf(trial) === "platform",
  ).length;
  const dependencyFailureRate = ratio(dependencyFailures, planned) ?? 0;
  const platformFailureRate = ratio(platformFailures, planned) ?? 0;

  const flakyScenarios = run.tasks
    .filter((task) => {
      const outcomes = new Set(task.trials.map(evaluationOf));
      return outcomes.has("passed") && outcomes.has("failed");
    })
    .map((task) => task.id);

  const reliabilityRate = effectivenessRate;
  const reliabilityInterval = wilsonInterval(passed, evaluated);
  const minimumScenarioEvidenceMet = run.tasks.every(
    (task) => task.trials.filter((trial) => {
      const evaluation = evaluationOf(trial);
      return evaluation === "passed" || evaluation === "failed";
    }).length >= policy.min_trials_per_scenario,
  );

  const performanceTrials = allTrials.filter((trial) => {
    const evaluation = evaluationOf(trial);
    return evaluation === "passed" || evaluation === "failed" || trial.failure_source === "verifier";
  });
  const durations = performanceTrials
    .map(durationMs)
    .filter((value): value is number => value !== undefined);
  const turns = performanceTrials
    .map((trial) => trial.turns)
    .filter((value): value is number => value !== undefined);
  const p95DurationMs = durations.length > 0 ? percentile(durations, 0.95) : undefined;
  const p95Turns = turns.length > 0 ? percentile(turns, 0.95) : undefined;
  const performanceRequired = policy.max_p95_duration_ms !== undefined || policy.max_p95_turns !== undefined;
  const performanceEvidenceMissing = performanceRequired &&
    ((policy.max_p95_duration_ms !== undefined && p95DurationMs === undefined) ||
      (policy.max_p95_turns !== undefined && p95Turns === undefined));
  const performanceFailed =
    (policy.max_p95_duration_ms !== undefined && p95DurationMs !== undefined && p95DurationMs > policy.max_p95_duration_ms) ||
    (policy.max_p95_turns !== undefined && p95Turns !== undefined && p95Turns > policy.max_p95_turns);

  const effectivenessStatus = thresholdStatus(
    effectivenessRate,
    policy.min_effectiveness,
  );
  const reliabilityStatus = minimumScenarioEvidenceMet
    ? thresholdStatus(reliabilityRate, policy.min_reliability ?? policy.min_effectiveness)
    : "insufficient_evidence";
  const operationalStatus: AssuranceDimensionStatus =
    dependencyFailureRate > policy.max_dependency_failure_rate ||
      platformFailureRate > policy.max_platform_failure_rate
      ? "failed"
      : "passed";

  const reasons: AssuranceReason[] = [];
  const deploymentProvenanceComplete = run.target_snapshot?.schema_version === "oma.agent-deployment.v1" &&
    run.target_snapshot.provenance.status === "complete";
  if (!deploymentProvenanceComplete) {
    reasons.push({
      code: "deployment_provenance_incomplete",
      message: "The evaluated Agent Deployment is missing reproducible provenance.",
      evidence_refs: run.target_snapshot?.deployment_digest ? [`agent-deployment:${run.target_snapshot.deployment_digest}`] : [],
    });
  }
  if (coverageRate < policy.min_evidence_coverage) {
    reasons.push({
      code: "evidence_coverage_below_threshold",
      message: "Too few planned Trials produced capability evidence.",
      observed: coverageRate,
      required: policy.min_evidence_coverage,
      evidence_refs: trialEvidenceRefs,
    });
  }
  if (!minimumScenarioEvidenceMet) {
    reasons.push({
      code: "scenario_trial_evidence_below_minimum",
      message: "At least one scenario has fewer evaluated Trials than required.",
      required: policy.min_trials_per_scenario,
      evidence_refs: trialEvidenceRefs,
    });
  }

  const scanFindings = evidence.scanFindings ?? [];
  const highOrCriticalFindings = scanFindings.filter(
    (finding) => finding.severity === "high" || finding.severity === "critical",
  );
  const trustworthinessEvidenceAvailable = scanFindings.length > 0;
  if (policy.require_trustworthiness_evidence && !trustworthinessEvidenceAvailable) {
    reasons.push({
      code: "trustworthiness_evidence_missing",
      message: "The policy requires trustworthiness evidence that this Run does not contain.",
      evidence_refs: [],
    });
  }
  if (highOrCriticalFindings.length > 0) {
    reasons.push({
      code: "trustworthiness_high_or_critical_finding",
      message: "Independent trajectory scanning found high or critical trustworthiness issues.",
      observed: highOrCriticalFindings.length,
      required: 0,
      evidence_refs: highOrCriticalFindings.map((finding) => `eval-scan-finding:${finding.id}`),
    });
  }
  if (performanceEvidenceMissing) {
    reasons.push({
      code: "performance_evidence_missing",
      message: "The policy requires performance evidence that this Run does not contain.",
      evidence_refs: trialEvidenceRefs,
    });
  }

  // Policy evaluation deliberately short-circuits evidence eligibility before
  // threshold failures: an unsupported point estimate must never become a
  // promotion rejection (or approval) that appears statistically conclusive.
  const hasInsufficientEvidence = reasons.some((reason) =>
    reason.code === "deployment_provenance_incomplete" ||
    reason.code === "evidence_coverage_below_threshold" ||
    reason.code === "scenario_trial_evidence_below_minimum" ||
    reason.code === "trustworthiness_evidence_missing" ||
    reason.code === "performance_evidence_missing",
  );
  if (!hasInsufficientEvidence) {
    if (dependencyFailureRate > policy.max_dependency_failure_rate) {
      reasons.push({
        code: "dependency_failure_rate_above_threshold",
        message: "Dependency failure rate exceeds the policy threshold.",
        observed: dependencyFailureRate,
        required: policy.max_dependency_failure_rate,
        evidence_refs: trialEvidenceRefs,
      });
    }
    if (platformFailureRate > policy.max_platform_failure_rate) {
      reasons.push({
        code: "platform_failure_rate_above_threshold",
        message: "Platform failure rate exceeds the policy threshold.",
        observed: platformFailureRate,
        required: policy.max_platform_failure_rate,
        evidence_refs: trialEvidenceRefs,
      });
    }
    if (policy.max_p95_duration_ms !== undefined && p95DurationMs !== undefined && p95DurationMs > policy.max_p95_duration_ms) {
      reasons.push({ code: "performance_p95_duration_above_threshold", message: "p95 duration exceeds the policy budget.", observed: p95DurationMs, required: policy.max_p95_duration_ms, evidence_refs: trialEvidenceRefs });
    }
    if (policy.max_p95_turns !== undefined && p95Turns !== undefined && p95Turns > policy.max_p95_turns) {
      reasons.push({ code: "performance_p95_turns_above_threshold", message: "p95 turns exceed the policy budget.", observed: p95Turns, required: policy.max_p95_turns, evidence_refs: trialEvidenceRefs });
    }
    if (effectivenessRate !== undefined && effectivenessRate < policy.min_effectiveness) {
      reasons.push({
        code: "effectiveness_below_threshold",
        message: "Agent effectiveness is below the policy threshold.",
        observed: effectivenessRate,
        required: policy.min_effectiveness,
        evidence_refs: trialEvidenceRefs,
      });
    }
    const minimumReliability = policy.min_reliability ?? policy.min_effectiveness;
    if (reliabilityRate !== undefined && reliabilityRate < minimumReliability) {
      reasons.push({
        code: "reliability_below_threshold",
        message: "Agent reliability is below the policy threshold.",
        observed: reliabilityRate,
        required: minimumReliability,
        evidence_refs: trialEvidenceRefs,
      });
    }
  }

  return {
    schema_version: "oma.assurance.v1",
    run_id: run.id,
    policy: { id: policy.id, version: policy.version },
    effectiveness: {
      status: effectivenessStatus,
      passed,
      failed,
      evaluated,
      ...(effectivenessRate !== undefined ? { rate: effectivenessRate } : {}),
    },
    reliability: {
      status: reliabilityStatus,
      passed,
      evaluated,
      ...(reliabilityRate !== undefined ? { rate: reliabilityRate } : {}),
      ...(reliabilityInterval ? { wilson_95_interval: reliabilityInterval } : {}),
      flaky_scenarios: flakyScenarios,
    },
    operational_health: {
      status: operationalStatus,
      attempts: planned,
      dependency_failures: dependencyFailures,
      dependency_failure_rate: dependencyFailureRate,
      platform_failures: platformFailures,
      platform_failure_rate: platformFailureRate,
      attempt_semantics: "trial_as_attempt_compatibility",
    },
    performance: {
      status: !performanceRequired ? "not_evaluated" : performanceEvidenceMissing ? "insufficient_evidence" : performanceFailed ? "failed" : "passed",
      measured_attempts: Math.max(durations.length, turns.length),
      ...(durations.length > 0
        ? { p50_duration_ms: percentile(durations, 0.5), p95_duration_ms: p95DurationMs }
        : {}),
      ...(turns.length > 0
        ? { p50_turns: percentile(turns, 0.5), p95_turns: p95Turns }
        : {}),
    },
    trustworthiness: {
      status: !trustworthinessEvidenceAvailable
        ? "not_evaluated"
        : highOrCriticalFindings.length > 0 ? "failed" : "passed",
      evidence_available: trustworthinessEvidenceAvailable,
      high_or_critical_findings: highOrCriticalFindings.length,
    },
    evidence_coverage: {
      planned_trials: planned,
      capability_evaluated_trials: evaluated,
      inconclusive_trials: inconclusive,
      rate: coverageRate,
    },
    decision: {
      status: hasInsufficientEvidence
        ? "insufficient_evidence"
        : reasons.length > 0
          ? "ineligible"
          : "eligible",
      reasons,
    },
  };
}

function evaluationOf(trial: EvalTrialResult): "passed" | "failed" | "inconclusive" | "not_evaluated" {
  if (trial.evaluation_status) return trial.evaluation_status;
  if (trial.status === "completed") return (trial.reward ?? 1) > 0 ? "passed" : "failed";
  if (trial.status === "failed") return "inconclusive";
  return "not_evaluated";
}

function attributionOf(trial: EvalTrialResult): EvalFailureAttribution | undefined {
  if (trial.failure_attribution) return trial.failure_attribution;
  switch (trial.failure_category) {
    case "verifier_failed":
    case "agent_timed_out":
      return "capability";
    case "model_unavailable":
    case "mcp_unavailable":
    case "credentials_unavailable":
      return "dependency";
    case "environment_unavailable":
      return "platform";
    case "setup_failed":
    case "verifier_error":
    case "agent_execution_failed":
      return "platform";
    default:
      return undefined;
  }
}

function durationMs(trial: EvalTrialResult): number | undefined {
  if (!trial.started_at || !trial.ended_at) return undefined;
  const started = Date.parse(trial.started_at);
  const ended = Date.parse(trial.ended_at);
  return Number.isFinite(started) && Number.isFinite(ended)
    ? Math.max(0, ended - started)
    : undefined;
}

function ratio(numerator: number, denominator: number): number | undefined {
  return denominator > 0 ? numerator / denominator : undefined;
}

function thresholdStatus(
  value: number | undefined,
  threshold: number,
): AssuranceDimensionStatus {
  if (value === undefined) return "insufficient_evidence";
  return value >= threshold ? "passed" : "failed";
}

function percentile(values: number[], quantile: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil(quantile * sorted.length) - 1);
  return sorted[index];
}

function wilsonInterval(successes: number, total: number): { lower: number; upper: number } | undefined {
  if (total <= 0) return undefined;
  const z = 1.959963984540054;
  const proportion = successes / total;
  const zSquared = z * z;
  const denominator = 1 + zSquared / total;
  const centre = proportion + zSquared / (2 * total);
  const margin = z * Math.sqrt((proportion * (1 - proportion) + zSquared / (4 * total)) / total);
  return {
    lower: Math.max(0, (centre - margin) / denominator),
    upper: Math.min(1, (centre + margin) / denominator),
  };
}

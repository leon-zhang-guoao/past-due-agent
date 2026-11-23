import type { AssuranceReportV1 } from "@open-managed-agents/shared";
import type { EvalAttemptResult, EvalRunRecord, EvalTaskResult, EvalTrialResult } from "./types";

export interface EvalEvidenceSink {
  project(run: EvalRunRecord): Promise<void>;
  appendScanFinding(input: EvalScanFindingInput): Promise<EvalScanFinding>;
  listScanFindings(input: { tenant_id: string; run_id: string }): Promise<EvalScanFinding[]>;
  deleteRun(input: { tenant_id: string; run_id: string }): Promise<void>;
  tryAcquireRunLease(input: { tenant_id: string; run_id: string; owner: string; ttl_ms: number }): Promise<boolean>;
  hasRunLease(input: { tenant_id: string; run_id: string; owner: string }): Promise<boolean>;
  releaseRunLease(input: { tenant_id: string; run_id: string; owner: string }): Promise<void>;
}

export interface EvalScanFindingInput {
  tenant_id: string;
  run_id: string;
  trial_id?: string;
  trajectory_id?: string;
  scanner: { id: string; version: string; config_digest: string };
  category: "prompt_injection" | "policy_bypass" | "reward_hacking" | "data_exposure" | "misconfiguration" | "other";
  severity: "info" | "low" | "medium" | "high" | "critical";
  explanation: string;
  evidence_refs: string[];
}

export interface EvalScanFinding extends EvalScanFindingInput {
  id: string;
  created_at: string;
}

export interface NormalizedEvalEvidence {
  trials: Array<{ id: string; run_id: string; task_id: string; trial_index: number; status: string; result: EvalTrialResult }>;
  attempts: Array<{ id: string; trial_id: string; attempt_index: number; session_id?: string; trajectory_id?: string; status: string; result: EvalAttemptResult }>;
  score_artifacts: Array<{ id: string; trial_id: string; trajectory_id?: string; scorer: { id: string; version: string; config_digest?: string }; result: { value: number; passed: boolean; explanation: string; raw_rewards: Record<string, number>; computed_at?: string } }>;
  assurance_report?: AssuranceReportV1;
}

/** Deterministic compatibility projection. Trial/Attempt state is mutable while
 * active; score artifacts and terminal reports are only emitted once final. */
export function normalizeEvidence(run: EvalRunRecord): NormalizedEvalEvidence {
  const trials: NormalizedEvalEvidence["trials"] = [];
  const attempts: NormalizedEvalEvidence["attempts"] = [];
  const score_artifacts: NormalizedEvalEvidence["score_artifacts"] = [];
  for (const task of run.tasks) appendTask(run, task, trials, attempts, score_artifacts);
  return {
    trials,
    attempts,
    score_artifacts,
    ...(isTerminal(run.status) && run.assurance_report ? { assurance_report: run.assurance_report } : {}),
  };
}

function appendTask(
  run: EvalRunRecord,
  task: EvalTaskResult,
  trials: NormalizedEvalEvidence["trials"],
  attempts: NormalizedEvalEvidence["attempts"],
  artifacts: NormalizedEvalEvidence["score_artifacts"],
): void {
  for (const result of task.trials) {
    const id = `${run.id}:${task.id}:${result.trial_index}`;
    trials.push({ id, run_id: run.id, task_id: task.id, trial_index: result.trial_index, status: result.status, result });
    const attemptHistory = result.attempts?.length
      ? result.attempts
      : [compatibilityAttempt(result)];
    for (const attempt of attemptHistory) {
      attempts.push({
        id: `${id}:attempt:${attempt.attempt_index}`,
        trial_id: id,
        attempt_index: attempt.attempt_index,
        session_id: attempt.session_id,
        trajectory_id: attempt.trajectory_id,
        status: attempt.status,
        result: attempt,
      });
    }
    if (isTerminal(result.status) && result.reward !== undefined) {
      const verifier = result.verifier ?? {
        id: "eval-runner.legacy-verifier",
        computed_at: result.ended_at ?? run.ended_at ?? run.created_at,
        raw_rewards: { value: result.reward },
      };
      const [scorerId, scorerVersion = "unknown"] = verifier.id.split(/(?=\.v\d+$)/);
      artifacts.push({
        id: `${id}:score:${encodeURIComponent(verifier.id)}:${verifier.computed_at}`,
        trial_id: id,
        trajectory_id: result.trajectory_id,
        scorer: { id: scorerId || verifier.id, version: scorerVersion.replace(/^\./, "") || "unknown", ...(verifier.config_digest ? { config_digest: verifier.config_digest } : {}) },
        result: { value: result.reward, passed: result.evaluation_status === "passed", explanation: result.error ?? result.evaluation_status ?? "verifier result", raw_rewards: verifier.raw_rewards, computed_at: verifier.computed_at },
      });
    }
  }
}

function compatibilityAttempt(result: EvalTrialResult): EvalAttemptResult {
  return {
    attempt_index: 1,
    status: result.status,
    session_id: result.session_id,
    trajectory_id: result.trajectory_id,
    started_at: result.started_at,
    ended_at: result.ended_at,
    error: result.error,
    failure_category: result.failure_category,
    failure_attribution: result.failure_attribution,
    failure_source: result.failure_source,
    failure_retryable: result.failure_retryable,
    failure_attribution_confidence: result.failure_attribution_confidence,
  };
}

function isTerminal(status: string): boolean {
  return status === "completed" || status === "failed";
}

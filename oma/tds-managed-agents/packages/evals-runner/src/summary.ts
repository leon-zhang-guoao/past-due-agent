import type {
  EvalEvaluationStatus,
  EvalFailureCategory,
  EvalRunRecord,
  EvalRunSummary,
  EvalTaskResult,
  EvalTrialResult,
  EvalVerdict,
} from "./types";

function evaluationForTrial(trial: EvalTrialResult): EvalEvaluationStatus {
  if (trial.evaluation_status) return trial.evaluation_status;
  if (trial.status === "completed") return (trial.reward ?? 1) > 0 ? "passed" : "failed";
  if (trial.status === "failed") return "inconclusive";
  return "not_evaluated";
}

function categoryForTrial(trial: EvalTrialResult): EvalFailureCategory | undefined {
  if (trial.failure_category) return trial.failure_category;
  if (trial.status !== "failed") return undefined;
  if (/timeout/i.test(trial.error ?? "")) return "agent_timed_out";
  if (/environment|worker|binding/i.test(trial.error ?? "")) return "environment_unavailable";
  if (/setup/i.test(trial.error ?? "")) return "setup_failed";
  return "agent_execution_failed";
}

function taskVerdict(task: EvalTaskResult): EvalVerdict {
  const outcomes = task.trials.map(evaluationForTrial);
  if (outcomes.some((status) => status === "failed")) return "failed";
  if (outcomes.some((status) => status === "inconclusive")) return "inconclusive";
  if (outcomes.length > 0 && outcomes.every((status) => status === "passed")) return "passed";
  return "running";
}

/**
 * Produces the stable, machine-readable report for one target's complete
 * evaluation. It deliberately has no I/O so API, runner, and batch reporting
 * all share exactly the same verdict semantics.
 */
export function summarizeEvalRun(run: EvalRunRecord): EvalRunSummary {
  const tasks = { planned: run.tasks.length, completed: 0, passed: 0, failed: 0, inconclusive: 0 };
  const trials = { planned: 0, passed: 0, failed: 0, inconclusive: 0, flaky_tasks: 0 };
  const groups = new Map<EvalFailureCategory, { count: number; taskIds: Set<string>; reason?: string }>();
  const highlights: EvalRunSummary["highlights"] = [];
  let turnsTotal = 0;
  const performance = { measured_trials: 0, model_ms: 0, sandbox_ms: 0, mcp_ms: 0, mcp_calls: 0 };

  for (const task of run.tasks) {
    const verdict = taskVerdict(task);
    task.verdict = verdict;
    task.evaluation_status = verdict === "passed" ? "passed" : verdict === "failed" ? "failed" : verdict === "inconclusive" ? "inconclusive" : "not_evaluated";
    if (verdict !== "running") tasks.completed++;
    if (verdict === "passed") tasks.passed++;
    if (verdict === "failed") tasks.failed++;
    if (verdict === "inconclusive") tasks.inconclusive++;

    const outcomes = new Set<EvalEvaluationStatus>();
    for (const trial of task.trials) {
      trials.planned++;
      const outcome = evaluationForTrial(trial);
      trial.evaluation_status = outcome;
      outcomes.add(outcome);
      if (outcome === "passed") trials.passed++;
      if (outcome === "failed") trials.failed++;
      if (outcome === "inconclusive") trials.inconclusive++;
      turnsTotal += trial.turns ?? 0;
      if (trial.performance) {
        performance.measured_trials++;
        performance.model_ms += trial.performance.model_ms ?? 0;
        performance.sandbox_ms += trial.performance.sandbox_ms ?? 0;
        performance.mcp_ms += trial.performance.mcp_ms ?? 0;
        performance.mcp_calls += trial.performance.mcp_calls ?? 0;
      }
      const category = categoryForTrial(trial);
      if (category) {
        trial.failure_category = category;
        const existing = groups.get(category) ?? { count: 0, taskIds: new Set<string>(), reason: trial.error };
        existing.count++;
        existing.taskIds.add(task.id);
        groups.set(category, existing);
      }
    }
    if (outcomes.has("passed") && (outcomes.has("failed") || outcomes.has("inconclusive"))) {
      trials.flaky_tasks++;
      highlights.push({ kind: "flaky", message: `Repeated trials disagree for ${task.id}`, task_ids: [task.id] });
    }
  }

  // The scheduler can fail a run before a trial is created or evaluated.
  // Never expose that terminal infrastructure failure as a misleading
  // "running" quality result to a CI client.
  if (run.status === "failed" && run.error && groups.size === 0) {
    const category: EvalFailureCategory = /environment|worker|binding/i.test(run.error)
      ? "environment_unavailable"
      : "agent_execution_failed";
    groups.set(category, { count: 1, taskIds: new Set<string>(), reason: run.error });
  }

  const failure_groups = [...groups.entries()].map(([category, group]) => ({
    category,
    count: group.count,
    task_ids: [...group.taskIds].sort(),
    ...(group.reason ? { reason: group.reason } : {}),
  })).sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));

  for (const group of failure_groups) {
    highlights.push({
      kind: group.category === "verifier_failed" ? "failure_concentration" : "inconclusive",
      message: `${group.count} ${group.category.replaceAll("_", " ")} trial${group.count === 1 ? "" : "s"}`,
      task_ids: group.task_ids,
    });
  }

  const verdict: EvalVerdict = tasks.failed > 0
    ? "failed"
    : tasks.inconclusive > 0 || run.status === "failed"
      ? "inconclusive"
      : tasks.completed === tasks.planned && tasks.planned > 0
        ? "passed"
        : "running";
  const start = run.started_at ? Date.parse(run.started_at) : NaN;
  const end = run.ended_at ? Date.parse(run.ended_at) : NaN;
  return {
    verdict,
    tasks,
    trials,
    execution: {
      ...(Number.isFinite(start) && Number.isFinite(end) ? { duration_ms: Math.max(0, end - start) } : {}),
      turns_total: turnsTotal,
      ...(performance.measured_trials ? { performance } : {}),
    },
    failure_groups,
    highlights,
  };
}

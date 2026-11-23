import { condition, defineSignal, isCancellation, setHandler } from "@temporalio/workflow";
import { isEvaluationPlanInput, type EvaluationPlanWorkflowInput, type WorkflowExecutionInput } from "@open-managed-agents/workflow-engine";
import { evaluationActivities as activities, publishTerminalProjection } from "./oma-workflow-support.js";
import { evaluateWorkflowAssertions } from "./evaluation-assertions.js";

/**
 * Generic Evaluation Plan executor. The Plan revision and all target inputs
 * are frozen by Main-node before this Workflow starts. The Worker only
 * orchestrates Sessions; resource materialization remains a Main-node/Sandbox
 * responsibility through the normal Session resource API.
 */
export const evaluationReviewSignal = defineSignal<[{
  decision: "passed" | "failed" | "inconclusive";
  checklist?: Record<string, boolean>;
  comment?: string;
  reviewedBy: string;
}]>("evaluation_review");

export async function evaluationPlanWorkflowV1(input: WorkflowExecutionInput): Promise<{ verdict: "passed" | "failed" | "inconclusive"; cases: Array<{ id: string; trial_index: number; sessionId: string; output: string; passed: boolean; reason?: string }> }> {
  const results: Array<{ id: string; trial_index: number; sessionId: string; output: string; passed: boolean; reason?: string }> = [];
  const evaluation = input.input as EvaluationPlanWorkflowInput;
  let review: { decision: "passed" | "failed" | "inconclusive"; checklist?: Record<string, boolean>; comment?: string; reviewedBy: string } | undefined;
  setHandler(evaluationReviewSignal, (value) => { review ??= value; });
  try {
    if (!isEvaluationPlanInput(input.input)) throw new Error("evaluation-plan-v1 requires an EvaluationPlanWorkflowInput payload");
    await activities.publishProjection({ ...input, revision: 1, status: "running", currentStep: "preflight", result: { eval_run_id: evaluation.eval_run_id, plan_id: evaluation.plan_id, plan_revision: evaluation.plan_revision, plan_digest: evaluation.plan_digest } });
    await activities.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "running", result: { temporal_projection: { current_case: null, completed_cases: 0, total_cases: evaluation.cases.length } } });
    await activities.publishProjection({ ...input, revision: 2, status: "running", currentStep: "case_execution" });
    for (const testCase of evaluation.cases) {
      const trials = Math.max(1, testCase.trials ?? 1);
      for (let trial = 1; trial <= trials; trial += 1) {
        const result = await activities.runAgentStep({
          tenantId: input.tenantId,
          workflowRunId: input.workflowRunId,
          agentId: evaluation.agent_id,
          environmentId: evaluation.environment_id,
          input: evaluation,
          stepKey: `${testCase.id}:trial-${trial}`,
          attempt: trial,
          prompt: testCase.prompt ?? testCase.messages?.[0] ?? "",
          messages: testCase.messages,
          confirmations: testCase.confirmations,
          customToolResults: testCase.custom_tool_results,
          resources: testCase.resources,
        });
        const answerFailures = evaluateWorkflowAssertions(result, testCase.assertions ?? []);
        const sandboxAssertions = (testCase.assertions ?? []).filter((assertion) => assertion.type === "sandbox_command");
        for (const assertion of sandboxAssertions) {
          const commandResult = await activities.runSandboxAssertion({ tenantId: input.tenantId, sessionId: result.sessionId, command: assertion.command });
          if (assertion.expect_exit_code !== undefined && commandResult.exitCode !== assertion.expect_exit_code) answerFailures.push(`sandbox command exit code ${commandResult.exitCode ?? "unknown"} !== ${assertion.expect_exit_code}`);
          if (assertion.expect_contains !== undefined && !commandResult.stdout.includes(assertion.expect_contains)) answerFailures.push(`sandbox output did not contain: ${assertion.expect_contains}`);
        }
        const passed = answerFailures.length === 0;
        const caseResult = { id: testCase.id, trial_index: trial - 1, sessionId: result.sessionId, output: result.output, passed, ...(answerFailures.length ? { reason: answerFailures.join("; ") } : {}) };
        results.push(caseResult);
        await activities.publishProjection({ ...input, revision: 2 + results.length, status: "running", currentStep: `case:${testCase.id}`, result: { completed_cases: results.length, last_case: testCase.id } });
        await activities.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "running", result: { temporal_projection: { current_case: testCase.id, completed_cases: results.length, total_cases: evaluation.cases.length, last_session_id: result.sessionId, cases: [{ ...caseResult, status: "completed" }] } } });
      }
    }
    const automatedVerdict = results.every((item) => item.passed) ? "passed" : "failed";
    const reviewMode = evaluation.evaluation_review?.mode ?? "auto";
    if (reviewMode !== "auto") {
      await activities.publishProjection({ ...input, revision: 100 + results.length, status: "waiting", currentStep: "evaluation_review", result: { cases: results, automated_verdict: automatedVerdict, evaluation_review: { mode: reviewMode, checklist: evaluation.evaluation_review?.checklist ?? [] } } });
      await activities.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "awaiting_evaluation_review", result: { temporal_projection: { cases: results, verdict: automatedVerdict, evaluation_review: { mode: reviewMode, checklist: evaluation.evaluation_review?.checklist ?? [] } }, evaluation_review: { mode: reviewMode, status: "awaiting", checklist: evaluation.evaluation_review?.checklist ?? [] } } });
      await condition(() => review !== undefined);
    }
    const verdict = review?.decision ?? automatedVerdict;
    await activities.publishProjection({ ...input, revision: 100 + results.length, status: "completed", currentStep: "verification", result: { cases: results, verdict } });
    await activities.cleanupEvalResources({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id });
    await activities.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "completed", result: { temporal_projection: { cases: results, verdict }, verdict, cleanup_status: "completed", ...(review ? { evaluation_review: { status: "completed", decision: review.decision, checklist: review.checklist ?? {}, comment: review.comment, reviewed_by: review.reviewedBy } } : {}) } });
    return { verdict, cases: results };
  } catch (error) {
    if (!isEvaluationPlanInput(input.input)) {
      await publishTerminalProjection(input, error);
      throw error;
    }
    if (await publishTerminalProjection(input, error)) {
      await activities.cleanupEvalResources({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id }).catch(() => undefined);
      await activities.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "failed", error: "Workflow cancelled", result: { temporal_projection: { cases: results }, verdict: "inconclusive" } });
      return { verdict: "failed", cases: results };
    }
    if (isCancellation(error)) return { verdict: "failed", cases: results };
    await activities.cleanupEvalResources({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id }).catch(() => undefined);
    await activities.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "failed", error: error instanceof Error ? error.message : String(error), result: { temporal_projection: { cases: results }, verdict: "inconclusive", cleanup_status: "completed_or_best_effort" } });
    throw error;
  }
}

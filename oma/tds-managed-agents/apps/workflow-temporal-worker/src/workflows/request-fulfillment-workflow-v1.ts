import { condition, defineSignal, setHandler } from "@temporalio/workflow";
import { REQUEST_FULFILLMENT_APPROVAL_TIMEOUT_SECONDS, type WorkflowExecutionInput } from "@open-managed-agents/workflow-engine";
import type { StepResult } from "../activities/oma-session-activities.js";
import { omaActivities as activities, parseGateAssessment, publishTerminalProjection } from "./oma-workflow-support.js";

export type RequestFulfillmentWorkflowInput = WorkflowExecutionInput;

export const requestFulfillmentApprovalSignal = defineSignal<[{
  decision: "approved" | "rejected";
  comment?: string;
  decidedBy: string;
}]>("approval");

/**
 * Business-shaped POC: request validation, plan, parallel readiness checks,
 * an approval-or-expiry gate, then execution and verification. All OMA and
 * external work remains in Activities; this code only orchestrates durably.
 */
export async function requestFulfillmentWorkflowV1(input: RequestFulfillmentWorkflowInput): Promise<{ verdict: string; verification: StepResult }> {
  let approval: { decision: "approved" | "rejected"; comment?: string; decidedBy: string } | undefined;
  setHandler(requestFulfillmentApprovalSignal, (value) => { approval ??= value; });
  try {
    const execution = { ...input, ...(await activities.resolveAgentBinding({ workflowType: input.workflowType })) };
    await activities.publishProjection({ ...execution, revision: 1, status: "running", currentStep: "validate_request" });
    const validation = await activities.runAgentStep({ ...execution, stepKey: "validator", attempt: 1, prompt: `Validate this request. Identify missing information, unsafe assumptions, and acceptance criteria. Return ONLY valid JSON in this shape: {"verdict":"passed"|"failed","reason":"concise explanation","gaps":["optional gap"]}.\n\nRequest: ${input.input.goal}` });
    const validationAssessment = parseGateAssessment(validation.output, "Request validation");
    if (validationAssessment.verdict === "failed") {
      await activities.publishProjection({ ...execution, revision: 2, status: "failed", currentStep: "validation_failed", result: { validation, validationAssessment }, failureSummary: validationAssessment.reason });
      return { verdict: "validation_failed", verification: { sessionId: validation.sessionId, output: validationAssessment.reason } };
    }

    await activities.publishProjection({ ...execution, revision: 2, status: "running", currentStep: "plan_and_readiness" });
    const [plan, readiness, risk] = await Promise.all([
      activities.runAgentStep({ ...execution, stepKey: "planner", attempt: 1, prompt: `Create a fulfillment plan for this request using the validation findings.\n\nRequest: ${input.input.goal}\n\nValidation: ${validation.output}` }),
      activities.runAgentStep({ ...execution, stepKey: "readiness", attempt: 1, prompt: `Verify prerequisites, dependencies, and operational readiness for this request.\n\nRequest: ${input.input.goal}\n\nValidation: ${validation.output}` }),
      activities.runAgentStep({ ...execution, stepKey: "risk", attempt: 1, prompt: `Assess execution risks, controls, and rollback considerations for this request.\n\nRequest: ${input.input.goal}\n\nValidation: ${validation.output}` }),
    ]);

    await activities.publishProjection({ ...execution, revision: 3, status: "waiting", currentStep: "approval" });
    const approvedInTime = await condition(() => approval !== undefined, `${REQUEST_FULFILLMENT_APPROVAL_TIMEOUT_SECONDS} seconds`);
    if (!approvedInTime) {
      await activities.publishProjection({ ...execution, revision: 4, status: "cancelled", currentStep: "approval_expired", result: { reason: "approval_timeout" } });
      return { verdict: "approval_expired", verification: { sessionId: "", output: "Approval window expired" } };
    }
    if (approval!.decision === "rejected") {
      await activities.publishProjection({ ...execution, revision: 4, status: "cancelled", currentStep: "approval_rejected", result: { decision: "rejected", comment: approval!.comment } });
      return { verdict: "rejected", verification: { sessionId: "", output: "Approval rejected" } };
    }

    await activities.publishProjection({ ...execution, revision: 4, status: "running", currentStep: "fulfill_request" });
    const fulfillment = await activities.runAgentStep({ ...execution, stepKey: "fulfiller", attempt: 1, prompt: `Fulfill the approved request.\n\nRequest: ${input.input.goal}\n\nPlan: ${plan.output}\n\nReadiness: ${readiness.output}\n\nRisk controls: ${risk.output}` });
    await activities.publishProjection({ ...execution, revision: 5, status: "running", currentStep: "verify_fulfillment" });
    const verification = await activities.runAgentStep({ ...execution, stepKey: "verifier", attempt: 1, prompt: `Verify that this fulfilled request meets its acceptance criteria. Return ONLY valid JSON in this shape: {"verdict":"passed"|"failed","reason":"concise explanation","gaps":["remaining gap"]}.\n\nRequest: ${input.input.goal}\n\nValidation: ${validation.output}\n\nFulfillment: ${fulfillment.output}` });
    const verificationAssessment = parseGateAssessment(verification.output, "Fulfillment verification");
    if (verificationAssessment.verdict === "failed") {
      await activities.publishProjection({ ...execution, revision: 6, status: "failed", currentStep: "verification_failed", result: { validation, validationAssessment, plan, readiness, risk, fulfillment, verification, verificationAssessment }, failureSummary: verificationAssessment.reason });
      return { verdict: "verification_failed", verification };
    }
    await activities.publishProjection({ ...execution, revision: 6, status: "completed", currentStep: "verify_fulfillment", result: { validation, validationAssessment, plan, readiness, risk, fulfillment, verification, verificationAssessment } });
    return { verdict: "completed", verification };
  } catch (error) {
    if (await publishTerminalProjection(input, error)) return { verdict: "cancelled", verification: { sessionId: "", output: "Workflow cancelled" } };
    throw error;
  }
}

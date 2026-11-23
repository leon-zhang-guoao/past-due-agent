import { setHandler, defineSignal, condition } from "@temporalio/workflow";
import type { AgentDeliveryInput, WorkflowExecutionInput } from "@open-managed-agents/workflow-engine";
import type { StepResult } from "../activities/oma-session-activities.js";
import { omaActivities as activities, publishTerminalProjection } from "./oma-workflow-support.js";

export type AgentDeliveryWorkflowInput = Omit<WorkflowExecutionInput, "input"> & { input: AgentDeliveryInput };

export const approvalSignal = defineSignal<[{
  decision: "approved" | "rejected";
  comment?: string;
  decidedBy: string;
}]>("approval");

/** Deterministic orchestration only. Every OMA/LLM/SSE call lives in an Activity. */
export async function agentDeliveryWorkflowV1(input: AgentDeliveryWorkflowInput): Promise<{
  verdict: string;
  reviewer: StepResult;
}> {
  let approval: { decision: "approved" | "rejected"; comment?: string; decidedBy: string } | undefined;
  setHandler(approvalSignal, (value) => { approval ??= value; });
  try {
    const execution = { ...input, ...(await activities.resolveAgentBinding({ workflowType: input.workflowType })) };
    await activities.publishProjection({ ...execution, revision: 1, status: "running", currentStep: "planner" });
    const planner = await activities.runAgentStep({ ...execution, stepKey: "planner", attempt: 1, prompt: `Create an execution plan for: ${input.input.goal}` });

    await activities.publishProjection({ ...execution, revision: 2, status: "running", currentStep: "research_and_risk" });
    const [research, risk] = await Promise.all([
      activities.runAgentStep({ ...execution, stepKey: "research", attempt: 1, prompt: `Research facts and constraints for: ${input.input.goal}\nPlan: ${planner.output}` }),
      activities.runAgentStep({ ...execution, stepKey: "risk", attempt: 1, prompt: `Assess risks and controls for: ${input.input.goal}\nPlan: ${planner.output}` }),
    ]);

    await activities.publishProjection({ ...execution, revision: 3, status: "waiting", currentStep: "approval" });
    // A Temporal condition blocks until the signal handler changes workflow
    // state. Unlike polling with setTimeout, it writes no timer event each
    // second and therefore does not inflate Workflow History while waiting.
    await condition(() => approval !== undefined);
    if (approval!.decision === "rejected") {
      await activities.publishProjection({ ...execution, revision: 4, status: "cancelled", currentStep: "approval", result: { decision: "rejected", comment: approval!.comment } });
      return { verdict: "rejected", reviewer: { sessionId: "", output: "Approval rejected" } };
    }

    await activities.publishProjection({ ...execution, revision: 4, status: "running", currentStep: "executor" });
    const expectedPaths = input.input.expected_artifact_paths;
    const artifactInstructions = expectedPaths?.length
      ? `\nWrite the requested deliverables at these paths relative to the sandbox workspace: ${JSON.stringify(expectedPaths)}.` : "";
    const executor = await activities.runAgentStep({ ...execution, stepKey: "executor", attempt: 1, prompt: `Execute the approved plan.\nPlan: ${planner.output}\nResearch: ${research.output}\nRisk: ${risk.output}${artifactInstructions}` });
    await activities.publishProjection({ ...execution, revision: 5, status: "running", currentStep: "reviewer" });
    const reviewer = await activities.runAgentStep({ ...execution, stepKey: "reviewer", attempt: 1, prompt: `Review this execution result against the goal.\nGoal: ${input.input.goal}\nExecution: ${executor.output}` });
    await activities.publishProjection({ ...execution, revision: 6, status: "completed", currentStep: "reviewer", result: { planner, research, risk, executor, reviewer } });
    return { verdict: "completed", reviewer };
  } catch (error) {
    if (await publishTerminalProjection(input, error)) {
      return { verdict: "cancelled", reviewer: { sessionId: "", output: "Workflow cancelled" } };
    }
    throw error;
  }
}

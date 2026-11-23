import type { WorkflowExecutionInput } from "@open-managed-agents/workflow-engine";
import type { StepResult } from "../activities/oma-session-activities.js";
import { omaActivities as activities, publishTerminalProjection } from "./oma-workflow-support.js";

export type AgentResearchBriefWorkflowInput = WorkflowExecutionInput;

/** Parallel Activity fan-out/fan-in with OMA sessions as the external work boundary. */
export async function agentResearchBriefWorkflowV1(input: AgentResearchBriefWorkflowInput): Promise<{ verdict: string; brief: StepResult }> {
  try {
    const execution = { ...input, ...(await activities.resolveAgentBinding({ workflowType: input.workflowType })) };
    await activities.publishProjection({ ...execution, revision: 1, status: "running", currentStep: "research" });
    const [research, constraints, risk] = await Promise.all([
      activities.runAgentStep({ ...execution, stepKey: "research", attempt: 1, prompt: `Research facts, evidence, and relevant alternatives for: ${input.input.goal}` }),
      activities.runAgentStep({ ...execution, stepKey: "constraints", attempt: 1, prompt: `Identify technical, operational, and dependency constraints for: ${input.input.goal}` }),
      activities.runAgentStep({ ...execution, stepKey: "risk", attempt: 1, prompt: `Assess material risks, mitigations, and unanswered questions for: ${input.input.goal}` }),
    ]);
    await activities.publishProjection({ ...execution, revision: 2, status: "running", currentStep: "synthesis" });
    const brief = await activities.runAgentStep({ ...execution, stepKey: "synthesizer", attempt: 1, prompt: `Create a decision-ready research brief for: ${input.input.goal}\n\nFacts:\n${research.output}\n\nConstraints:\n${constraints.output}\n\nRisk:\n${risk.output}` });
    await activities.publishProjection({ ...execution, revision: 3, status: "completed", currentStep: "synthesis", result: { research, constraints, risk, brief } });
    return { verdict: "completed", brief };
  } catch (error) {
    if (await publishTerminalProjection(input, error)) return { verdict: "cancelled", brief: { sessionId: "", output: "Workflow cancelled" } };
    throw error;
  }
}

import { executeChild } from "@temporalio/workflow";
import type { WorkflowExecutionInput } from "@open-managed-agents/workflow-engine";
import type { StepResult } from "../activities/oma-session-activities.js";
import type { ResearchWorkstreamInput } from "./research-workstream-child-workflow-v1.js";
import { omaActivities as activities, publishTerminalProjection } from "./oma-workflow-support.js";

export type AgentResearchProgramWorkflowInput = WorkflowExecutionInput;

/** Parent Workflow that owns projection and aggregates independently retryable Child Workflows. */
export async function agentResearchProgramWorkflowV1(input: AgentResearchProgramWorkflowInput): Promise<{ verdict: string; brief: StepResult }> {
  try {
    const execution = { ...input, ...(await activities.resolveAgentBinding({ workflowType: input.workflowType })) };
    await activities.publishProjection({ ...execution, revision: 1, status: "running", currentStep: "research_program" });
    const makeWorkstream = (stepKey: string, prompt: string): ResearchWorkstreamInput => ({ ...execution, stepKey, prompt });
    const [market, technical, risk] = await Promise.all([
      executeChild("researchWorkstreamChildWorkflowV1", { workflowId: `${input.workflowRunId}/market-research`, args: [makeWorkstream("market_research", `Research the business context, users, and external alternatives for: ${input.input.goal}`)] }),
      executeChild("researchWorkstreamChildWorkflowV1", { workflowId: `${input.workflowRunId}/technical-research`, args: [makeWorkstream("technical_research", `Research technical feasibility, integration constraints, and implementation options for: ${input.input.goal}`)] }),
      executeChild("researchWorkstreamChildWorkflowV1", { workflowId: `${input.workflowRunId}/risk-research`, args: [makeWorkstream("risk_research", `Research governance, operational, security, and delivery risks for: ${input.input.goal}`)] }),
    ]);
    await activities.publishProjection({ ...execution, revision: 2, status: "running", currentStep: "program_synthesis" });
    const brief = await activities.runAgentStep({ ...execution, stepKey: "program_synthesizer", attempt: 1, prompt: `Create a research program brief for: ${input.input.goal}\n\nMarket workstream:\n${market.output}\n\nTechnical workstream:\n${technical.output}\n\nRisk workstream:\n${risk.output}` });
    await activities.publishProjection({ ...execution, revision: 3, status: "completed", currentStep: "program_synthesis", result: { market, technical, risk, brief } });
    return { verdict: "completed", brief };
  } catch (error) {
    if (await publishTerminalProjection(input, error)) return { verdict: "cancelled", brief: { sessionId: "", output: "Workflow cancelled" } };
    throw error;
  }
}

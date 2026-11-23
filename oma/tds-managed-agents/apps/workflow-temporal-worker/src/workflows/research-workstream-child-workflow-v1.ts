import type { WorkflowExecutionInput } from "@open-managed-agents/workflow-engine";
import type { StepResult } from "../activities/oma-session-activities.js";
import { omaActivities as activities } from "./oma-workflow-support.js";

export interface ResearchWorkstreamInput extends WorkflowExecutionInput {
  agentId: string;
  stepKey: string;
  prompt: string;
}

/** Internal child only: parent owns OMA projection, child owns an isolated retry boundary. */
export async function researchWorkstreamChildWorkflowV1(input: ResearchWorkstreamInput): Promise<StepResult> {
  return activities.runAgentStep({ ...input, attempt: 1 });
}

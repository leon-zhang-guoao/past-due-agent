import type { AgentPackageTestWorkflowInput, WorkflowExecutionInput } from "@open-managed-agents/workflow-engine";
import { omaActivities, publishTerminalProjection } from "./oma-workflow-support.js";

/** Platform-owned, retry-safe wrapper around one explicit restricted package test. */
export async function agentPackageTestWorkflowV1(execution: WorkflowExecutionInput): Promise<{ session_id: string }> {
  const input = execution.input as AgentPackageTestWorkflowInput;
  try {
    const result = await omaActivities.runAgentPackageTest({ tenantId: execution.tenantId, workflowRunId: execution.workflowRunId, input });
    const output = { session_id: result.sessionId };
    await omaActivities.publishProjection({ tenantId: execution.tenantId, workflowRunId: execution.workflowRunId, input, revision: 2, status: "completed", currentStep: "completed", result: output });
    return output;
  } catch (error) {
    await publishTerminalProjection({ tenantId: execution.tenantId, workflowRunId: execution.workflowRunId, input }, error);
    throw error;
  }
}

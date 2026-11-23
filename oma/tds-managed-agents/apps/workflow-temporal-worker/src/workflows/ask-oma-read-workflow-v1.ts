import type { AskOmaReadWorkflowInput, WorkflowExecutionInput } from "@open-managed-agents/workflow-engine";
import { omaActivities, publishTerminalProjection } from "./oma-workflow-support.js";

/** Platform-owned durable wrapper; all capability authorization remains in Main Node. */
export async function askOmaReadWorkflowV1(execution: WorkflowExecutionInput): Promise<{ answer?: string; draft?: Record<string, string>; attachment_limitations?: string[]; session_id: string }> {
  const input = execution.input as AskOmaReadWorkflowInput;
  try {
    const result = await omaActivities.runAskOmaRead({ tenantId: execution.tenantId, workflowRunId: execution.workflowRunId, input });
    const output = {
      session_id: result.sessionId,
      ...(result.answer ? { answer: result.answer } : {}),
      ...(result.draft ? { draft: result.draft } : {}),
      ...(result.attachmentLimitations ? { attachment_limitations: result.attachmentLimitations } : {}),
    };
    await omaActivities.publishProjection({ tenantId: execution.tenantId, workflowRunId: execution.workflowRunId, input, revision: 2, status: "completed", currentStep: "completed", result: output });
    return output;
  } catch (error) {
    await publishTerminalProjection({ tenantId: execution.tenantId, workflowRunId: execution.workflowRunId, input }, error);
    throw error;
  }
}

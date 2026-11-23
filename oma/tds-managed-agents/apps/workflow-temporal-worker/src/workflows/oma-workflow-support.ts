import { CancellationScope, isCancellation, proxyActivities } from "@temporalio/workflow";
import type { WorkflowInput } from "@open-managed-agents/workflow-engine";
import type { OmaWorkflowActivities } from "../activities/oma-session-activities.js";

export const omaActivities = proxyActivities<OmaWorkflowActivities>({
  startToCloseTimeout: "10 minutes",
  heartbeatTimeout: "30 seconds",
  retry: { initialInterval: "2 seconds", backoffCoefficient: 2, maximumInterval: "1 minute", maximumAttempts: 8 },
});

// Evaluation cases may intentionally stop at a user-owned action.  Keep that
// activity alive long enough for a normal review cycle; the heartbeat records
// the last canonical event sequence so a retry still resumes from OMA state.
export const evaluationActivities = proxyActivities<OmaWorkflowActivities>({
  startToCloseTimeout: "24 hours",
  heartbeatTimeout: "30 seconds",
  retry: { initialInterval: "2 seconds", backoffCoefficient: 2, maximumInterval: "1 minute", maximumAttempts: 8 },
});

export interface GateAssessment {
  verdict: "passed" | "failed";
  reason: string;
  gaps?: string[];
}

/**
 * Activities may use an LLM, but their result is recorded in history. Parsing
 * that recorded string here is therefore deterministic on Workflow replay.
 */
export function parseGateAssessment(output: string, gateName: string): GateAssessment {
  const json = output.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed: unknown;
  try { parsed = JSON.parse(json); }
  catch { throw new Error(`${gateName} must return JSON with a passed or failed verdict`); }
  if (!parsed || typeof parsed !== "object") throw new Error(`${gateName} returned an invalid assessment`);
  const value = parsed as { verdict?: unknown; reason?: unknown; gaps?: unknown };
  if ((value.verdict !== "passed" && value.verdict !== "failed") || typeof value.reason !== "string" || !value.reason.trim()) {
    throw new Error(`${gateName} must return a verdict and non-empty reason`);
  }
  if (value.gaps !== undefined && (!Array.isArray(value.gaps) || value.gaps.some((gap) => typeof gap !== "string"))) {
    throw new Error(`${gateName} gaps must be an array of strings`);
  }
  return { verdict: value.verdict, reason: value.reason, ...(value.gaps ? { gaps: value.gaps } : {}) };
}

export async function publishTerminalProjection(input: { tenantId: string; workflowRunId: string; input: WorkflowInput }, error: unknown): Promise<boolean> {
  const cancelled = isCancellation(error);
  const projection = { ...input, revision: 99, status: cancelled ? "cancelled" as const : "failed" as const, currentStep: cancelled ? "cancelled" : "failed", ...(cancelled ? {} : { failureSummary: error instanceof Error ? error.message : String(error) }) };
  if (cancelled) await CancellationScope.nonCancellable(() => omaActivities.publishProjection(projection));
  else await omaActivities.publishProjection(projection);
  return cancelled;
}

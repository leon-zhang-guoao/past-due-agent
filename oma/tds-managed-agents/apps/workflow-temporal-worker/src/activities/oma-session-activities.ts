import { Context } from "@temporalio/activity";
import type { AgentDeliveryInput, AgentPackageTestWorkflowInput, AskOmaReadWorkflowInput, EvaluationPlanWorkflowInput, WorkflowRunStatus, WorkflowType } from "@open-managed-agents/workflow-engine";
import { OmaClient } from "../oma/oma-client.js";

export interface StepResult { sessionId: string; output: string; toolOutput?: string; events?: Array<Record<string, unknown> & { type?: string; seq?: number }>; }
export interface RunStepInput { tenantId: string; workflowRunId: string; agentId: string; environmentId?: string; input: AgentDeliveryInput | EvaluationPlanWorkflowInput; stepKey: string; attempt: number; prompt: string; messages?: string[]; confirmations?: Array<{ tool_name: string; result: "allow" | "deny" }>; customToolResults?: Array<{ tool_name: string; content: string }>; resources?: EvaluationPlanWorkflowInput["cases"][number]["resources"]; }
export interface ProjectionInput { tenantId: string; workflowRunId: string; input: AgentDeliveryInput | EvaluationPlanWorkflowInput | AskOmaReadWorkflowInput | AgentPackageTestWorkflowInput; revision: number; status: WorkflowRunStatus; currentStep: string; result?: unknown; failureSummary?: string; }
export interface EvalProjectionInput { tenantId: string; evalRunId: string; status: "pending" | "running" | "awaiting_evaluation_review" | "completed" | "failed"; result?: unknown; error?: string; }
export interface SandboxAssertionInput { tenantId: string; sessionId: string; command: string; timeoutMs?: number; }
export interface SandboxAssertionResult { stdout: string; stderr: string; exitCode: number | null; }
export interface AskOmaReadStepInput { tenantId: string; workflowRunId: string; input: AskOmaReadWorkflowInput; }
export interface AskOmaReadResult {
  sessionId: string;
  answer?: string;
  draft?: Record<string, string>;
  attachmentLimitations?: string[];
}
export interface AgentPackageTestStepInput { tenantId: string; workflowRunId: string; input: AgentPackageTestWorkflowInput; }
export interface AgentPackageTestResult { sessionId: string; }
export interface OmaWorkflowActivities {
  resolveAgentBinding(input: { workflowType: WorkflowType }): Promise<{ agentId: string }>;
  runAgentStep(input: RunStepInput): Promise<StepResult>;
  publishProjection(input: ProjectionInput): Promise<void>;
  publishEvalProjection(input: EvalProjectionInput): Promise<void>;
  runSandboxAssertion(input: SandboxAssertionInput): Promise<SandboxAssertionResult>;
  cleanupEvalResources(input: { tenantId: string; evalRunId: string }): Promise<void>;
  runAskOmaRead(input: AskOmaReadStepInput): Promise<AskOmaReadResult>;
  runAgentPackageTest(input: AgentPackageTestStepInput): Promise<AgentPackageTestResult>;
}

export function createOmaWorkflowActivities(client: OmaClient, agentBindings: Readonly<Record<WorkflowType, string>>): OmaWorkflowActivities {
  return {
    async resolveAgentBinding({ workflowType }) {
      const agentId = agentBindings[workflowType];
      if (!agentId) throw new Error(`No Agent is bound to workflow_type: ${workflowType}`);
      return { agentId };
    },
    async runAgentStep(input) {
      const createKey = `workflow:${input.workflowRunId}:step:${input.stepKey}:attempt:${input.attempt}:session`;
      const evaluation = "eval_run_id" in input.input ? input.input : undefined;
      const expectedPaths = input.stepKey === "executor" && "expected_artifact_paths" in input.input ? input.input.expected_artifact_paths : undefined;
      const session = await client.createSession({ tenantId: input.tenantId, agentId: input.agentId, environmentId: input.environmentId, resources: input.resources, idempotencyKey: createKey, workflowRunId: input.workflowRunId, stepKey: input.stepKey, evalRunId: evaluation?.eval_run_id, evalTaskId: input.stepKey.split(":trial-")[0], trialIndex: input.attempt - 1,
        ...(expectedPaths?.length ? { expectedArtifactPaths: expectedPaths } : {}) });
      await client.linkSession({ tenantId: input.tenantId, workflowRunId: input.workflowRunId, stepKey: input.stepKey, attempt: input.attempt, sessionId: session.id });
      if (evaluation) {
        await client.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "running", result: { temporal_projection: { cases: [{ id: input.stepKey.split(":trial-")[0], trial_index: input.attempt - 1, status: "running", session_id: session.id }] } } });
      }
      try {
        const prompts = input.messages?.length ? input.messages : [input.prompt];
        const confirmations = input.confirmations ?? [];
        const customToolResults = input.customToolResults ?? [];
        const previous = Context.current().info.heartbeatDetails as { lastObservedSeq?: unknown } | undefined;
        let lastObservedSeq = typeof previous?.lastObservedSeq === "number" ? previous.lastObservedSeq : 0;
        let confirmationIndex = 0;
        let customToolResultIndex = 0;
        const outputs: string[] = [];
        const toolOutputs: string[] = [];
        const events: NonNullable<StepResult["events"]> = [];

        const wait = async (eventId: string, pendingAction?: { actionType: "tool_confirmation" | "custom_tool_result"; toolUseId: string; toolName: string }) => {
          const terminal = await client.waitForTurn({
            tenantId: input.tenantId,
            sessionId: session.id,
            eventId,
            initialLastSeq: lastObservedSeq,
            pendingAction,
            heartbeat: (seq) => Context.current().heartbeat({ sessionId: session.id, lastObservedSeq: seq, eventId }),
          });
          lastObservedSeq = terminal.lastSeq ?? lastObservedSeq;
          if (terminal.output) outputs.push(terminal.output);
          if (terminal.toolOutput) toolOutputs.push(terminal.toolOutput);
          if (terminal.events) events.push(...terminal.events);
          return terminal;
        };

        for (let messageIndex = 0; messageIndex < prompts.length; messageIndex += 1) {
          const eventIdBase = `evtmsg_${input.workflowRunId}_${input.stepKey}_${input.attempt}`;
          const eventId = prompts.length === 1 ? eventIdBase : `${eventIdBase}_${messageIndex}`;
          await client.submitMessage({ tenantId: input.tenantId, sessionId: session.id, text: prompts[messageIndex]!, eventId, workflowRunId: input.workflowRunId });
          let terminal = await wait(eventId);

          while (terminal.pendingToolConfirmation || terminal.pendingCustomToolResult) {
            if (terminal.pendingToolConfirmation) {
              const expected = confirmations[confirmationIndex];
              if (expected && expected.tool_name !== terminal.pendingToolConfirmation.toolName) {
                throw new Error(`unexpected ${terminal.pendingToolConfirmation.toolName} tool confirmation request`);
              }
              // No configured response means this is deliberately human-gated.  The
              // Session Event Log, rather than an SDK checkpoint, tells us when the
              // same action has actually been resolved and the session becomes idle.
              if (!expected) {
                const pending = terminal.pendingToolConfirmation;
                if (evaluation) await client.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "running", result: { temporal_projection: { cases: [{ id: input.stepKey.split(":trial-")[0], trial_index: input.attempt - 1, status: "awaiting_action", session_id: session.id, pending_action: { action_type: "tool_confirmation", tool_name: pending.toolName, tool_use_id: pending.toolUseId } }] } } });
                terminal = await wait(`${eventIdBase}_human_confirmation_${pending.toolUseId}`, { actionType: "tool_confirmation", toolUseId: pending.toolUseId, toolName: pending.toolName });
                continue;
              }
              const confirmationEventId = `${eventIdBase}_confirmation_${confirmationIndex}`;
              await client.submitToolConfirmation({
                tenantId: input.tenantId,
                sessionId: session.id,
                toolUseId: terminal.pendingToolConfirmation.toolUseId,
                result: expected.result,
                eventId: confirmationEventId,
                workflowRunId: input.workflowRunId,
              });
              confirmationIndex += 1;
              terminal = await wait(confirmationEventId);
              continue;
            }
            const pending = terminal.pendingCustomToolResult!;
            const expected = customToolResults[customToolResultIndex];
            if (expected && expected.tool_name !== pending.toolName) {
              throw new Error(`unexpected ${pending.toolName} custom tool result request`);
            }
            if (!expected) {
              if (evaluation) await client.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "running", result: { temporal_projection: { cases: [{ id: input.stepKey.split(":trial-")[0], trial_index: input.attempt - 1, status: "awaiting_action", session_id: session.id, pending_action: { action_type: "custom_tool_result", tool_name: pending.toolName, tool_use_id: pending.customToolUseId } }] } } });
              terminal = await wait(`${eventIdBase}_human_custom_result_${pending.customToolUseId}`, { actionType: "custom_tool_result", toolUseId: pending.customToolUseId, toolName: pending.toolName });
              continue;
            }
            const resultEventId = `${eventIdBase}_custom_result_${customToolResultIndex}`;
            await client.submitCustomToolResult({
              tenantId: input.tenantId,
              sessionId: session.id,
              customToolUseId: pending.customToolUseId,
              content: expected.content,
              eventId: resultEventId,
              workflowRunId: input.workflowRunId,
            });
            customToolResultIndex += 1;
            terminal = await wait(resultEventId);
          }
        }
        if (confirmationIndex !== confirmations.length) throw new Error(`expected ${confirmations.length - confirmationIndex} more tool confirmation request(s)`);
        if (customToolResultIndex !== customToolResults.length) throw new Error(`expected ${customToolResults.length - customToolResultIndex} more custom tool result request(s)`);
        return { sessionId: session.id, output: outputs.join("\n"), toolOutput: toolOutputs.join("\n"), events };
      } catch (error) {
        if (evaluation) {
          const reason = error instanceof Error ? error.message : String(error);
          await client.publishEvalProjection({ tenantId: input.tenantId, evalRunId: evaluation.eval_run_id, status: "failed", error: reason, result: { temporal_projection: { cases: [{ id: input.stepKey.split(":trial-")[0], trial_index: input.attempt - 1, status: "failed", session_id: session.id, reason }] } } }).catch(() => undefined);
        }
        throw error;
      }
    },
    async publishProjection(input) { await client.publishProjection(input); },
    async publishEvalProjection(input) { await client.publishEvalProjection(input); },
    async runSandboxAssertion(input) { return client.execSession(input); },
    async cleanupEvalResources(input) { await client.cleanupEvalResources(input); },
    async runAskOmaRead(input) { return client.runAskOmaRead(input); },
    async runAgentPackageTest(input) { return client.runAgentPackageTest(input); },
  };
}

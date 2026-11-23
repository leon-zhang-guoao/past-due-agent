import {
  EnvironmentWorkService,
  type EnvironmentWork,
} from "@open-managed-agents/execution-plane";

export interface SessionExecutionIdentity {
  tenantId: string;
  environmentId: string;
  sessionId: string;
}

export interface NodeAsyncExecutionHooks {
  onSessionReady(input: SessionExecutionIdentity): Promise<EnvironmentWork>;
  onEventAccepted(
    input: SessionExecutionIdentity & { eventType: string },
  ): Promise<EnvironmentWork | null>;
  onSessionDeleting(
    input: SessionExecutionIdentity,
  ): Promise<EnvironmentWork | null>;
}

export function buildNodeAsyncExecutionHooks(
  work: EnvironmentWorkService,
  onWorkAvailable?: (input: SessionExecutionIdentity) => void,
): NodeAsyncExecutionHooks {
  const enqueue = async (input: SessionExecutionIdentity) => {
    const assignment = await work.enqueueSession({
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      sessionId: input.sessionId,
    });
    onWorkAvailable?.(input);
    return assignment;
  };
  const stop = (input: SessionExecutionIdentity, force: boolean) =>
    work.stopSession({
      tenantId: input.tenantId,
      environmentId: input.environmentId,
      sessionId: input.sessionId,
      force,
    });

  return {
    onSessionReady: enqueue,
    onEventAccepted: (input) =>
      // Keep ownership until the worker has unwound and closed its runtime.
      // Force-stopping here lets reconciliation replay its still-claimed input.
      input.eventType === "user.interrupt" ? stop(input, false) : enqueue(input),
    onSessionDeleting: (input) => stop(input, true),
  };
}

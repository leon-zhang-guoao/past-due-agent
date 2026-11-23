import type { AgentPackageTestResult, AgentPackageTestStepInput, AskOmaReadResult, AskOmaReadStepInput, EvalProjectionInput, ProjectionInput, RunStepInput, SandboxAssertionInput, SandboxAssertionResult } from "../activities/oma-session-activities.js";

export interface OmaClientOptions { baseUrl: string; apiKey: string; environmentId: string; workflowServiceToken?: string; }
export class OmaClient {
  constructor(private readonly options: OmaClientOptions) {}
  async createSession(input: { tenantId: string; agentId: string; environmentId?: string; resources?: RunStepInput["resources"]; idempotencyKey: string; workflowRunId: string; stepKey: string; evalRunId?: string; evalTaskId?: string; trialIndex?: number; expectedArtifactPaths?: string[] }): Promise<{ id: string }> {
    return this.request("POST", "/v1/sessions", { agent: input.agentId, environment_id: input.environmentId ?? this.options.environmentId, ...(input.resources?.length ? { resources: input.resources } : {}), title: `Workflow ${input.workflowRunId}: ${input.stepKey}`, metadata: { workflow_run_id: input.workflowRunId, workflow_step: input.stepKey,
      ...(input.expectedArtifactPaths?.length ? { output_delivery: { mode: "declared", expected_paths: input.expectedArtifactPaths } } : {}),
      ...(input.evalRunId ? { eval: { run_id: input.evalRunId, ...(input.evalTaskId ? { task_id: input.evalTaskId } : {}), ...(input.trialIndex !== undefined ? { trial_index: input.trialIndex } : {}) } } : {}) } }, input.idempotencyKey);
  }
  async linkSession(input: { tenantId: string; workflowRunId: string; stepKey: string; attempt: number; sessionId: string }): Promise<void> {
    await this.request("POST", `/v1/workflow-runs/${input.workflowRunId}/sessions`, { step_key: input.stepKey, attempt: input.attempt, session_id: input.sessionId });
  }
  async submitMessage(input: { tenantId: string; sessionId: string; text: string; eventId: string; workflowRunId: string }): Promise<void> {
    await this.request("POST", `/v1/sessions/${input.sessionId}/events`, { events: [{ type: "user.message", content: [{ type: "text", text: input.text }], client_event_id: input.eventId, metadata: { workflow_run_id: input.workflowRunId } }] });
  }
  async submitToolConfirmation(input: { tenantId: string; sessionId: string; toolUseId: string; result: "allow" | "deny"; eventId: string; workflowRunId: string }): Promise<void> {
    await this.request("POST", `/v1/sessions/${input.sessionId}/events`, { events: [{ type: "user.tool_confirmation", tool_use_id: input.toolUseId, result: input.result, client_event_id: input.eventId, metadata: { workflow_run_id: input.workflowRunId } }] });
  }
  async submitCustomToolResult(input: { tenantId: string; sessionId: string; customToolUseId: string; content: string; eventId: string; workflowRunId: string }): Promise<void> {
    await this.request("POST", `/v1/sessions/${input.sessionId}/events`, { events: [{ type: "user.custom_tool_result", custom_tool_use_id: input.customToolUseId, content: [{ type: "text", text: input.content }], client_event_id: input.eventId, metadata: { workflow_run_id: input.workflowRunId } }] });
  }
  async waitForTurn(input: { tenantId: string; sessionId: string; eventId: string; initialLastSeq?: number; pendingAction?: { actionType: "tool_confirmation" | "custom_tool_result"; toolUseId: string; toolName?: string }; heartbeat: (seq: number) => void }): Promise<{ output: string; toolOutput: string; lastSeq: number; events: Array<Record<string, unknown> & { type?: string; seq?: number }>; pendingToolConfirmation?: { toolUseId: string; toolName: string }; pendingCustomToolResult?: { customToolUseId: string; toolName: string } }> {
    let lastSeq = input.initialLastSeq ?? 0;
    let output = "";
    let toolOutput = "";
    const events: Array<Record<string, unknown> & { type?: string; seq?: number }> = [];
    let pendingToolConfirmation = input.pendingAction?.actionType === "tool_confirmation" ? { toolUseId: input.pendingAction.toolUseId, toolName: input.pendingAction.toolName ?? "unknown" } : undefined;
    let pendingCustomToolResult = input.pendingAction?.actionType === "custom_tool_result" ? { customToolUseId: input.pendingAction.toolUseId, toolName: input.pendingAction.toolName ?? "unknown" } : undefined;
    let awaitingExistingAction = input.pendingAction !== undefined;
    // A human may take minutes to respond. Heartbeat even while the SSE stream is quiet,
    // so Temporal can retry from the last canonical sequence rather than timing out.
    const heartbeatTimer = setInterval(() => input.heartbeat(lastSeq), 10_000);
    try { for (;;) {
      const response = await fetch(`${this.options.baseUrl}/v1/sessions/${input.sessionId}/events/stream?include=chunks&replay=1`, {
        headers: { "x-api-key": this.options.apiKey, accept: "text/event-stream", ...(lastSeq > 0 ? { "Last-Event-ID": String(lastSeq) } : {}) },
      });
      if (!response.ok || !response.body) throw new Error(`OMA SSE wait failed: ${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          buffer += decoder.decode(part.value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
            if (!data) continue;
            const event = JSON.parse(data) as { seq?: number; type?: string; content?: Array<{ type?: string; text?: string }>; status?: string; action_type?: string; tool_use_id?: string; tool_name?: string; custom_tool_use_id?: string };
            events.push(event as Record<string, unknown> & { type?: string; seq?: number });
            if (typeof event.seq === "number") lastSeq = Math.max(lastSeq, event.seq);
            if (event.type === "agent.message" && Array.isArray(event.content)) output += event.content.filter((block) => block.type === "text").map((block) => block.text ?? "").join("");
            if (event.type === "agent.tool_result") toolOutput += typeof event.content === "string" ? event.content : Array.isArray(event.content) ? event.content.map((block) => block.text ?? "").join("") : "";
            if (event.type === "session.requires_action" && event.action_type === "tool_confirmation" && event.tool_use_id && event.tool_name) pendingToolConfirmation = { toolUseId: event.tool_use_id, toolName: event.tool_name };
            if (event.type === "session.requires_action" && event.action_type === "custom_tool_result" && event.tool_use_id && event.tool_name) pendingCustomToolResult = { customToolUseId: event.tool_use_id, toolName: event.tool_name };
            if (event.type === "user.tool_confirmation" && event.tool_use_id === pendingToolConfirmation?.toolUseId) { pendingToolConfirmation = undefined; awaitingExistingAction = false; }
            if (event.type === "user.custom_tool_result" && (event.custom_tool_use_id ?? event.tool_use_id) === pendingCustomToolResult?.customToolUseId) { pendingCustomToolResult = undefined; awaitingExistingAction = false; }
            input.heartbeat(lastSeq);
            if (event.type === "session.status_terminated" || (event.type === "session.status_idle" && (!awaitingExistingAction || (!pendingToolConfirmation && !pendingCustomToolResult)))) return { output: output || `Session ${input.sessionId} completed`, toolOutput, lastSeq, events, ...(pendingToolConfirmation ? { pendingToolConfirmation } : {}), ...(pendingCustomToolResult ? { pendingCustomToolResult } : {}) };
          }
        }
      } finally { reader.releaseLock(); }
      input.heartbeat(lastSeq);
    } } finally { clearInterval(heartbeatTimer); }
  }
  async publishProjection(input: ProjectionInput): Promise<void> { await this.request("POST", `/v1/workflow-runs/${input.workflowRunId}/projection`, input); }
  async publishEvalProjection(input: EvalProjectionInput): Promise<void> { await this.request("POST", `/v1/evals/runs/${input.evalRunId}/projection`, input); }
  async execSession(input: SandboxAssertionInput): Promise<SandboxAssertionResult> {
    const result = await this.request<unknown>("POST", `/v1/sessions/${input.sessionId}/exec`, { command: input.command, ...(input.timeoutMs ? { timeout_ms: input.timeoutMs } : {}) });
    const value = (result && typeof result === "object" ? result : {}) as { stdout?: unknown; stderr?: unknown; exit_code?: unknown; exitCode?: unknown };
    return { stdout: typeof value.stdout === "string" ? value.stdout : "", stderr: typeof value.stderr === "string" ? value.stderr : "", exitCode: typeof value.exit_code === "number" ? value.exit_code : typeof value.exitCode === "number" ? value.exitCode : null };
  }
  async cleanupEvalResources(input: { tenantId: string; evalRunId: string }): Promise<void> { await this.request("POST", `/v1/evals/runs/${input.evalRunId}/cleanup`); }
  async runAskOmaRead(input: AskOmaReadStepInput): Promise<AskOmaReadResult> {
    if (!this.options.workflowServiceToken) throw new Error("OMA_WORKFLOW_SERVICE_TOKEN is required for Ask OMA workflow execution");
    const result = await this.request<{
      session_id?: unknown;
      answer?: unknown;
      draft?: unknown;
      attachment_limitations?: unknown;
    }>(
      "POST",
      "/v1/internal/ask-oma/read",
      input,
      `workflow:${input.workflowRunId}:ask-oma-read`,
      { "x-oma-workflow-service-token": this.options.workflowServiceToken },
    );
    if (typeof result.session_id !== "string") throw new Error("Ask OMA workflow response did not include a session_id");
    return {
      sessionId: result.session_id,
      ...(typeof result.answer === "string" ? { answer: result.answer } : {}),
      ...(result.draft && typeof result.draft === "object" && !Array.isArray(result.draft)
        ? { draft: Object.fromEntries(Object.entries(result.draft).filter((entry): entry is [string, string] => typeof entry[1] === "string")) }
        : {}),
      ...(Array.isArray(result.attachment_limitations)
        ? { attachmentLimitations: result.attachment_limitations.filter((value): value is string => typeof value === "string") }
        : {}),
    };
  }
  async runAgentPackageTest(input: AgentPackageTestStepInput): Promise<AgentPackageTestResult> {
    if (!this.options.workflowServiceToken) throw new Error("OMA_WORKFLOW_SERVICE_TOKEN is required for Agent Package test workflow execution");
    const result = await this.request<{ session_id?: unknown }>(
      "POST",
      "/v1/internal/agent-package-tests",
      input,
      `workflow:${input.workflowRunId}:agent-package-test`,
      { "x-oma-workflow-service-token": this.options.workflowServiceToken },
    );
    if (typeof result.session_id !== "string") throw new Error("Agent Package test workflow response did not include a session_id");
    return { sessionId: result.session_id };
  }
  private async request<T = void>(method: string, path: string, body?: unknown, idempotencyKey?: string, extraHeaders?: Record<string, string>): Promise<T> {
    const response = await fetch(`${this.options.baseUrl}${path}`, { method, headers: { "content-type": "application/json", "x-api-key": this.options.apiKey, ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}), ...extraHeaders }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new Error(`OMA ${method} ${path} failed: ${response.status} ${await response.text()}`);
    // Session event ingestion intentionally acknowledges with 202 and no body.
    // Do not assume every successful non-204 response is JSON.
    const responseText = await response.text();
    return responseText.trim() ? JSON.parse(responseText) as T : undefined as T;
  }
}

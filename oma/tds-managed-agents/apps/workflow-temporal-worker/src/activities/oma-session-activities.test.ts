import { describe, expect, it, vi } from "vitest";

vi.mock("@temporalio/activity", () => ({
  Context: {
    current: () => ({ info: {}, heartbeat: vi.fn() }),
  },
}));

import { createOmaWorkflowActivities } from "./oma-session-activities.js";

describe("runAgentStep", () => {
  it("projects the created Eval Session before waiting for its turn to finish", async () => {
    const client = {
      createSession: vi.fn().mockResolvedValue({ id: "sess-case-1" }),
      linkSession: vi.fn().mockResolvedValue(undefined),
      publishEvalProjection: vi.fn().mockResolvedValue(undefined),
      submitMessage: vi.fn().mockResolvedValue(undefined),
      waitForTurn: vi.fn().mockResolvedValue({ output: "done", toolOutput: "" }),
    };
    const activities = createOmaWorkflowActivities(client as never, {} as never);

    await activities.runAgentStep({
      tenantId: "tenant-1",
      workflowRunId: "wr-1",
      agentId: "agent-1",
      environmentId: "env-1",
      input: { eval_run_id: "eval-1" } as never,
      stepKey: "memory-e2e-01-mount:trial-1",
      attempt: 1,
      prompt: "verify memory mount",
    });

    expect(client.publishEvalProjection).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      evalRunId: "eval-1",
      status: "running",
      result: {
        temporal_projection: {
          cases: [{
            id: "memory-e2e-01-mount",
            trial_index: 0,
            status: "running",
            session_id: "sess-case-1",
          }],
        },
      },
    });
    expect(client.publishEvalProjection.mock.invocationCallOrder[0])
      .toBeLessThan(client.waitForTurn.mock.invocationCallOrder[0]!);
  });

  it("passes standard File resources to Session creation without control-plane fixture exec", async () => {
    const client = {
      createSession: vi.fn().mockResolvedValue({ id: "sess-repair-1" }),
      linkSession: vi.fn().mockResolvedValue(undefined),
      publishEvalProjection: vi.fn().mockResolvedValue(undefined),
      submitMessage: vi.fn().mockResolvedValue(undefined),
      waitForTurn: vi.fn().mockResolvedValue({ output: "repaired", toolOutput: "OMA_MANAGED_AGENT_BASELINE_FAILED\nOMA_MANAGED_AGENT_REPAIR_OK\n" }),
    };
    const activities = createOmaWorkflowActivities(client as never, {} as never);

    await activities.runAgentStep({
      tenantId: "tenant-1",
      workflowRunId: "wr-1",
      agentId: "agent-1",
      environmentId: "env-1",
      input: { eval_run_id: "eval-1" } as never,
      stepKey: "managed-agent-sandbox-repair:trial-1",
      attempt: 1,
      prompt: "repair the mounted fixture",
      resources: [{ type: "file", file_id: "file-expected", mount_path: "/sandbox/.oma/evals/managed-agent-repair/expected.txt" }],
    });

    expect(client.createSession).toHaveBeenCalledWith(expect.objectContaining({
      resources: [{ type: "file", file_id: "file-expected", mount_path: "/sandbox/.oma/evals/managed-agent-repair/expected.txt" }],
    }));
    expect(client).not.toHaveProperty("execSession");
    expect(client.submitMessage).toHaveBeenCalledTimes(1);
  });

  it("sends every case message as a separate turn in the same Eval Session", async () => {
    const client = {
      createSession: vi.fn().mockResolvedValue({ id: "sess-todo-1" }),
      linkSession: vi.fn().mockResolvedValue(undefined),
      publishEvalProjection: vi.fn().mockResolvedValue(undefined),
      submitMessage: vi.fn().mockResolvedValue(undefined),
      waitForTurn: vi.fn()
        .mockResolvedValueOnce({ output: "TODO_FIRST_TURN_READY", toolOutput: "", lastSeq: 10 })
        .mockResolvedValueOnce({ output: "TODO_SECOND_TURN_READY", toolOutput: "", lastSeq: 20 }),
    };
    const activities = createOmaWorkflowActivities(client as never, {} as never);

    const result = await activities.runAgentStep({
      tenantId: "tenant-1",
      workflowRunId: "wr-1",
      agentId: "agent-1",
      environmentId: "env-1",
      input: { eval_run_id: "eval-1" } as never,
      stepKey: "deepagents-todos-cross-turn:trial-1",
      attempt: 1,
      prompt: "legacy fallback",
      messages: ["create todo", "continue todo"],
    } as never);

    expect(client.createSession).toHaveBeenCalledTimes(1);
    expect(client.submitMessage.mock.calls.map(([call]) => call.text)).toEqual(["create todo", "continue todo"]);
    expect(client.waitForTurn).toHaveBeenCalledTimes(2);
    expect(result.output).toBe("TODO_FIRST_TURN_READY\nTODO_SECOND_TURN_READY");
  });

  it.each(["allow", "deny"] as const)("submits a canonical %s confirmation and waits for the resumed turn", async (decision) => {
    const client = {
      createSession: vi.fn().mockResolvedValue({ id: `sess-hitl-${decision}` }),
      linkSession: vi.fn().mockResolvedValue(undefined),
      publishEvalProjection: vi.fn().mockResolvedValue(undefined),
      submitMessage: vi.fn().mockResolvedValue(undefined),
      submitToolConfirmation: vi.fn().mockResolvedValue(undefined),
      waitForTurn: vi.fn()
        .mockResolvedValueOnce({
          output: "Session paused",
          toolOutput: "",
          lastSeq: 12,
          pendingToolConfirmation: { toolUseId: "call-hitl-1", toolName: "bash" },
        })
        .mockResolvedValueOnce({ output: `HITL_${decision.toUpperCase()}_READY`, toolOutput: "", lastSeq: 20 }),
    };
    const activities = createOmaWorkflowActivities(client as never, {} as never);

    await activities.runAgentStep({
      tenantId: "tenant-1",
      workflowRunId: "wr-1",
      agentId: "agent-1",
      environmentId: "env-1",
      input: { eval_run_id: "eval-1" } as never,
      stepKey: `deepagents-hitl-${decision}:trial-1`,
      attempt: 1,
      prompt: "run controlled command",
      confirmations: [{ tool_name: "bash", result: decision }],
    });

    expect(client.submitToolConfirmation).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: `sess-hitl-${decision}`,
      toolUseId: "call-hitl-1",
      result: decision,
    }));
    expect(client.waitForTurn).toHaveBeenCalledTimes(2);
  });

  it("submits a canonical custom-tool result and waits for the resumed turn", async () => {
    const client = {
      createSession: vi.fn().mockResolvedValue({ id: "sess-custom-action" }),
      linkSession: vi.fn().mockResolvedValue(undefined),
      publishEvalProjection: vi.fn().mockResolvedValue(undefined),
      submitMessage: vi.fn().mockResolvedValue(undefined),
      submitCustomToolResult: vi.fn().mockResolvedValue(undefined),
      waitForTurn: vi.fn()
        .mockResolvedValueOnce({ output: "Session paused", toolOutput: "", lastSeq: 12, pendingCustomToolResult: { customToolUseId: "call-custom-1", toolName: "request_review" } })
        .mockResolvedValueOnce({ output: "CUSTOM_ACTION_READY", toolOutput: "", lastSeq: 20 }),
    };
    const activities = createOmaWorkflowActivities(client as never, {} as never);

    const result = await activities.runAgentStep({
      tenantId: "tenant-1", workflowRunId: "workflow-1", agentId: "agent-1", environmentId: "env-1",
      input: { goal: "controlled" }, stepKey: "custom-action:trial-1", attempt: 1,
      prompt: "request review", customToolResults: [{ tool_name: "request_review", content: '{"decision":"approve"}' }],
    });

    expect(client.submitCustomToolResult).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "sess-custom-action", customToolUseId: "call-custom-1", content: '{"decision":"approve"}',
    }));
    expect(client.waitForTurn).toHaveBeenCalledTimes(2);
    expect(result.output).toBe("Session paused\nCUSTOM_ACTION_READY");
  });
});

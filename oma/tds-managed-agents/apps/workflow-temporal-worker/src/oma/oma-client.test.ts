import { describe, expect, it, vi } from "vitest";

import { OmaClient } from "./oma-client.js";

describe("OmaClient", () => {
  it("uses the Agent supplied by the immutable Workflow execution binding", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "sess-test" }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmaClient({ baseUrl: "http://oma.test", apiKey: "test-key", environmentId: "environment-test", workflowServiceToken: "workflow-secret" });

    await client.createSession({ tenantId: "tenant-test", agentId: "agent-request-fulfillment", idempotencyKey: "request-key", workflowRunId: "wr-test", stepKey: "validator" });

    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
      agent: "agent-request-fulfillment",
      environment_id: "environment-test",
      metadata: { workflow_run_id: "wr-test", workflow_step: "validator" },
    });
    vi.unstubAllGlobals();
  });

  it("accepts OMA's empty 202 acknowledgement when submitting a session event", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new OmaClient({
      baseUrl: "http://oma.test",
      apiKey: "test-key",
      environmentId: "environment-test",
    });

    await expect(client.submitMessage({
      tenantId: "tenant-test",
      sessionId: "sess-test",
      text: "plan",
      eventId: "event-test",
      workflowRunId: "wr-test",
    })).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("sends a durable Ask OMA read request through the worker-only contract", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      session_id: "sess-ask-oma",
      answer: "## What matters\n\nA concise answer.",
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmaClient({ baseUrl: "http://oma.test", apiKey: "test-key", environmentId: "environment-test", workflowServiceToken: "workflow-secret" });

    await expect(client.runAskOmaRead({
      tenantId: "tenant-test",
      workflowRunId: "wr-ask-oma",
      input: {
        goal: "Explain why this configuration is safe.",
        capability: "ask_oma.read",
        intent: "explain",
        resource_refs: [],
      },
    })).resolves.toEqual({ sessionId: "sess-ask-oma", answer: "## What matters\n\nA concise answer." });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://oma.test/v1/internal/ask-oma/read",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "x-api-key": "test-key",
          "x-oma-workflow-service-token": "workflow-secret",
          "idempotency-key": "workflow:wr-ask-oma:ask-oma-read",
        }),
      }),
    );
    vi.unstubAllGlobals();
  });

  it("maps a durable Business Builder draft through the worker-only contract", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      session_id: "sess-builder",
      draft: { name: "Past-due monitor", business_goal: "Monitor overdue balances." },
      attachment_limitations: ["requirements.docx: No embedded images were extracted."],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmaClient({ baseUrl: "http://oma.test", apiKey: "test-key", environmentId: "environment-test", workflowServiceToken: "workflow-secret" });

    await expect(client.runAskOmaRead({
      tenantId: "tenant-test",
      workflowRunId: "wr-builder",
      input: {
        goal: "Build a past-due monitor.",
        capability: "ask_oma.read",
        intent: "explain",
        resource_refs: [{ type: "file", id: "file_private_requirement" }],
        file_extraction: { environment_id: "environment-test", environment_snapshot: {} },
        business_brief: { audience: "Collections" },
      },
    })).resolves.toEqual({
      sessionId: "sess-builder",
      draft: { name: "Past-due monitor", business_goal: "Monitor overdue balances." },
      attachmentLimitations: ["requirements.docx: No embedded images were extracted."],
    });
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).toContain("file_private_requirement");
    vi.unstubAllGlobals();
  });

  it("starts a restricted Agent Package test only through the worker-only contract", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ session_id: "sess-package-test" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const client = new OmaClient({ baseUrl: "http://oma.test", apiKey: "test-key", environmentId: "environment-test", workflowServiceToken: "workflow-secret" });

    await expect(client.runAgentPackageTest({
      tenantId: "tenant-test",
      workflowRunId: "wr-package-test",
      input: { package_id: "pkg-1", agent_id: "agent-1", agent_key: "primary", environment_id: "environment-test", prompt: "Use a safe test." },
    })).resolves.toEqual({ sessionId: "sess-package-test" });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://oma.test/v1/internal/agent-package-tests",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "x-api-key": "test-key",
          "x-oma-workflow-service-token": "workflow-secret",
          "idempotency-key": "workflow:wr-package-test:agent-package-test",
        }),
      }),
    );
    vi.unstubAllGlobals();
  });

  it("returns the canonical pending confirmation and all replayed evidence events", async () => {
    const frames = [
      { type: "agent.tool_use", seq: 10, id: "call-1", name: "bash", evaluated_permission: "ask", input: { command: "printf ok" } },
      { type: "session.requires_action", seq: 11, action_type: "tool_confirmation", tool_use_id: "call-1", tool_name: "bash" },
      { type: "session.status_idle", seq: 12, stop_reason: { type: "requires_action" } },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(frames, { status: 200 })));
    const client = new OmaClient({ baseUrl: "http://oma.test", apiKey: "test-key", environmentId: "environment-test" });

    const result = await client.waitForTurn({
      tenantId: "tenant-test",
      sessionId: "sess-test",
      eventId: "event-test",
      heartbeat: vi.fn(),
    });

    expect(result.pendingToolConfirmation).toEqual({ toolUseId: "call-1", toolName: "bash" });
    expect(result.events.map((event) => event.type)).toEqual(["agent.tool_use", "session.requires_action", "session.status_idle"]);
    expect(result.lastSeq).toBe(12);
    vi.unstubAllGlobals();
  });

  it("waits past an idle action boundary until the same canonical action is resolved", async () => {
    const frames = [
      { type: "user.tool_confirmation", seq: 13, tool_use_id: "call-1", result: "allow" },
      { type: "session.status_running", seq: 14 },
      { type: "agent.message", seq: 15, content: [{ type: "text", text: "resumed" }] },
      { type: "session.status_idle", seq: 16 },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(frames, { status: 200 })));
    const client = new OmaClient({ baseUrl: "http://oma.test", apiKey: "test-key", environmentId: "environment-test" });

    const result = await client.waitForTurn({
      tenantId: "tenant-test",
      sessionId: "sess-test",
      eventId: "event-test",
      initialLastSeq: 12,
      pendingAction: { actionType: "tool_confirmation", toolUseId: "call-1", toolName: "bash" },
      heartbeat: vi.fn(),
    });

    expect(result.output).toBe("resumed");
    expect(result.pendingToolConfirmation).toBeUndefined();
    expect(result.lastSeq).toBe(16);
    vi.unstubAllGlobals();
  });
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV3 } from "ai/test";
import { buildTools } from "../../agent/src/harness/tools";
import { buildTrajectory, type SessionEvent } from "@open-managed-agents/shared";
import { createBetterSqlite3SqlClient } from "@open-managed-agents/sql-client";
import { ensureSchema, SqlEventLog } from "@open-managed-agents/event-log/sql";
import { InProcessEventStreamHub } from "../src/lib/event-stream-hub";
import { NodeHarnessRuntime } from "../src/lib/node-harness-runtime";
import { describe, expect, it, vi } from "vitest";
import { runObservedModelCall } from "../../agent/src/harness/shared/observed-model-call";
import { SummarizeCompactionStrategy } from "../../agent/src/harness/compaction";
import { compactExternalHarnessHistory } from "../../agent/src/harness/shared/external-context-compaction";
import { DeepAgentsModelAdapter } from "../../agent/src/harness/deepagents/model-adapter";
import { createModelRequestObserver } from "../../agent/src/harness/shared/model-request-observer";

describe("runObservedModelCall", () => {
  it("correlates DeepAgents primary adapter success and failure with its Session events and logs", async () => {
    const directory = await mkdtemp(join(tmpdir(), "oma-deepagents-primary-trace-"));
    try {
      const sessionId = "ses_deepagents_primary";
      const sql = await createBetterSqlite3SqlClient(join(directory, "session.sqlite"));
      await ensureSchema(sql);
      const eventLog = new SqlEventLog(sql, sessionId, () => {});
      const runtime = new NodeHarnessRuntime({ sessionId, log: eventLog, hub: new InProcessEventStreamHub(), sandbox: {} as never });
      const logs: Record<string, unknown>[] = [];
      const makeObserver = () => createModelRequestObserver(runtime, "deepagents-model", {
        sessionId, provider: "fixture-provider", log: (_level, fields) => logs.push(fields),
      });
      const successModel = new MockLanguageModelV3({
        modelId: "deepagents-model",
        doGenerate: async () => ({
          content: [{ type: "text", text: "adapter answer" }], finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 2, noCache: 2, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 3, text: 3, reasoning: 0 } },
          warnings: [], response: { id: "provider-response-1", headers: { "request-id": "provider-request-1" } },
        }),
      });
      const success = DeepAgentsModelAdapter.create({ omaModel: successModel, observer: makeObserver() });
      await success.invoke("question");

      const failedModel = new MockLanguageModelV3({
        modelId: "deepagents-model",
        doGenerate: async () => { throw Object.assign(new Error("provider unavailable"), { statusCode: 502, responseHeaders: { "request-id": "provider-request-2" } }); },
      });
      const failed = DeepAgentsModelAdapter.create({ omaModel: failedModel, observer: makeObserver() });
      await expect(failed.invoke("question")).rejects.toThrow("provider unavailable");
      await runtime.flush();

      const events = await eventLog.getEventsAsync();
      const starts = events.filter((event) => event.type === "span.model_request_start");
      const ends = events.filter((event) => event.type === "span.model_request_end");
      expect(starts).toHaveLength(2);
      expect(ends).toHaveLength(2);
      expect(ends[0]).toMatchObject({ model_request_start_id: starts[0]?.id, is_error: false, provider_response_id: "provider-response-1" });
      expect(ends[1]).toMatchObject({ model_request_start_id: starts[1]?.id, is_error: true, provider_http_status: 502, provider_request_id: "provider-request-2" });
      expect(logs).toHaveLength(4);
      expect(logs[0]).toMatchObject({ session_id: sessionId, model_request_id: starts[0]?.id, outcome: "started" });
      expect(logs[1]).toMatchObject({ session_id: sessionId, model_request_id: starts[0]?.id, outcome: "success" });
      expect(logs[2]).toMatchObject({ session_id: sessionId, model_request_id: starts[1]?.id, outcome: "started" });
      expect(logs[3]).toMatchObject({ session_id: sessionId, model_request_id: starts[1]?.id, outcome: "error", provider_request_id: "provider-request-2" });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("pairs a Session helper call with its Trajectory span and structured logs", async () => {
    const events: Record<string, unknown>[] = [];
    const logs: Record<string, unknown>[] = [];
    const now = vi.fn().mockReturnValueOnce(10).mockReturnValueOnce(10).mockReturnValueOnce(35).mockReturnValueOnce(35);
    const result = await runObservedModelCall({
      runtime: { broadcast: (event) => events.push(event as Record<string, unknown>) },
      sessionId: "ses_helper",
      model: { modelId: "claude-sonnet-4-6", provider: "anthropic" },
      operation: "session.helper.compaction.summarize",
      now,
      log: (_level, fields) => logs.push(fields),
      run: async () => ({
        text: "short summary",
        finishReason: "stop",
        usage: { inputTokens: 12, outputTokens: 4, inputTokenDetails: { cacheReadTokens: 3, cacheWriteTokens: 2 } },
        response: { id: "resp_123" },
      }),
    });

    expect(result.text).toBe("short summary");
    expect(events.map((event) => event.type)).toEqual(["span.model_request_start", "span.model_request_end"]);
    expect(events[0]).toMatchObject({ id: expect.any(String), model: "claude-sonnet-4-6" });
    expect(events[1]).toMatchObject({
      model_request_start_id: events[0].id,
      finish_reason: "stop",
      model_usage: { input_tokens: 12, output_tokens: 4, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 },
      provider_response_id: "resp_123",
    });
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ session_id: "ses_helper", model_request_id: events[0].id, operation: "session.helper.compaction.summarize", provider: "anthropic", outcome: "started" });
    expect(logs[1]).toMatchObject({ session_id: "ses_helper", model_request_id: events[0].id, elapsed_ms: 25, outcome: "success" });
    expect(JSON.stringify(logs)).not.toContain("short summary");
  });

  it("closes a failed helper call with a bounded safe Trajectory summary", async () => {
    const events: Record<string, unknown>[] = [];
    const logs: Record<string, unknown>[] = [];
    await expect(runObservedModelCall({
      runtime: { broadcast: (event) => events.push(event as Record<string, unknown>) },
      sessionId: "ses_helper",
      model: { modelId: "custom-model", provider: "custom" },
      operation: "session.helper.web_fetch.summarize",
      log: (_level, fields) => logs.push(fields),
      run: async () => { throw Object.assign(new Error("upstream failed"), { statusCode: 502, responseHeaders: { "request-id": "req_456" }, responseBody: JSON.stringify({ error: { code: "overloaded", message: `Bearer sk-secret-token ${"x".repeat(800)}` } }) }); },
    })).rejects.toThrow("upstream failed");

    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      type: "span.model_request_end",
      model_request_start_id: events[0].id,
      is_error: true,
      provider_http_status: 502,
      provider_request_id: "req_456",
      provider_error_code: "overloaded",
    });
    expect((events[1].error_message as string).length).toBeLessThanOrEqual(500);
    expect(events[1].error_message).not.toContain("sk-secret-token");
    expect(JSON.stringify(logs)).not.toContain("upstream failed");
    expect(JSON.stringify(logs)).not.toContain("Bearer");
  });

  it("keeps timeout and abort outcomes paired with one terminal event", async () => {
    for (const outcome of ["timeout", "abort"] as const) {
      const events: Record<string, unknown>[] = [];
      const controller = new AbortController();
      const promise = runObservedModelCall({
        runtime: { broadcast: (event) => events.push(event as Record<string, unknown>) },
        sessionId: "ses_helper",
        model: { modelId: "custom-model", provider: "custom" },
        operation: "session.helper.test",
        signal: controller.signal,
        log: () => {},
        run: () => new Promise((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
        }),
      });
      controller.abort(outcome === "timeout" ? Object.assign(new Error("request timed out"), { name: "TimeoutError" }) : new Error("cancelled"));
      await expect(promise).rejects.toBeDefined();
      expect(events).toHaveLength(2);
      expect(events[0]?.type).toBe("span.model_request_start");
      expect(events[1]?.type).toBe("span.model_request_end");
      expect(events[1]?.model_request_start_id).toBe(events[0]?.id);
      expect(events[1]?.finish_reason).toBe(outcome === "timeout" ? "error" : "aborted");
    }
  });

  it("persists compaction helper spans into the Session Trajectory JSON", async () => {
    const directory = await mkdtemp(join(tmpdir(), "oma-helper-trace-"));
    try {
      const sessionId = "ses_compaction_trace";
      const sql = await createBetterSqlite3SqlClient(join(directory, "session.sqlite"));
      await ensureSchema(sql);
      const eventLog = new SqlEventLog(sql, sessionId, () => {});
      const runtime = new NodeHarnessRuntime({
        sessionId, log: eventLog, hub: new InProcessEventStreamHub(), sandbox: {} as never,
      });
      const model = new MockLanguageModelV3({
        modelId: "helper-model",
        doGenerate: async () => ({
          content: [{ type: "text", text: "persisted summary" }],
          finishReason: { unified: "stop", raw: "stop" },
          usage: {
            inputTokens: { total: 16, noCache: 14, cacheRead: 2, cacheWrite: 0 },
            outputTokens: { total: 5, text: 5, reasoning: 0 },
          },
          warnings: [],
        }),
      });
      const sourceEvents: SessionEvent[] = [
        { type: "user.message", content: [{ type: "text", text: "first question" }] },
        { type: "agent.message", content: [{ type: "text", text: "first answer" }] },
        { type: "user.message", content: [{ type: "text", text: "follow-up" }] },
        { type: "agent.message", content: [{ type: "text", text: "follow-up answer" }] },
      ];
      await new SummarizeCompactionStrategy().compact(sourceEvents, {
        model, contextWindowTokens: 100_000, systemPrompt: "system", tools: {},
        applyCacheStrategy: (system, tools, messages) => ({ system, tools, messages }),
        runtime,
        sessionId,
      });
      await runtime.flush();

      const trajectory = await buildTrajectory({
        id: sessionId, agent_id: "agent-1", environment_id: "env-1", title: "trace", status: "running",
        created_at: "2026-11-19T12:00:00.000Z",
        agent_snapshot: { id: "agent-1", name: "Agent", model: "helper-model", system: "system", version: 1, created_at: "2026-11-19T12:00:00.000Z" },
        environment_snapshot: { id: "env-1", name: "Environment", config: { type: "local" }, created_at: "2026-11-19T12:00:00.000Z" },
      }, {
        fetchAllEvents: () => eventLog.getEventsAsync(),
        fetchFullStatus: async () => null,
      });
      const start = trajectory.events.find((event) => event.type === "span.model_request_start");
      const end = trajectory.events.find((event) => event.type === "span.model_request_end");
      expect(start).toBeDefined();
      expect(end).toMatchObject({ model_request_start_id: start?.id, model_usage: { input_tokens: 16, output_tokens: 5 } });
      expect(trajectory.session_id).toBe(sessionId);
      expect(trajectory.events).toContainEqual(expect.objectContaining({ type: "span.compaction_summarize_start" }));
      expect(JSON.stringify(trajectory)).not.toContain("first question");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("pairs the shared DeepAgents and Strands external compaction path", async () => {
    const events: Record<string, unknown>[] = [];
    const model = new MockLanguageModelV3({
      modelId: "external-helper-model",
      doGenerate: async () => ({
        content: [{ type: "text", text: "external history summary" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 24, noCache: 24, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
        warnings: [],
      }),
    });
    const sourceEvents: SessionEvent[] = [
      ...Array.from({ length: 4 }, (_, index) => ({
        type: index % 2 === 0 ? "user.message" as const : "agent.message" as const,
        content: [{ type: "text" as const, text: `${index}: ${"context ".repeat(1800)}` }],
      })),
    ];
    await compactExternalHarnessHistory({
      agent: { id: "agent-1", name: "Agent", model: "external-helper-model", system: "", version: 1, created_at: "2026-11-19T12:00:00Z", metadata: { context_window_tokens: 2000, compaction_trigger_fraction: 0.5 } },
      session_id: "ses_external_compaction",
      runtime: { history: { getEvents: () => sourceEvents } as never, broadcast: (event) => events.push(event as Record<string, unknown>) } as never,
      model,
      systemPrompt: "system",
      tools: {},
    });
    const start = events.find((event) => event.type === "span.model_request_start");
    const end = events.find((event) => event.type === "span.model_request_end");
    expect(end).toMatchObject({ model_request_start_id: start?.id, model_usage: { input_tokens: 24, output_tokens: 5 } });
    expect(events).toContainEqual(expect.objectContaining({ type: "agent.thread_context_compacted", source: "oma_external" }));
  });

  it("retains web_fetch auxiliary attribution while redacting helper failure evidence", async () => {
    const events: Record<string, unknown>[] = [];
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("page", {
      status: 200, headers: { "content-type": "text/html" },
    })));
    try {
      const model = new MockLanguageModelV3({
        modelId: "summary-model",
        doGenerate: async () => { throw Object.assign(new Error("provider error"), {
          statusCode: 503,
          responseHeaders: { "request-id": "req_aux_1" },
          responseBody: JSON.stringify({ error: { code: "overloaded", message: "Authorization: Bearer sk-secret-token" } }),
        }); },
      });
      const tools = await buildTools({
        id: "agent-1", name: "Agent", model: "main-model", system: "", version: 1, created_at: "2026-11-19T12:00:00Z",
        tools: [{ type: "agent_toolset_20260401" }],
      }, {
        exec: async () => "exit=0\n",
        writeFile: async () => {},
      } as never, {
        sessionId: "ses_web_fetch",
        toMarkdown: async () => ({ format: "markdown", data: "x".repeat(6000) }),
        auxModel: model,
        auxModelInfo: { model_id: "summary-model" },
        broadcastEvent: (event) => events.push(event as Record<string, unknown>),
      });

      const output = await tools.web_fetch.execute({ url: "https://example.test/page" }, { toolCallId: "call_1", messages: [] });
      expect(String(output)).toContain("summary_failed");
      expect(events).toContainEqual(expect.objectContaining({ type: "span.model_request_start" }));
      expect(events).toContainEqual(expect.objectContaining({
        type: "span.model_request_end", provider_http_status: 503, provider_request_id: "req_aux_1",
        provider_error_code: "overloaded", is_error: true,
      }));
      expect(events).toContainEqual(expect.objectContaining({ type: "aux.model_call", task: "web_summarize", status: "failed" }));
      expect(JSON.stringify(events)).not.toContain("sk-secret-token");
    } finally {
      vi.stubGlobal("fetch", originalFetch);
    }
  });
});

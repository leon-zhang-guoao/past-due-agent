import { describe, expect, it, vi } from "vitest";
import { APICallError } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import type { LanguageModel, ModelMessage } from "ai";
import type { SessionEvent } from "@open-managed-agents/shared";
import { describeHarnessFailure } from "@open-managed-agents/shared";
import { DefaultHarness } from "@open-managed-agents/agent/harness/default-loop";
import { resolveModel } from "@open-managed-agents/agent/harness/provider";
import { eventsToMessages, eventsToMessagesAsync, InMemoryHistory } from "@open-managed-agents/agent/runtime/history";

const call = (id: string): SessionEvent => ({ type: "agent.mcp_tool_use", id, mcp_server_name: "test", name: "mcp__test__lookup", input: { id } } as SessionEvent);
const result = (id: string): SessionEvent => ({ type: "agent.mcp_tool_result", mcp_tool_use_id: id, content: `result-${id}` } as SessionEvent);
const start = (): SessionEvent => ({ type: "span.model_request_start", id: "step-1", model: "mock" } as SessionEvent);
const end = (): SessionEvent => ({ type: "span.model_request_end", model_request_start_id: "step-1", model: "mock" } as SessionEvent);
const interleaved = () => [call("A"), call("B"), result("A"), call("C"), result("B"), result("C")];
function ids(messages: ModelMessage[]) {
  return messages.map((m) => ({ role: m.role, ids: Array.isArray(m.content) ? m.content.filter((p) => p.type === "tool-call" || p.type === "tool-result").map((p) => p.toolCallId) : [] }));
}
const grouped = [{ role: "assistant", ids: ["A", "B", "C"] }, { role: "tool", ids: ["A", "B", "C"] }];

// A resolver forces the genuine async builder; without one it delegates to sync.
const projections = [
  { name: "sync", project: async (events: SessionEvent[]) => eventsToMessages(events) },
  { name: "async", project: (events: SessionEvent[]) => eventsToMessagesAsync(events, async () => null) },
];
for (const { name, project } of projections) {
  describe(`${name} tool history`, () => {
    it("repairs the six-event legacy interleaving without losing results", async () => {
      expect(ids(await project(interleaved()))).toEqual(grouped);
    });
    it("groups the entire explicit step and preserves assistant part order and result completion order", async () => {
      const text = { type: "agent.message", content: [{ type: "text", text: "explanation" }] } as SessionEvent;
      const events = [start(), call("A"), result("A"), text, call("B"), result("B"), end()];
      const messages = await project(events);
      expect(ids(messages)).toEqual([{ role: "assistant", ids: ["A", "B"] }, { role: "tool", ids: ["A", "B"] }]);
      expect(messages[0].content).toEqual([
        expect.objectContaining({ type: "tool-call", toolCallId: "A", toolName: "mcp__test__lookup" }),
        { type: "text", text: "explanation" },
        expect.objectContaining({ type: "tool-call", toolCallId: "B" }),
      ]);
    });
    it("keeps already valid serial steps byte-identical when new messages are appended", async () => {
      const events = [start(), call("A"), result("A"), end(), start(), call("B"), result("B"), end()];
      const before = await project(events);
      expect(ids(before)).toEqual([{ role: "assistant", ids: ["A"] }, { role: "tool", ids: ["A"] }, { role: "assistant", ids: ["B"] }, { role: "tool", ids: ["B"] }]);
      const after = await project([...events, { type: "user.message", content: [{ type: "text", text: "next" }] } as SessionEvent]);
      expect(JSON.stringify(after.slice(0, before.length))).toBe(JSON.stringify(before));
    });
    it("does not group tools across user, interrupt, or compaction boundaries", async () => {
      for (const boundary of [
        { type: "user.message", content: [{ type: "text", text: "next" }] },
        { type: "user.interrupt" },
        { type: "agent.thread_context_compacted" },
      ] as SessionEvent[]) {
        const messages = await project([call("A"), call("B"), result("A"), boundary, call("C"), result("C"), result("B")]);
        const assistants = messages.filter((m) => m.role === "assistant");
        expect(assistants).toHaveLength(2);
      }
    });
    it("preserves out-of-order result completion and leaves the input event log unchanged", async () => {
      const events = [start(), call("A"), result("A"), call("B"), call("C"), result("C"), result("B"), end()];
      const original = JSON.stringify(events);
      const messages = await project(events);
      expect(ids(messages)).toEqual([
        { role: "assistant", ids: ["A", "B", "C"] },
        { role: "tool", ids: ["A", "C", "B"] },
      ]);
      expect(JSON.stringify(events)).toBe(original);
    });
    it("repairs legacy tools after a real compaction summary without crossing the summary", async () => {
      const compacted = { type: "agent.thread_context_compacted", summary: [{ type: "text", text: "prior context" }] } as SessionEvent;
      const messages = await project([compacted, start(), ...interleaved(), end()]);
      expect(messages[0]).toMatchObject({ role: "user", content: [{ type: "text", text: expect.stringContaining("prior context") }] });
      expect(ids(messages.slice(1))).toEqual(grouped);
    });
    it("retains the previous bytes for valid legacy wrapper history", async () => {
      const legacy = { ...call("A"), name: "lookup" } as SessionEvent;
      expect(await project([legacy, result("A")])).toEqual([
        { role: "assistant", content: [{ type: "tool-call", toolCallId: "A", toolName: "mcp_test_call", input: { id: "A" } }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "A", toolName: "mcp_test_call", output: { type: "text", value: "result-A" } }] },
      ]);
    });
    it("keeps legacy wrapper tool names for old events", async () => {
      const legacy = { ...call("A"), name: "lookup" } as SessionEvent;
      const messages = await project([legacy, result("A")]);
      expect((messages[0].content as any)[0].toolName).toBe("mcp_test_call");
    });
  });
}

function context(model: LanguageModel) {
  const history = new InMemoryHistory();
  const userMessage = { type: "user.message", content: [{ type: "text", text: "hello" }] } as const;
  history.append(userMessage as unknown as SessionEvent);
  const emitted: SessionEvent[] = [];
  const runtime = {
    history, sandbox: {}, broadcast: (event: SessionEvent) => { emitted.push(event); history.append(event); },
    broadcastStreamStart: vi.fn(), broadcastChunk: vi.fn(), broadcastStreamEnd: vi.fn(),
    broadcastThinkingStart: vi.fn(), broadcastThinkingChunk: vi.fn(), broadcastThinkingEnd: vi.fn(),
    broadcastToolInputStart: vi.fn(), broadcastToolInputChunk: vi.fn(), broadcastToolInputEnd: vi.fn(),
    reportUsage: vi.fn(),
  };
  return { emitted, ctx: { agent: { id: "test", model: "mock", metadata: { compaction_enabled: false } }, userMessage, model, tools: {}, systemPrompt: "test", env: {}, runtime } as any };
}

it.each([400, 429, 503])("preserves provider HTTP %i instead of NoOutputGeneratedError", async (statusCode) => {
  const upstream = new APICallError({ message: statusCode === 400 ? "tool call result missing" : "upstream rejected request", url: "https://test.invalid", requestBodyValues: {}, statusCode, isRetryable: statusCode !== 400 });
  const { ctx, emitted } = context(new MockLanguageModelV3({ doStream: async () => { throw upstream; } }));
  vi.useFakeTimers();
  let failure: unknown;
  try {
    const running = new DefaultHarness().run(ctx).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    failure = await running;
  } finally {
    vi.useRealTimers();
  }
  expect((failure as Error).message).toContain(upstream.message);
  expect(describeHarnessFailure(failure).type).toBe(statusCode === 400 ? "model_failed" : statusCode === 429 ? "rate_limited" : "infrastructure_failed");
  expect(describeHarnessFailure(failure).retryable).toBe(statusCode !== 400);
  expect(emitted).toContainEqual(expect.objectContaining({ type: "span.model_request_end", is_error: true, error_message: expect.stringContaining(upstream.message) }));
});

it("closes a Responses SSE limit as one failed model step", async () => {
  const model = resolveModel("fixture", "test", "https://test.invalid/v1", "oai-responses-compatible");
  const { ctx, emitted } = context(model);
  const error = { type: "too_many_requests", code: "rate_limit_exceeded", message: "Token budget exhausted.", param: null };
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(
    `data: ${JSON.stringify({ type: "error", sequence_number: 2, error })}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  ));
  try {
    const failure = await new DefaultHarness().run(ctx).catch((error: unknown) => error);
    expect(describeHarnessFailure(failure)).toMatchObject({ type: "rate_limited", retryable: true });
    expect(emitted.filter((event) => event.type === "span.model_request_end")).toEqual([
      expect.objectContaining({ is_error: true, error_message: "rate_limit_exceeded: Token budget exhausted." }),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});

it("persists the same tool transaction sent by the SDK and preserves that prompt prefix on the next turn", async () => {
  let firstToolFinished!: () => void;
  const firstDone = new Promise<void>((resolve) => { firstToolFinished = resolve; });
  const prompts: any[] = [];
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const model = new MockLanguageModelV3({
    doStream: async (options) => {
      prompts.push(options.prompt);
      const first = prompts.length === 1;
      return {
        stream: new ReadableStream({
          async start(controller) {
            const emitCall = (id: string) => controller.enqueue({ type: "tool-call", toolCallId: id, toolName: "mcp__test__lookup", input: JSON.stringify({ id }) });
            if (first) {
              emitCall("A"); emitCall("B");
              await firstDone;
              // The remote stream is still producing call C while A has
              // already completed. This is the production interleaving.
              await new Promise((resolve) => setTimeout(resolve, 0));
              emitCall("C");
            } else {
              controller.enqueue({ type: "text-start", id: "text" });
              controller.enqueue({ type: "text-delta", id: "text", delta: "done" });
              controller.enqueue({ type: "text-end", id: "text" });
            }
            controller.enqueue({ type: "finish", finishReason: { unified: first ? "tool-calls" : "stop", raw: first ? "tool_calls" : "stop" }, usage });
            controller.close();
          },
        }),
      };
    },
  });
  const { ctx, emitted } = context(model);
  const { jsonSchema } = await import("ai");
  ctx.tools = {
    mcp__test__lookup: {
      inputSchema: jsonSchema({ type: "object", properties: { id: { type: "string" } }, required: ["id"] }),
      execute: async ({ id }: { id: string }) => {
        if (id === "A") firstToolFinished();
        return `result-${id}`;
      },
    },
  };
  await new DefaultHarness().run(ctx);
  expect(prompts).toHaveLength(2);
  const persisted = emitted.filter((event) => event.type === "agent.mcp_tool_use" || event.type === "agent.mcp_tool_result");
  expect(persisted.map((event) => event.type)).toEqual([
    "agent.mcp_tool_use", "agent.mcp_tool_use", "agent.mcp_tool_use",
    "agent.mcp_tool_result", "agent.mcp_tool_result", "agent.mcp_tool_result",
  ]);
  const messages = await eventsToMessagesAsync(persisted, async () => null);
  expect(JSON.parse(JSON.stringify(messages))).toEqual(JSON.parse(JSON.stringify(prompts[1].slice(2))));
  const previousPrompt = JSON.stringify(prompts[1]);
  const nextMessage = { type: "user.message", content: [{ type: "text", text: "next" }] } as SessionEvent;
  ctx.runtime.history.append(nextMessage);
  ctx.userMessage = nextMessage;
  await new DefaultHarness().run(ctx);
  expect(JSON.stringify(prompts[2].slice(0, prompts[1].length))).toBe(previousPrompt);
});

it("honors an explicit SDK non-retryable flag after provider error classification", async () => {
  const upstream = new APICallError({ message: "service rejected retry", url: "https://test.invalid", requestBodyValues: {}, statusCode: 503, isRetryable: false });
  const { ctx } = context(new MockLanguageModelV3({ doStream: async () => { throw upstream; } }));
  const failure = await new DefaultHarness().run(ctx).catch((error: unknown) => error);
  expect(describeHarnessFailure(failure)).toMatchObject({ message: upstream.message, retryable: false });
});

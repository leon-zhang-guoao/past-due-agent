import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { APICallError } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { describeHarnessFailure } from "@open-managed-agents/shared";
import type { AgentConfig, SessionEvent, UserMessageEvent } from "@open-managed-agents/shared";
import { ensureSchema, SqlEventLog } from "@open-managed-agents/event-log/sql";
import { createBetterSqlite3SqlClient } from "@open-managed-agents/sql-client";
import { LocalSubprocessSandbox } from "@open-managed-agents/sandbox/adapters/local-subprocess";
import { buildTools } from "@open-managed-agents/agent/harness/tools";
import { resolveModel } from "@open-managed-agents/agent/harness/provider";
import { readModelStream } from "../../agent/src/harness/shared/model-stream-retry";
import { resolveDefaultContextBudget } from "../../agent/src/harness/default-context-budget";
import { resolveModelCapabilities } from "../../agent/src/harness/shared/model-capabilities";
import { knownExternalContextWindowTokens } from "../../agent/src/harness/shared/external-context-compaction";
import { StrandsHistoryAdapter } from "../../agent/src/harness/strands/history-adapter";
import { StrandsModelAdapter } from "../../agent/src/harness/strands/model-adapter";
import { expect, it, vi } from "vitest";
import { buildNodeHarness } from "../src/lib/node-harness-factory";
import { NodeHarnessRuntime } from "../src/lib/node-harness-runtime";
import { NodeThreadExecutor } from "../src/lib/node-thread-executor";
import { InProcessEventStreamHub } from "../src/lib/event-stream-hub";

type LanguageModelV3CallOptions = Parameters<MockLanguageModelV3["doStream"]>[0];
type LanguageModelV3StreamPart = Awaited<ReturnType<MockLanguageModelV3["doStream"]>>["stream"] extends ReadableStream<infer Part> ? Part : never;

const agent: AgentConfig = {
  id: "agent-report", name: "Report", model: "fixture", system: "Create an exact report.",
  harness: "strands", version: 1, created_at: "2026-01-01T00:00:00Z",
  tools: [{ type: "agent_toolset_20260401" }],
  mcp_servers: [{ type: "http", name: "rows", url: "https://fixture.invalid/mcp" }],
  metadata: { context_input_tokens: 12_000 },
};

const userMessage: UserMessageEvent = { type: "user.message", content: [{ type: "text", text: "Extract the audited value and write report.txt." }] };

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

it("resolves GPT-5.6 Luna to its model capability budget instead of the unknown-model fallback", () => {
  const capabilities = resolveModelCapabilities("gpt-5.6-luna");
  expect(capabilities).toMatchObject({
    contextWindowTokens: 1_050_000,
    maxInputTokens: 922_000,
    maxOutputTokens: 128_000,
  });
  const budget = resolveDefaultContextBudget(
    {},
    knownExternalContextWindowTokens("gpt-5.6-luna"),
    capabilities,
  );
  expect(budget).toMatchObject({
    input: 922_000,
    output: 32_000,
    source: "model_capability_registry",
  });
  expect(29_375).toBeLessThan(budget.input);
});

it("resolves Gemini 3.8 Flash using its published context and output limits", () => {
  const capabilities = resolveModelCapabilities("gemini-3.8-flash");
  expect(capabilities).toMatchObject({
    contextWindowTokens: 1_048_576,
    maxInputTokens: 983_040,
    maxOutputTokens: 65_536,
    recommendedOutputTokens: 32_000,
  });
  expect(knownExternalContextWindowTokens("gemini-3.8-flash")).toBe(1_048_576);
  const budget = resolveDefaultContextBudget(
    {},
    knownExternalContextWindowTokens("gemini-3.8-flash"),
    capabilities,
  );
  expect(budget).toMatchObject({
    input: 983_040,
    output: 32_000,
    source: "model_capability_registry",
  });
});

function harnessModel(
  respond: (options: LanguageModelV3CallOptions, step: number) => LanguageModelV3StreamPart[],
  summarize?: (options: LanguageModelV3CallOptions) => string,
  modelId = "gpt-6-luna",
) {
  const requests: LanguageModelV3CallOptions[] = [];
  const summaries: LanguageModelV3CallOptions[] = [];
  const model = new MockLanguageModelV3({
    modelId,
    doGenerate: async (options) => {
      summaries.push(options);
      return {
        content: [{ type: "text", text: summarize?.(options) ?? "" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage, warnings: [],
      };
    },
    doStream: async (options) => {
      requests.push(options);
      const parts = respond(options, requests.length);
      const unified = parts.some((part) => part.type === "tool-call") ? "tool-calls" : "stop";
      return { stream: new ReadableStream<LanguageModelV3StreamPart>({ start(stream) {
        for (const part of parts) {
          if (part.type === "tool-call") {
            stream.enqueue({ type: "tool-input-start", id: part.toolCallId, toolName: part.toolName });
            stream.enqueue({ type: "tool-input-delta", id: part.toolCallId, delta: part.input });
            stream.enqueue({ type: "tool-input-end", id: part.toolCallId });
          }
          stream.enqueue(part);
        }
        stream.enqueue({ type: "finish", finishReason: { unified, raw: unified }, usage: { ...usage, inputTokens: { total: Math.ceil(Buffer.byteLength(JSON.stringify(options)) / 4), noCache: undefined, cacheRead: undefined, cacheWrite: undefined } } });
        stream.close();
      } }) };
    },
  });
  return { requests, summaries, model };
}

function toolCall(toolCallId: string, toolName: string, input: Record<string, unknown> = {}): LanguageModelV3StreamPart {
  return { type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) };
}

async function sessionFixture(text: string, body: (fixture: Awaited<ReturnType<typeof openFixture>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "oma-large-result-"));
  try {
    await body(await openFixture(root, text));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function openFixture(root: string, result: string) {
  const sql = await createBetterSqlite3SqlClient(join(root, "session.sqlite"));
  await ensureSchema(sql);
  const log = new SqlEventLog(sql, "session-report", () => {});
  const hub = new InProcessEventStreamHub();
  const events: SessionEvent[] = [];
  hub.setPublishObserver((_sessionId, event) => { events.push(event); });
  const sandbox = new LocalSubprocessSandbox({ workdir: root });
  const runtime = new NodeHarnessRuntime({ sessionId: "session-report", log, hub, sandbox });
  await log.appendAsync(userMessage);
  await runtime.refreshHistory();
  const tools = await buildTools(agent, sandbox, {
    sessionId: "session-report",
    tenantId: "tenant-report",
    mcpBinding: { fetch: async (request) => {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = await request.json() as { id?: number; method: string; params?: { protocolVersion?: string } };
      if (message.id === undefined) return new Response(null, { status: 202 });
      const results = {
        initialize: { protocolVersion: message.params?.protocolVersion, serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} } },
        "tools/list": { tools: [{ name: "lookup", inputSchema: { type: "object" } }] },
        "tools/call": { content: [{ type: "text", text: result }] },
      };
      return Response.json({ jsonrpc: "2.0", id: message.id, result: results[message.method as keyof typeof results] });
    } },
  });
  return { root, log, sql, events, runtime, tools, sandbox };
}

function requestText(options: LanguageModelV3CallOptions, id: string): string {
  for (const message of options.prompt) {
    if (message.role !== "tool") continue;
    const result = message.content.find((part) => part.type === "tool-result" && part.toolCallId === id);
    if (result?.type === "tool-result" && result.output.type === "text") return result.output.value;
  }
  return "";
}

const finalText = (text: string): LanguageModelV3StreamPart[] => [
  { type: "text-start", id: "final" },
  { type: "text-delta", id: "final", delta: text },
  { type: "text-end", id: "final" },
];

it.each([
  { code: "server_error", type: "harness_turn_failed" },
  { code: "context_length_exceeded", type: "harness_turn_failed" },
  { code: "rate_limit_exceeded", type: "rate_limited" },
])(
  "preserves the Responses stream error code $code in Strands diagnostics",
  async ({ code, type }) => {
    const message = code === "rate_limit_exceeded"
      ? "Quota reached" : "Untrusted provider message echoes sensitive fixture data.";
    const frames = [
      { type: "response.created", response: { id: "resp_fixture", created_at: 1, model: "gpt-6-luna" } },
      { type: "error", sequence_number: 1, error: {
        type: "provider_error", code, message,
      } },
    ];
    const fetcher = vi.fn(async () => new Response(
      frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    ));
    vi.stubGlobal("fetch", fetcher);
    try {
      await sessionFixture("", async ({ runtime, tools, log }) => {
        const model = resolveModel("gpt-6-luna", "fixture", "https://model.invalid/v1", "oai-responses-compatible");
        const result = await buildNodeHarness(agent).run({
          agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {},
        }).then(() => undefined, describeHarnessFailure);
        await runtime.flush();
        expect(result?.type).toBe(type);
        expect(result?.message).toContain(code);
        expect(result?.message).not.toContain("sensitive fixture data");
        expect(await log.getEventsAsync()).toContainEqual(expect.objectContaining({
          type: "span.model_request_end", is_error: true, error_message: expect.stringContaining(code),
        }));
        expect(fetcher).toHaveBeenCalledTimes(1);
      });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("retries a timed-out Strands model step with the same tool result and does not rerun the tool", async () => {
  vi.stubEnv("OMA_STRANDS_FIRST_OUTPUT_TIMEOUT_MS", "180000");
  try {
    await sessionFixture("already executed", async ({ runtime, tools, events }) => {
      const model = harnessModel((options, step) => {
        if (step === 1) return [toolCall("lookup", "mcp__rows__lookup")];
        expect(requestText(options, "lookup")).toContain("already executed");
        if (step === 2) return [{ type: "error", error: new DOMException("Provider timeout", "TimeoutError") }];
        return finalText("Completed after retry.");
      });
      await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model: model.model, systemPrompt: agent.system, env: {} });
      await runtime.flush();
      expect(model.requests).toHaveLength(3);
      expect(model.requests[2]?.prompt).toEqual(model.requests[1]?.prompt);
      expect(events.filter((event) => event.type === "agent.mcp_tool_use")).toHaveLength(1);
      const starts = events.filter((event) => event.type === "span.model_request_start");
      expect(starts).toHaveLength(3);
      expect(events.filter((event) => event.type === "span.model_first_token").map((event) => event.model_request_start_id))
        .toEqual([starts[0]?.id, starts[2]?.id]);
      expect(events).toContainEqual(expect.objectContaining({
        type: "span.model_request_end", model_request_start_id: starts[1]?.id, is_error: true,
      }));
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each(["text", "tool input"] as const)("does not retry a timeout after Strands receives %s", async (output) => {
  vi.stubEnv("OMA_STRANDS_FIRST_OUTPUT_TIMEOUT_MS", "180000");
  try {
    await sessionFixture("", async ({ runtime, tools, events }) => {
      const model = harnessModel(() => {
        const parts: LanguageModelV3StreamPart[] = output === "text" ? finalText("partial")
          : output === "reasoning" ? [
            { type: "reasoning-start", id: "reason" },
            { type: "reasoning-delta", id: "reason", delta: "partial" },
          ] : [{ type: "tool-input-start", id: "lookup", toolName: "mcp__rows__lookup" }];
        return [...parts, { type: "error", error: new DOMException("Provider timeout", "TimeoutError") }];
      });
      await expect(buildNodeHarness(agent).run({
        agent, userMessage, runtime, tools, model: model.model, systemPrompt: agent.system, env: {},
      })).rejects.toThrow("Provider timeout");
      await runtime.flush();
      expect(model.requests).toHaveLength(1);
      expect(events.filter((event) => event.type === "span.model_first_token")).toHaveLength(1);
      expect(events.filter((event) => event.type === "agent.mcp_tool_use")).toHaveLength(0);
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("retries a timeout after reasoning without publishing text or starting a tool", async () => {
  vi.stubEnv("OMA_STRANDS_FIRST_OUTPUT_TIMEOUT_MS", "180000");
  try {
    await sessionFixture("", async ({ runtime, tools, events }) => {
      const model = harnessModel((_options, step) => step === 1 ? [
        { type: "reasoning-start", id: "reason" },
        { type: "reasoning-delta", id: "reason", delta: "thinking" },
        { type: "error", error: new DOMException("Provider timeout", "TimeoutError") },
      ] : finalText("Recovered."));
      await buildNodeHarness(agent).run({
        agent, userMessage, runtime, tools, model: model.model, systemPrompt: agent.system, env: {},
      });
      await runtime.flush();
      expect(model.requests).toHaveLength(2);
      expect(events.filter((event) => event.type === "span.model_first_token")).toHaveLength(2);
      expect(events.filter((event) => event.type === "agent.message")).toHaveLength(1);
      expect(events.filter((event) => event.type === "agent.mcp_tool_use")).toHaveLength(0);
      expect(events.filter((event) => event.type === "span.model_request_end").map((event) => event.is_error))
        .toEqual([true, false]);
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each([false, true])("cancels a stalled first attempt and respects user cancellation during backoff (%s)", async (cancel) => {
  vi.useFakeTimers();
  const parent = new AbortController();
  const seen: (AbortSignal | undefined)[] = [];
  try {
    const stream = readModelStream((signal) => {
      seen.push(signal);
      return {
        fullStream: (async function* () {
          if (seen.length === 1) {
            await new Promise<void>((_resolve, reject) => {
              signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          }
          yield { type: "output" };
        })(),
        steps: Promise.resolve("done"),
      };
    }, {
      signal: parent.signal,
      hasOutput: (part) => part.type === "output",
      retry: { firstOutputMs: 100, totalMs: 300, backoffMs: 20 },
    });
    const result = stream.next();
    const assertion = cancel
      ? expect(result).rejects.toThrow("User interrupted")
      : expect(result).resolves.toMatchObject({ value: { type: "output" } });
    await vi.advanceTimersByTimeAsync(100);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.reason).toMatchObject({ name: "TimeoutError" });
    if (cancel) parent.abort(new DOMException("User interrupted", "AbortError"));
    await vi.advanceTimersByTimeAsync(20);
    await assertion;
    expect(seen).toHaveLength(cancel ? 1 : 2);
    await stream.return("done");
    if (!cancel) expect(seen[1]?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("bounds a stalled replacement by the original model request deadline", async () => {
  vi.useFakeTimers();
  const seen: (AbortSignal | undefined)[] = [];
  try {
    const stream = readModelStream((signal) => {
      seen.push(signal);
      return {
        fullStream: (async function* () {
          yield await new Promise<{ type: string }>((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        })(),
        steps: Promise.resolve([]),
      };
    }, {
      hasOutput: () => false,
      retry: { firstOutputMs: 100, totalMs: 300, backoffMs: 20 },
    });
    const assertion = expect(stream.next()).rejects.toThrow("Model request exceeded its total timeout");
    await vi.advanceTimersByTimeAsync(120);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(180);
    await assertion;
    expect(seen).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["read", "steps"] as const)("ends a model step at the deadline when %s ignores abort", async (phase) => {
  vi.useFakeTimers();
  const observer = { start: vi.fn(), firstToken: vi.fn(), end: vi.fn(), error: vi.fn(), abort: vi.fn() };
  const pending = new Promise<never>(() => {});
  const open = vi.fn((_signal?: AbortSignal) => ({
    fullStream: (async function* () {
      if (phase === "read") await pending;
      else yield { type: "finish" };
    })(),
    steps: pending,
  }));
  try {
    const stream = readModelStream(open, {
      observer, hasOutput: () => false,
      retry: { firstOutputMs: 100, totalMs: 300, backoffMs: 20 },
    });
    const consume = async () => {
      for await (const part of stream) void part;
    };
    const outcome = vi.fn();
    const result = consume().then(() => outcome("completed"), (error: unknown) => outcome(error));
    await vi.advanceTimersByTimeAsync(120);
    expect(open).toHaveBeenCalledOnce();
    expect(outcome).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(180);
    expect(outcome).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name: "TimeoutError",
      message: "Model request exceeded its total timeout",
    }));
    expect(open).toHaveBeenCalledOnce();
    expect(observer.error).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await result;
  } finally {
    vi.useRealTimers();
  }
});

it.each([false, true])("waits for old iterator cleanup before retrying (cleanup stalls: %s)", async (stalledCleanup) => {
  vi.useFakeTimers();
  let releaseCleanup!: () => void;
  const cleanup = new Promise<IteratorResult<{ type: string }>>((resolve) => {
    releaseCleanup = () => resolve({ done: true, value: undefined });
  });
  const open = vi.fn((_signal?: AbortSignal) => ({
    fullStream: {
      [Symbol.asyncIterator]() {
        return open.mock.calls.length === 1 ? {
          next: async () => { throw new DOMException("Fixture timeout", "TimeoutError"); },
          return: () => cleanup,
        } : (async function* () { yield { type: "output" }; })();
      },
    },
    steps: Promise.resolve("done"),
  }));
  try {
    const stream = readModelStream(open, {
      hasOutput: (part) => part.type === "output",
      retry: { firstOutputMs: 100, totalMs: 300, backoffMs: 20 },
    });
    const result = stream.next().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(120);
    expect(open).toHaveBeenCalledOnce();
    if (!stalledCleanup) releaseCleanup();
    await vi.advanceTimersByTimeAsync(180);
    if (stalledCleanup) {
      expect(await result).toMatchObject({ message: "Model request exceeded its total timeout" });
      expect(open).toHaveBeenCalledOnce();
    } else {
      expect(await result).toMatchObject({ value: { type: "output" } });
      expect(open).toHaveBeenCalledTimes(2);
    }
    await stream.return("done");
  } finally {
    releaseCleanup();
    vi.useRealTimers();
  }
});

it.each(["stall", "504", "repeated 504"] as const)("bounds a pre-output Responses %s retry over HTTP", async (failure) => {
  const requests: Array<{ path: string | undefined; body: string }> = [];
  let firstClosed = false;
  let firstClosedWhenRetried = false;
  const events = [
    { type: "response.created", response: { id: "resp_fixture", created_at: 1, model: "fixture" } },
    { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_fixture" } },
    { type: "response.output_text.delta", item_id: "msg_fixture", delta: "Recovered." },
    { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } },
  ];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ path: request.url, body: Buffer.concat(chunks).toString() });
    if (requests.length === 2) firstClosedWhenRetried = firstClosed;
    if (failure === "repeated 504" || (requests.length === 1 && failure === "504")) {
      response.writeHead(504, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Fixture upstream timeout", type: "server_error" } }));
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (requests.length === 1) {
      response.once("close", () => { firstClosed = true; });
      response.write(": heartbeat\n\n");
      return;
    }
    response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback HTTP address");
    const { model } = StrandsModelAdapter.create({
      omaModel: resolveModel("fixture", "test-key", `http://127.0.0.1:${address.port}/v1`, "oai-responses-compatible"),
      retry: { firstOutputMs: 350, totalMs: 3000, backoffMs: 50 },
    });
    const run = async () => {
      const output = [];
      for await (const event of model.stream(StrandsHistoryAdapter.toMessages([userMessage]))) output.push(event);
      return output;
    };
    if (failure === "repeated 504") {
      await expect(run()).rejects.toMatchObject({ statusCode: 504 });
    } else {
      await expect(run()).resolves.toContainEqual(expect.objectContaining({
        delta: { type: "textDelta", text: "Recovered." },
      }));
    }
    expect(requests).toHaveLength(2);
    expect(requests[0]?.path).toBe("/v1/responses");
    expect(requests[1]).toEqual(requests[0]);
    if (failure === "stall") expect(firstClosedWhenRetried).toBe(true);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

it.each([undefined, "invalid", "240001"])("uses the SDK retry policy with disabled Strands pilot setting %s", async (setting) => {
  vi.stubEnv("OMA_STRANDS_FIRST_OUTPUT_TIMEOUT_MS", setting);
  try {
    await sessionFixture("", async ({ runtime, tools }) => {
      const recovered = harnessModel(() => finalText("Recovered."));
      const doStream = vi.fn(async (options: LanguageModelV3CallOptions) => {
        if (doStream.mock.calls.length === 1) {
          throw new APICallError({
            message: "Fixture upstream timeout", url: "https://model.invalid",
            requestBodyValues: {}, statusCode: 504, isRetryable: true,
            responseHeaders: { "retry-after-ms": "1" },
          });
        }
        return recovered.model.doStream(options);
      });
      await buildNodeHarness(agent).run({
        agent, userMessage, runtime, tools, model: new MockLanguageModelV3({ doStream }), systemPrompt: agent.system, env: {},
      });
      expect(doStream).toHaveBeenCalledTimes(2);
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

it("cancels a stalled Azure response body at the first-output deadline through the real provider adapter", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const headers = { "content-type": "text/event-stream" };
  const fetcher = vi.fn(async (_request: Request, init: RequestInit) => {
    const signal = init.signal!;
    signals.push(signal);
    if (signals.length === 1) {
      return new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
        },
      }), { headers });
    }
    const chunk = { id: "chatcmpl_1", created: 1, model: "fixture", choices: [
      { index: 0, delta: { role: "assistant", content: "Recovered." }, finish_reason: "stop" },
    ] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    const omaModel = resolveModel("fixture", "test-key", "https://model.invalid", "azure-openai");
    const { model } = StrandsModelAdapter.create({
      omaModel, systemPrompt: "Reply with a status.",
      retry: { firstOutputMs: 100, totalMs: 300, backoffMs: 20 },
    });
    const result = (async () => {
      const output = [];
      for await (const event of model.stream(StrandsHistoryAdapter.toMessages([userMessage]))) output.push(event);
      return output;
    })();
    const assertion = expect(result).resolves.toContainEqual(expect.objectContaining({
      delta: { type: "textDelta", text: "Recovered." },
    }));
    await vi.advanceTimersByTimeAsync(100);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.reason).toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(20);
    await assertion;
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it("does not stack AI SDK HTTP retries on the Strands timeout pilot", async () => {
  const doStream = vi.fn(async () => {
    throw new APICallError({
      message: "Rate limited",
      url: "https://model.invalid",
      requestBodyValues: {},
      statusCode: 429,
      isRetryable: true,
    });
  });
  const { model } = StrandsModelAdapter.create({
    omaModel: new MockLanguageModelV3({ doStream }),
    retry: { firstOutputMs: 30_000, totalMs: 300_000, backoffMs: 20 },
  });
  const consume = async () => {
    for await (const event of model.stream(StrandsHistoryAdapter.toMessages([userMessage]))) void event;
  };
  await expect(consume()).rejects.toThrow("Rate limited");
  expect(doStream).toHaveBeenCalledOnce();
});

it("preserves native limits for an unknown alias without projection or metadata budgets", async () => {
  await sessionFixture("", async ({ runtime, tools }) => {
    (runtime as unknown as { toolResultLog?: unknown }).toolResultLog = undefined;
    const unknownAgent: AgentConfig = { ...agent, model: "company-gateway-alias", metadata: {} };
    const model = harnessModel(() => finalText("Completed without an OMA budget."), undefined, "company-gateway-alias");
    await buildNodeHarness(unknownAgent).run({
      agent: unknownAgent, userMessage, runtime, tools, model: model.model, systemPrompt: agent.system, env: {},
    });
    await runtime.flush();
    expect(model.requests[0]?.maxOutputTokens).toBeUndefined();
  });
});

it("keeps a large MCP result auditable and reads an exact range on a fresh turn", async () => {
  const exact = "audited-314159";
  const original = Array.from({ length: 2000 }, (_, i) => `row ${i}: ${i === 1729 ? exact : "x".repeat(80)}`).join("\n");
  await sessionFixture(original, async ({ root, log, runtime, tools, events, sandbox }) => {
    let reference: string | undefined;
    const first = harnessModel((options, step) => {
      if (step === 1) return [toolCall("lookup", "mcp__rows__lookup")];
      const preview = requestText(options, "lookup");
      expect(preview).not.toContain(exact);
      reference = preview.match(/result:session-report:\d+/)?.[0];
      expect(reference).toBeDefined();
      return finalText("The full result is available for follow-up.");
    });
    await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model: first.model, systemPrompt: agent.system, env: {} });
    await runtime.flush();
    expect(first.requests).toHaveLength(2);
    expect(first.requests[0]?.maxOutputTokens).toBe(32_000);
    const durable = (await log.getEventsAsync()).find((event) => event.type === "agent.mcp_tool_result");
    expect(durable).toEqual(expect.objectContaining({ mcp_tool_use_id: "lookup", parent_event_id: "lookup" }));
    const toolOutput = JSON.stringify({ content: [{ type: "text", text: original }], isError: false });
    const canonical = JSON.stringify([{ type: "text", text: toolOutput }]);
    expect(durable?.content).toBe(canonical);
    expect(events).toContainEqual(expect.objectContaining({ type: "agent.mcp_tool_result", content: canonical }));

    const followup: UserMessageEvent = { type: "user.message", id: "followup", content: [{ type: "text", text: "Write the audited value to report.txt." }] };
    await log.appendAsync(followup);
    const fresh = new NodeHarnessRuntime({ sessionId: "session-report", log, hub: new InProcessEventStreamHub(), sandbox });
    await fresh.refreshHistory();
    const report = join(root, "report.txt");
    const second = harnessModel((options, step) => {
      if (step === 1) {
        expect(requestText(options, "lookup")).toContain(reference!);
        expect(JSON.stringify(options.prompt)).not.toContain(exact);
        return [toolCall("page", "read_tool_result", { reference, offset: canonical.indexOf(exact), length: exact.length })];
      }
      if (step === 2) {
        const value = requestText(options, "page").split("\n").at(-1);
        expect(value).toBe(exact);
        return [toolCall("write", "write", { file_path: report, content: value })];
      }
      return finalText("report.txt is ready.");
    });
    await buildNodeHarness(agent).run({ agent, userMessage: followup, runtime: fresh, tools, model: second.model, systemPrompt: agent.system, env: {} });
    await fresh.flush();
    expect(second.requests).toHaveLength(3);
    expect(await readFile(report, "utf8")).toBe(exact);
    const replayEvents = await log.getEventsAsync();
    expect(replayEvents).toContainEqual(expect.objectContaining({
      type: "agent.tool_use", id: "page", name: "read_tool_result",
    }));
    expect(replayEvents).toContainEqual(expect.objectContaining({
      type: "agent.tool_result", tool_use_id: "page",
    }));
    expect(replayEvents.some((event) => event.type === "session.requires_action")).toBe(false);

  });
});

it("summarizes a 100-step chain in the same turn and writes the exact delivery", async () => {
  const evidence = "exact-271828";
  const payload = `${evidence} ${"medium-result ".repeat(185)}`;
  await sessionFixture(payload, async ({ root, log, runtime, tools, sandbox }) => {
    const report = join(root, "chain-report.txt");
    const summaries: LanguageModelV3CallOptions[] = [];
    const main: LanguageModelV3CallOptions[] = [];
    const { model, requests } = harnessModel((options) => {
      const system = options.prompt.find((message) => message.role === "system")?.content;
      if (system?.includes("conversation summarizer")) {
        summaries.push(options);
        return finalText(`Handoff: continue the lookup chain, then write ${evidence} to the report.`);
      }
      main.push(options);
      const step = main.length;
      if (step >= 2) {
        if (step <= 99) expect(requestText(options, `lookup-${step - 1}`)).toContain(evidence);
        if (step === 100) expect(JSON.stringify(options.prompt)).toContain("Handoff: continue the lookup chain");
      }
      if (step <= 98) return [toolCall(`lookup-${step}`, "mcp__rows__lookup")];
      if (step === 99) return [toolCall("write-chain", "write", { file_path: report, content: evidence })];
      return finalText("chain-report.txt is ready.");
    });
    await buildNodeHarness(agent).run({ agent, userMessage, runtime, tools, model, systemPrompt: agent.system, env: {} });
    await runtime.flush();
    expect(main).toHaveLength(100);
    expect(summaries.length).toBeGreaterThan(0);
    expect(main.at(-1)?.prompt.some((message) => message.role === "tool" && message.content.some((part) => part.toolCallId === "lookup-1"))).toBe(false);
    expect(await readFile(report, "utf8")).toBe(evidence);
    expect((await log.getEventsAsync()).filter((event) => event.type === "agent.mcp_tool_result")).toHaveLength(98);
    const estimates = requests.map((request) => Math.ceil(Buffer.byteLength(JSON.stringify(request)) / 4));
    expect(Math.max(...estimates)).toBeLessThan(12_000);
    if (process.env.OMA_STRANDS_TEST_METRICS) {
      console.log({ requests: requests.length, summaries: summaries.length, peak: Math.max(...estimates), total: estimates.reduce((sum, current) => sum + current, 0) });
    }
    const followup: UserMessageEvent = { type: "user.message", id: "chain-followup", content: [{ type: "text", text: "What was delivered?" }] };
    await log.appendAsync(followup);
    const fresh = new NodeHarnessRuntime({ sessionId: "session-report", log, hub: new InProcessEventStreamHub(), sandbox });
    await fresh.refreshHistory();
    const next = harnessModel((options) => {
      const prompt = JSON.stringify(options.prompt);
      expect(prompt).toContain("Handoff: continue the lookup chain");
      expect(prompt).not.toContain('"toolCallId":"lookup-1"');
      if (options.prompt.find((message) => message.role === "system")?.content.includes("conversation summarizer")) {
        return finalText("Handoff: continue the lookup chain. The report is ready.");
      }
      expect(prompt).toContain("chain-report.txt is ready.");
      return finalText("chain-report.txt is ready.");
    });
    await buildNodeHarness(agent).run({ agent, userMessage: followup, runtime: fresh, tools, model: next.model, systemPrompt: agent.system, env: {} });
    await fresh.flush();
    expect(next.requests.length).toBeLessThanOrEqual(2);
  });
});

it.each(["delegated", "resumed"] as const)("preserves the %s request through native context compression", async (entry) => {
  const goal = "Fetch the audited reading for case Q-61 and return the exact value.";
  const evidence = "temperature=271";
  const payload = evidence + " attribute value".repeat(170);
  await sessionFixture(payload, async ({ log, runtime, tools, sandbox }) => {
    const child = { ...agent, metadata: { context_input_tokens: 20_000, compaction_trigger_fraction: 0.19 } };
    const task: UserMessageEvent = { type: "user.message", id: "active", content: [{ type: "text", text: goal }] };
    let summaryCount = 0;
    const requests: LanguageModelV3CallOptions[] = [];
    const { model } = harnessModel((options) => {
      if (options.prompt.find((message) => message.role === "system")?.content.includes("conversation summarizer")) {
        summaryCount++;
        return finalText("Schema fields have been inspected.");
      }
      requests.push(options);
      const step = requests.length;
      if (step <= 7) return [toolCall(`schema-${step}`, "mcp__rows__lookup")];
      if (step === 8) {
        if (!JSON.stringify(options.prompt).includes(goal)) return finalText("Schema inspected. No fact lookup performed.");
        return [toolCall("fact", "mcp__rows__lookup")];
      }
      expect(requestText(options, "fact")).toContain(evidence);
      return finalText(evidence);
    });
    if (entry === "delegated") {
      const executor = new NodeThreadExecutor({
        tenantId: "tenant-report", sessionId: "session-report", parentAgent: { ...agent, id: "parent", harness: "default" },
        sandbox, parentRuntime: runtime, resolveAgent: async () => child,
        buildTools: async () => tools, buildModel: async () => model, buildHarness: buildNodeHarness,
        buildContext: async ({ agent, model, tools, userMessage, runtime }) => ({
          agent, model, tools, userMessage, runtime, systemPrompt: agent.system, env: {},
        }),
      });
      await expect(executor.delegate(child.id, goal)).resolves.toBe(evidence);
    } else {
      await log.appendAsync(task);
      await runtime.refreshHistory();
      await buildNodeHarness(child).run({
        agent: child, model, tools, runtime, systemPrompt: child.system, env: {},
        userMessage: { type: "user.message", content: [] },
      });
    }
    await runtime.flush();
    expect(summaryCount).toBeGreaterThan(0);
    expect(requests).toHaveLength(9);
    for (const request of requests) {
      const text = JSON.stringify(request.prompt);
      expect(text.split(goal)).toHaveLength(2);
    }
    const decision = requests[7]!;
    expect(JSON.stringify(decision.prompt)).not.toContain('"toolCallId":"schema-1"');
    expect(JSON.stringify(decision.prompt)).toContain('"type":"tool-call","toolCallId":"schema-7"');
    expect(requestText(decision, "schema-7")).toContain(evidence);
    expect((await log.getEventsAsync()).filter(event => event.type === "agent.mcp_tool_use" && event.id === "fact")).toHaveLength(1);
  });
});

it("pauses an approval-gated tool and replays the approved result on a fresh turn", async () => {
  const gated: AgentConfig = {
    ...agent,
    mcp_servers: [],
    tools: [{ type: "agent_toolset_20260401", configs: [{
      name: "write", enabled: true, permission_policy: { type: "always_ask" },
    }] }],
  };
  await sessionFixture("", async ({ root, log, runtime, sandbox }) => {
    const tools = await buildTools(gated, sandbox, { preserveAlwaysAskExecute: true });
    const path = join(root, "approved.txt");
    const input = { file_path: path, content: "confirmed" };
    const callId = "approved-write";
    const paused = harnessModel(() => [toolCall(callId, "write", input)]);
    await buildNodeHarness(gated).run({ agent: gated, userMessage, runtime, tools, model: paused.model, systemPrompt: gated.system, env: {} });
    await runtime.flush();
    expect(runtime.pendingConfirmations).toEqual([callId]);
    await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    // The Node confirmation path executes the approved call before invoking
    // a fresh harness with the result already committed to the event log.
    await log.appendAsync({
      type: "session.status_idle",
      stop_reason: { type: "requires_action", action_type: "tool_confirmation", event_ids: [callId] },
    });
    await log.appendAsync({ type: "user.tool_confirmation", tool_use_id: callId, result: "allow" });
    const writable = await buildTools(gated, sandbox, { preserveAlwaysAskExecute: true });
    const output = await writable.write.execute!(input, { toolCallId: callId, messages: [] });
    await log.appendAsync({ type: "agent.tool_result", tool_use_id: callId, content: output, parent_event_id: callId });
    const fresh = new NodeHarnessRuntime({ sessionId: "session-report", log, hub: new InProcessEventStreamHub(), sandbox });
    await fresh.refreshHistory();
    const resume = harnessModel((options) => {
      expect(JSON.stringify(options.prompt)).toContain("Extract the audited value");
      expect(JSON.stringify(options.prompt)).toContain(`"type":"tool-call","toolCallId":"${callId}"`);
      expect(requestText(options, callId)).toBe(path);
      return finalText("The approved file is ready.");
    });
    const continuation: UserMessageEvent = { type: "user.message", content: [] };
    await buildNodeHarness(gated).run({ agent: gated, userMessage: continuation, runtime: fresh, tools, model: resume.model, systemPrompt: gated.system, env: {} });
    await fresh.flush();
    expect(resume.requests).toHaveLength(1);
    expect(await readFile(path, "utf8")).toBe("confirmed");
    expect((await log.getEventsAsync()).filter((event) => event.type === "agent.tool_result" && event.tool_use_id === callId)).toHaveLength(1);
  });
});

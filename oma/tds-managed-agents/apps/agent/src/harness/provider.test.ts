import { afterEach, describe, expect, it, vi } from "vitest";
import { generateText, stepCountIs, streamText, tool } from "ai";
import { z } from "zod";
import { azureChatCompletionsUrl, normalizeApiCompat, normalizeOpenAiCompatibleSseData, resolveModel } from "./provider.js";
import { NoopLogger, setRootLogger, type Logger } from "@open-managed-agents/observability";

const providerLogEvents: Array<{ level: string; context: Record<string, unknown>; msg?: string }> = [];
const captureLogger: Logger = {
  trace: (a: string | Record<string, unknown>, msg?: string) => capture("trace", a, msg),
  debug: (a: string | Record<string, unknown>, msg?: string) => capture("debug", a, msg),
  info: (a: string | Record<string, unknown>, msg?: string) => capture("info", a, msg),
  warn: (a: string | Record<string, unknown>, msg?: string) => capture("warn", a, msg),
  error: (a: string | Record<string, unknown>, msg?: string) => capture("error", a, msg),
  fatal: (a: string | Record<string, unknown>, msg?: string) => capture("fatal", a, msg),
  child: () => captureLogger,
};

function capture(level: string, value: string | Record<string, unknown>, msg?: string): void {
  providerLogEvents.push({ level, context: typeof value === "string" ? {} : value, msg: typeof value === "string" ? value : msg });
}

afterEach(() => {
  vi.unstubAllGlobals();
  providerLogEvents.length = 0;
  setRootLogger(new NoopLogger());
});

describe("normalizeApiCompat", () => {
  it("selects the native Google adapter for Gemini model cards", () => {
    expect(normalizeApiCompat("google")).toBe("google");
    expect(normalizeApiCompat("Gemini")).toBe("google");
    expect(normalizeApiCompat("google-generative-ai")).toBe("google");
  });

  it("preserves the existing native and compatible provider families", () => {
    expect(normalizeApiCompat("anthropic")).toBe("ant");
    expect(normalizeApiCompat("openai")).toBe("oai");
    expect(normalizeApiCompat("oai-compatible")).toBe("oai-compatible");
    expect(normalizeApiCompat("Azure OpenAI")).toBe("azure-openai");
    expect(normalizeApiCompat("azure-oai")).toBe("azure-openai");
    expect(normalizeApiCompat("unknown")).toBeNull();
  });

  it("recognizes the additive Responses-compatible format", () => {
    expect(normalizeApiCompat("oai-responses-compatible")).toBe("oai-responses-compatible");
  });
});

describe("resolveModel", () => {
  it("logs structured provider diagnostics without reading or exposing error bodies", async () => {
    setRootLogger(captureLogger);
    const errorBody = "provider error with private response details";
    vi.stubGlobal("fetch", vi.fn(async () => new Response(errorBody, {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": "12",
        "x-ratelimit-remaining-requests": "0",
        "x-ratelimit-reset-requests": "2026-11-19T15:00:00Z",
        "x-request-id": "req_123",
      },
    })));
    const model = resolveModel("gpt-6-luna", "test-key", "https://gateway.example/v1", "oai-compatible");

    await expect(generateText({ model, prompt: "hi" })).rejects.toThrow();

    const event = providerLogEvents.find(({ context }) => context.op === "model.provider_fetch");
    expect(event).toMatchObject({ level: "warn", context: {
      http_status: 429,
      retry_after: "12",
      rate_limit_remaining: "0",
      provider_request_id: "req_123",
      provider_host: "gateway.example",
    } });
    expect(JSON.stringify(providerLogEvents)).not.toContain(errorBody);
    expect(JSON.stringify(providerLogEvents)).not.toContain("test-key");
  });

  it("uses a structured console fallback when the host has no root logger", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => new Response("private error detail", {
      status: 503,
      headers: { "content-type": "application/json", "request-id": "req_fallback" },
    })));
    const model = resolveModel("gpt-6-luna", "test-key", "https://gateway.example/v1", "oai-compatible");

    await expect(generateText({ model, prompt: "hi" })).rejects.toThrow();

    const record = JSON.parse(warn.mock.calls[0]?.[0] as string);
    expect(record).toMatchObject({
      level: "warn",
      service: "agent-runtime",
      module: "agent-provider",
      op: "model.provider_fetch",
      http_status: 503,
      provider_request_id: "req_fallback",
    });
    expect(JSON.stringify(record)).not.toContain("private error detail");
    expect(JSON.stringify(record)).not.toContain("test-key");
  });

  it("routes only Responses-compatible cards to /responses", async () => {
    const responses = resolveModel(
      "gpt-6-luna", "test-key", "https://gateway.example/v1", "oai-responses-compatible",
    );
    const chat = resolveModel(
      "gpt-6-luna", "test-key", "https://gateway.example/v1", "oai-compatible",
    );
    expect((responses as { provider: string }).provider).toBe("openai.responses");
    expect((chat as { provider: string }).provider).toBe("openai.chat");
  });

  it("sends Responses requests to the configured base URL with Bearer auth", async () => {
    const fetcher = vi.fn(async () => Response.json({
      id: "resp_1", object: "response", created_at: 1, model: "gpt-6-luna",
      output: [{
        id: "msg_1", type: "message", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: "hello", annotations: [] }],
      }],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    }));
    vi.stubGlobal("fetch", fetcher);
    const model = resolveModel(
      "gpt-6-luna", "test-key", "https://gateway.example/v1", "oai-responses-compatible",
    );

    await generateText({ model, prompt: "hi" });

    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gateway.example/v1/responses");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-key");
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: "gpt-6-luna",
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
    });
  });

  it("keeps the existing Chat Completions request shape", async () => {
    const fetcher = vi.fn(async () => Response.json({
      id: "chatcmpl_1", object: "chat.completion", created: 1, model: "gpt-6-luna",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "hello" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }));
    vi.stubGlobal("fetch", fetcher);
    const model = resolveModel("gpt-6-luna", "test-key", "https://gateway.example/v1", "oai-compatible");

    await generateText({ model, prompt: "hi" });

    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gateway.example/v1/chat/completions");
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: "gpt-6-luna", messages: [{ role: "user", content: "hi" }],
    });
  });

  it("continues a Responses function call when the gateway cannot resolve stored reasoning", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, body: JSON.parse(init.body as string) });
      const input = requests.at(-1)?.body.input as Array<{ type: string; id?: string }>;
      if (input.some((item) => item.type === "item_reference" && item.id === "rs_1")) {
        return Response.json({ error: {
          message: "Item with id 'rs_1' not found.",
          type: "invalid_request_error", param: "input", code: null,
        } }, { status: 400 });
      }
      const output = requests.length === 1
        ? [{ id: "rs_1", type: "reasoning", summary: [], encrypted_content: "encrypted-reasoning" },
          { id: "fc_1", type: "function_call", name: "probe", call_id: "call_1", arguments: "{}", status: "completed" }]
        : [{
            id: "msg_2", type: "message", role: "assistant", status: "completed",
            content: [{ type: "output_text", text: "done", annotations: [] }],
          }];
      return Response.json({
        id: `resp_${requests.length}`, object: "response", created_at: 1,
        model: "gpt-6-luna", output,
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      });
    }));
    const model = resolveModel(
      "gpt-6-luna", "test-key", "https://gateway.example/v1", "oai-responses-compatible",
    );
    const result = await generateText({
      model,
      prompt: "Use the probe tool",
      tools: { probe: tool({ description: "Probe", inputSchema: z.object({}), execute: async () => "ok" }) },
      stopWhen: stepCountIs(2),
    });

    expect(result.text).toBe("done");
    expect(requests).toHaveLength(2);
    expect(requests.every(({ url }) => url === "https://gateway.example/v1/responses")).toBe(true);
    for (const { body } of requests) {
      expect(body.store).toBe(false);
      expect(body.include).toContain("reasoning.encrypted_content");
      expect(body.input).not.toContainEqual(expect.objectContaining({ type: "item_reference" }));
    }
    expect(requests[1].body.input).toContainEqual(expect.objectContaining({
      type: "reasoning", encrypted_content: "encrypted-reasoning",
    }));
    expect(requests[1].body.input).toContainEqual(expect.objectContaining({
      type: "function_call", call_id: "call_1", name: "probe",
    }));
    expect(requests[1].body.input).toContainEqual(expect.objectContaining({
      type: "function_call_output", call_id: "call_1", output: "ok",
    }));
  });

  it("streams Responses text through the agent's streamText path", async () => {
    const events = [
      { type: "response.created", response: { id: "resp_1", created_at: 1, model: "gpt-6-luna" } },
      { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1" } },
      { type: "response.output_text.delta", item_id: "msg_1", delta: "hello" },
      { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } },
    ];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } },
    ));
    vi.stubGlobal("fetch", fetcher);
    const model = resolveModel(
      "gpt-6-luna", "test-key", "https://gateway.example/v1", "oai-responses-compatible",
    );
    const result = streamText({ model, prompt: "hi" });

    expect(await result.text).toBe("hello");
    expect(fetcher.mock.calls[0][0]).toBe("https://gateway.example/v1/responses");
  });
});

describe("azureChatCompletionsUrl", () => {
  it("uses the Azure deployment path for gateway endpoints", () => {
    expect(azureChatCompletionsUrl(
      "https://hostname/ai-gateway/api/v1/ai/azure/default/chat/completions",
      "gpt-5.6-luna",
    )).toBe("https://hostname/ai-gateway/api/v1/ai/azure/default/openai/deployments/gpt-5.6-luna/chat/completions?api-version=2024-10-21");
  });

  it("preserves Azure's OpenAI v1 endpoint form", () => {
    expect(azureChatCompletionsUrl(
      "https://resource.openai.azure.com/openai/v1/chat/completions",
      "gpt-5.6-luna",
    )).toBe("https://resource.openai.azure.com/openai/v1/chat/completions");
  });
});

describe("normalizeOpenAiCompatibleSseData", () => {
  it("repairs the missing tool-call index emitted by the Gemini gateway", () => {
    const data = JSON.stringify({
      choices: [{
        delta: {
          role: "assistant",
          tool_calls: [{
            function: { name: "mcp__PathomDev__list_entities", arguments: "{}" },
            id: "function-call-13337720147048476028",
            type: "function",
          }],
        },
        finish_reason: "tool_calls",
        index: 0,
      }],
    });

    const repaired = JSON.parse(normalizeOpenAiCompatibleSseData(data));
    expect(repaired.choices[0].delta.tool_calls[0].index).toBe(0);
  });

  it("does not rewrite valid or non-JSON SSE data", () => {
    const valid = '{"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}';
    expect(normalizeOpenAiCompatibleSseData(valid)).toBe(valid);
    expect(normalizeOpenAiCompatibleSseData("[DONE]")).toBe("[DONE]");
  });
});

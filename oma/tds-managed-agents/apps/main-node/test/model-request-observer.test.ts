import { describe, expect, it } from "vitest";
import { createModelRequestObserver } from "../../agent/src/harness/shared/model-request-observer";

describe("model request diagnostics", () => {
  it("pairs Session logs and trajectory events with a bounded redacted provider summary", () => {
    const events: unknown[] = [];
    const logs: unknown[][] = [];
    const observer = createModelRequestObserver(
      { broadcast: (event) => events.push(event) },
      "claude-sonnet-4-6",
      { sessionId: "sess_123", provider: "anthropic", log: (...args) => logs.push(args) },
    );
    observer.start();
    observer.firstToken();
    observer.error(Object.assign(new Error("Authorization: Bearer sk-secret Bad Request"), {
      statusCode: 429,
      responseHeaders: { "request-id": "req_123", "x-gw-log-id": "gw_123", "apim-request-id": "apim_123" },
      code: "rate_limit_exceeded",
      responseBody: JSON.stringify({ error: { message: "rate limit", type: "rate_limit_error" } }),
    }));

    const [start, firstToken, end] = events as Array<Record<string, unknown>>;
    expect(start).toMatchObject({ type: "span.model_request_start", model: "claude-sonnet-4-6" });
    expect(firstToken).toMatchObject({ type: "span.model_first_token", model_request_start_id: start.id });
    expect(end).toMatchObject({ type: "span.model_request_end", model_request_start_id: start.id,
      provider_http_status: 429, provider_request_id: "req_123", provider_error_code: "rate_limit_exceeded", is_error: true });
    expect(end).toMatchObject({ provider_gateway_log_id: "gw_123", provider_apim_request_id: "apim_123" });
    expect(String(end.error_message)).toContain("rate limit");
    expect(String(end.error_message)).not.toContain("sk-secret");
    expect(String(end.error_message).length).toBeLessThanOrEqual(500);
    expect(logs).toHaveLength(2);
    expect(logs[0]?.[1]).toMatchObject({ session_id: "sess_123", model_request_id: start.id, outcome: "started" });
    expect(logs[1]?.[1]).toMatchObject({ session_id: "sess_123", model_request_id: start.id, provider_http_status: 429, provider_request_id: "req_123" });
    expect(JSON.stringify(logs)).not.toContain("rate limit");
  });

  it("extracts known gateway request IDs and Azure upstream status without retaining response bodies", () => {
    const events: unknown[] = [];
    const observer = createModelRequestObserver({ broadcast: (event) => events.push(event) }, "custom-deployment", { log: () => {} });
    observer.start();
    observer.error(Object.assign(new Error("Bad Request"), {
      responseHeaders: { "x-ms-oai-capi-original-status-code": "503", "x-gw-log-id": "gw-44", "apim-request-id": "apim-55" },
      responseBody: "do not persist this raw body",
    }));
    expect(events.at(-1)).toMatchObject({ provider_http_status: 503, provider_request_id: "gw-44", error_message: "Bad Request" });
    expect(JSON.stringify(events)).not.toContain("do not persist this raw body");
  });

  it("redacts secrets and caps structured provider summaries at 500 characters", () => {
    const events: unknown[] = [];
    const observer = createModelRequestObserver({ broadcast: (event) => events.push(event) }, "custom-deployment", { log: () => {} });
    observer.start();
    observer.error(Object.assign(new Error("fallback"), {
      responseBody: JSON.stringify({ error: { code: "provider_error", message: `api_key=sk-123456789 ${"x".repeat(900)}` } }),
    }));
    const summary = String((events.at(-1) as Record<string, unknown>).error_message);
    expect(summary).toHaveLength(500);
    expect(summary).not.toContain("sk-123456789");
    expect(summary).toContain("[redacted]");
  });

  it("closes success and abort traces exactly once with monotonic timing and usage", () => {
    const events: unknown[] = [];
    const logs: unknown[][] = [];
    let time = 100;
    const observer = createModelRequestObserver({ broadcast: (event) => events.push(event) }, "custom-deployment", {
      sessionId: "sess_456", now: () => time, log: (...args) => logs.push(args),
    });
    observer.start();
    observer.start();
    time = 145;
    observer.firstToken();
    time = 180;
    observer.end({ finishReason: "tool-calls", inputTokens: 22, outputTokens: 7, cacheReadInputTokens: 5, providerResponseId: "resp_1" });
    observer.end({});
    observer.start();
    time = 190;
    observer.abort();
    observer.abort();
    expect(events.filter((event) => (event as { type: string }).type === "span.model_request_start")).toHaveLength(2);
    expect(events.filter((event) => (event as { type: string }).type === "span.model_request_end")).toHaveLength(2);
    expect(events).toContainEqual(expect.objectContaining({ type: "span.model_request_end", model_usage: {
      input_tokens: 22, output_tokens: 7, cache_read_input_tokens: 5,
    }, finish_reason: "tool-calls", provider_response_id: "resp_1" }));
    expect(logs[1]?.[1]).toMatchObject({ outcome: "success", elapsed_ms: 80, time_to_first_token_ms: 45,
      input_tokens: 22, output_tokens: 7, cache_read_input_tokens: 5 });
    expect(logs.at(-1)?.[1]).toMatchObject({ outcome: "aborted", session_id: "sess_456" });
  });
});

import { describe, expect, it, vi } from "vitest";
import { runInternalModelRequest } from "../src/lib/internal-model-request-diagnostics.js";

describe("runInternalModelRequest", () => {
  it("pairs successful and failed calls with operation correlation and safe metadata", async () => {
    const records: Array<{ fields: Record<string, unknown>; message: string }> = [];
    const logger = {
      info: (fields: Record<string, unknown>, message: string) => records.push({ fields, message }),
      error: (fields: Record<string, unknown>, message: string) => records.push({ fields, message }),
    };
    const clock = vi.fn().mockReturnValueOnce(100).mockReturnValueOnce(145);
    const id = vi.fn().mockReturnValue("model-request-1");

    const result = await runInternalModelRequest({
      operation: "ask_oma.compare",
      operationId: "operation-1",
      modelId: "fixture-model",
      model: { provider: "fixture-provider", modelId: "fixture-model" },
      logger: logger as never,
      now: clock,
      createId: id,
      run: async () => ({
        text: "private response body",
        finishReason: "stop",
        usage: { inputTokens: 3, outputTokens: 4 },
        response: { id: "provider-response-1" },
      }),
    });

    expect(result.text).toBe("private response body");
    expect(records.map(({ message }) => message)).toEqual(["model request started", "model request completed"]);
    expect(records.map(({ fields }) => fields.model_request_id)).toEqual(["model-request-1", "model-request-1"]);
    expect(records[0]?.fields).toMatchObject({ operation_id: "operation-1", op: "model_request.start", model_id: "fixture-model", provider: "fixture-provider" });
    expect(records[1]?.fields).toMatchObject({ outcome: "success", duration_ms: 45, finish_reason: "stop", input_tokens: 3, output_tokens: 4, provider_response_id: "provider-response-1" });
    expect(JSON.stringify(records)).not.toContain("private response body");

    records.length = 0;
    await expect(runInternalModelRequest({
      operation: "background.summary", operationId: "operation-2", modelId: "fixture-model",
      model: { provider: "fixture-provider", modelId: "fixture-model" }, logger: logger as never,
      createId: id, run: async () => { throw Object.assign(new Error("provider rejected api_key=fixture-secret Authorization: Bearer bearer-secret"), { statusCode: 503, requestId: "provider-request-9", body: "secret response body" }); },
    })).rejects.toThrow("provider rejected");
    expect(records.map(({ fields }) => fields.outcome)).toEqual([undefined, "error"]);
    expect(records[1]?.fields).toMatchObject({ operation_id: "operation-2", provider_status: 503, provider_request_id: "provider-request-9", error_category: "Error" });
    expect(records[1]?.fields).not.toHaveProperty("error_message");
    expect(JSON.stringify(records)).not.toContain("secret response body");
    expect(JSON.stringify(records)).not.toContain("fixture-secret");
    expect(JSON.stringify(records)).not.toContain("bearer-secret");
  });

  it("reads provider metadata from response headers and nested causes without logging bodies", async () => {
    const records: Array<{ fields: Record<string, unknown>; message: string }> = [];
    const logger = {
      info: (fields: Record<string, unknown>, message: string) => records.push({ fields, message }),
      error: (fields: Record<string, unknown>, message: string) => records.push({ fields, message }),
    };
    const cause = Object.assign(new Error("upstream rejected"), {
      code: "rate_limit",
      responseHeaders: { "x-ms-oai-capi-original-status-code": "429", "apim-request-id": "apim-42", "x-gw-log-id": "gateway-42" },
      responseBody: "sensitive provider response body",
    });
    await expect(runInternalModelRequest({
      operation: "internal.answer", operationId: "operation-nested", modelId: "fixture-model",
      model: { provider: "fixture" }, logger: logger as never,
      run: async () => { throw Object.assign(new Error("response body private-body-must-not-log"), { cause }); },
    })).rejects.toThrow("response body private-body-must-not-log");

    expect(records[1]?.fields).toMatchObject({ outcome: "error", provider_status: 429, provider_error_code: "rate_limit", provider_apim_request_id: "apim-42", provider_gateway_log_id: "gateway-42", error_category: "Error" });
    expect(records[1]?.fields).not.toHaveProperty("error_message");
    expect(JSON.stringify(records)).not.toContain("sensitive provider response body");
    expect(JSON.stringify(records)).not.toContain("private-body-must-not-log");
  });
});

import { describe, expect, it, vi } from "vitest";
import { createModelRequestObserver } from "../../apps/agent/src/harness/shared/model-request-observer";

describe("ModelRequestObserver", () => {
  it("keeps the provider cause in the terminal error span", () => {
    const broadcast = vi.fn();
    const observer = createModelRequestObserver({ broadcast } as any, "test-model");
    const providerError = new Error("provider stream timed out after 300000ms");
    const wrapper = Object.assign(new Error("No output generated"), { cause: providerError });

    observer.start();
    observer.error(wrapper);

    expect(broadcast).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "span.model_request_end",
      finish_reason: "error",
      is_error: true,
      error_message: "No output generated; caused by: provider stream timed out after 300000ms",
    }));
  });

  it("keeps an AI SDK retry error's upstream Azure 503 diagnostic", () => {
    const broadcast = vi.fn();
    const observer = createModelRequestObserver({ broadcast } as any, "gpt-5.6-luna");
    const upstream = Object.assign(new Error("The server had an error while processing your request."), {
      statusCode: 500,
      responseHeaders: {
        "x-ms-oai-capi-original-status-code": "503",
        "x-request-id": "gateway-request",
      },
    });
    const retry = Object.assign(new Error("No output generated. Check the stream for errors."), {
      lastError: upstream,
    });

    observer.start();
    observer.error(retry);

    expect(broadcast).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "span.model_request_end",
      error_message: expect.stringContaining("Azure upstream HTTP 503"),
    }));
  });

  it("closes an in-flight request as aborted", () => {
    const broadcast = vi.fn();
    const observer = createModelRequestObserver({ broadcast } as any, "test-model");

    observer.start();
    observer.abort();

    expect(broadcast).toHaveBeenLastCalledWith(expect.objectContaining({
      type: "span.model_request_end",
      finish_reason: "aborted",
      is_error: false,
    }));
  });
});

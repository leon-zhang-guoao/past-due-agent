import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import type { ModelCardService } from "@open-managed-agents/model-cards-store";
import { buildModelCardRoutes } from "../src/routes/model-cards.js";

afterEach(() => vi.unstubAllGlobals());

describe("model card probe routing", () => {
  const app = buildModelCardRoutes({ modelCards: {} as ModelCardService });

  it("tests Responses-compatible cards with a function tool on /responses", async () => {
    const fetcher = vi.fn(async () => Response.json({
      output: [{ type: "function_call", name: "oma_probe", call_id: "call_1", arguments: "{}" }],
    }));
    vi.stubGlobal("fetch", fetcher);

    const response = await app.request("http://localhost/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "oai-responses-compatible",
        model: "gpt-6-luna",
        api_key: "test-key",
        base_url: "https://gateway.example/v1",
      }),
    });

    expect(await response.json()).toEqual({ ok: true });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gateway.example/v1/responses");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-key");
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: "gpt-6-luna",
      input: "hi",
      tool_choice: "required",
      tools: [{ type: "function", name: "oma_probe" }],
    });
  });

  it("keeps existing OpenAI-compatible cards on Chat Completions", async () => {
    const fetcher = vi.fn(async () => Response.json({ choices: [{ message: { content: "hi" } }] }));
    vi.stubGlobal("fetch", fetcher);
    const response = await app.request("http://localhost/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "oai-compatible", model: "gpt-6-luna", api_key: "test-key",
        base_url: "https://gateway.example/v1",
      }),
    });
    expect(await response.json()).toEqual({ ok: true });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gateway.example/v1/chat/completions");
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: "gpt-6-luna", messages: [{ role: "user", content: "hi" }],
    });
  });

  it("logs paired diagnostics through the real model-card probe route and local provider", async () => {
    const provider = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json", "x-request-id": "provider-req-7" });
      response.end(JSON.stringify({ choices: [{ message: { content: "fixture reply" } }] }));
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const address = provider.address();
    if (!address || typeof address === "string") throw new Error("Provider fixture did not bind a TCP port");
    const records: Array<{ fields: Record<string, unknown>; message: string }> = [];
    const logger = {
      info: (fields: Record<string, unknown>, message: string) => records.push({ fields, message }),
      error: (fields: Record<string, unknown>, message: string) => records.push({ fields, message }),
    };
    const instrumented = buildModelCardRoutes({ modelCards: {} as ModelCardService, logger: logger as never });

    try {
      const response = await instrumented.request("http://localhost/probe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "oai-compatible", model: "fixture-model", api_key: "fixture-secret",
          base_url: `http://127.0.0.1:${address.port}/v1`,
        }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      expect(records).toHaveLength(2);
      expect(records[0]?.fields).toMatchObject({ op: "model_request.start", operation: "model_card.connectivity_probe", operation_id: expect.any(String), model_request_id: expect.any(String), model_id: "fixture-model", provider: "oai-compatible" });
      expect(records[1]?.fields).toMatchObject({ op: "model_request.end", outcome: "success", provider_status: 200, provider_request_id: "provider-req-7", duration_ms: expect.any(Number) });
      expect(records[0]?.fields.model_request_id).toBe(records[1]?.fields.model_request_id);
      expect(records[0]?.fields.operation_id).toBe(records[1]?.fields.operation_id);
      expect(JSON.stringify(records)).not.toContain("fixture-secret");
      expect(JSON.stringify(records)).not.toContain("fixture reply");
    } finally {
      await new Promise<void>((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("logs bounded provider error metadata without logging the response body", async () => {
    const rawSecret = "provider-secret-token-42";
    const oversizedMessage = `api_key=${rawSecret} ${"private provider body ".repeat(1000)}`;
    const provider = createServer((_request, response) => {
      response.writeHead(429, { "content-type": "application/json", "x-request-id": "provider-req-error-8" });
      response.end(JSON.stringify({ error: { code: "rate_limit_exceeded", type: "request_error", message: oversizedMessage } }));
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const address = provider.address();
    if (!address || typeof address === "string") throw new Error("Provider fixture did not bind a TCP port");
    const records: Array<{ fields: Record<string, unknown>; message: string }> = [];
    const logger = {
      info: (fields: Record<string, unknown>, message: string) => records.push({ fields, message }),
      error: (fields: Record<string, unknown>, message: string) => records.push({ fields, message }),
    };
    const instrumented = buildModelCardRoutes({ modelCards: {} as ModelCardService, logger: logger as never });

    try {
      const response = await instrumented.request("http://localhost/probe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "oai-compatible", model: "fixture-model", api_key: "fixture-secret",
          base_url: `http://127.0.0.1:${address.port}/v1`,
        }),
      });
      expect(response.status).toBe(200);
      const end = records[1]?.fields;
      expect(end).toMatchObject({
        op: "model_request.end", outcome: "error", provider_status: 429,
        provider_request_id: "provider-req-error-8", error_category: "ProviderHttpError",
        error_code: "rate_limit_exceeded", error_type: "request_error",
      });
      expect(end).not.toHaveProperty("error_message");
      const logs = JSON.stringify(records);
      expect(logs).not.toContain(rawSecret);
      expect(logs).not.toContain("fixture-secret");
      expect(logs).not.toContain("private provider body");
      expect(logs.length).toBeLessThan(3000);
    } finally {
      await new Promise<void>((resolve, reject) => provider.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("does not claim tool support when Responses returns no function call", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      output: [{ type: "message", content: [{ type: "output_text", text: "hi" }] }],
    })));
    const response = await app.request("http://localhost/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        provider: "oai-responses-compatible", model: "gpt-6-luna", api_key: "test-key",
        base_url: "https://gateway.example/v1",
      }),
    });
    expect(await response.json()).toEqual({
      ok: false,
      message: "Responses endpoint returned 2xx without the required function call.",
    });
  });

  it("uses the stored card's Responses format for the Test action", async () => {
    const storedCard = {
      provider: "oai-responses-compatible", model: "gpt-6-luna",
      base_url: "https://gateway.example/v1", custom_headers: null,
    };
    const storedApp = buildModelCardRoutes({ modelCards: {
      get: vi.fn(async () => storedCard),
      getApiKey: vi.fn(async () => "test-key"),
    } as unknown as ModelCardService });
    const fetcher = vi.fn(async () => Response.json({
      output: [{ type: "function_call", name: "oma_probe", call_id: "call_1", arguments: "{}" }],
    }));
    vi.stubGlobal("fetch", fetcher);

    const response = await storedApp.request("http://localhost/mc_1/probe", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });

    expect(await response.json()).toEqual({ ok: true });
    expect(fetcher.mock.calls[0][0]).toBe("https://gateway.example/v1/responses");
  });
});

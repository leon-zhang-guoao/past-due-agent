import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { RateLimitedError } from "@open-managed-agents/shared";
import { createCfLogger } from "@open-managed-agents/observability/logger/cf";
import { getLogger, isRootLoggerConfigured } from "@open-managed-agents/observability";
import { wrapLanguageModel, type LanguageModel } from "ai";
import { MODEL_REQUEST_TIMEOUT_MS } from "./shared/model-stream-retry";

const providerLogger = getLogger("agent-provider");
const fallbackProviderLogger = createCfLogger({ bindings: { service: "agent-runtime", module: "agent-provider" } });

function logProvider(level: "info" | "warn", fields: Record<string, unknown>, message: string): void {
  const logger = isRootLoggerConfigured() ? providerLogger : fallbackProviderLogger;
  logger[level](fields, message);
}

/**
 * API compatibility types:
 * - "ant"            — Anthropic official API
 * - "ant-compatible" — Third-party Anthropic-compatible API
 * - "oai"            — OpenAI official API
 * - "oai-compatible" — Third-party OpenAI-compatible API (DeepSeek, Groq, etc.)
 * - "oai-responses-compatible" — OpenAI Responses-compatible API
 * - "google"         — Google Generative AI native API (Gemini)
 */
export type ApiCompat = "ant" | "ant-compatible" | "oai" | "oai-compatible" | "oai-responses-compatible" | "azure-openai" | "google";

export const API_COMPATS: readonly ApiCompat[] = [
  "ant",
  "ant-compatible",
  "oai",
  "oai-compatible",
  "oai-responses-compatible",
  "azure-openai",
  "google",
];

/**
 * Model cards are persisted as strings, so validate their provider at the
 * runtime boundary instead of relying on an unchecked type cast. Aliases keep
 * existing hand-created cards working while storing the canonical value in new
 * cards.
 */
export function normalizeApiCompat(value?: string): ApiCompat | null {
  switch (value?.trim().toLowerCase()) {
    case "ant":
    case "anthropic":
      return "ant";
    case "ant-compatible":
      return "ant-compatible";
    case "oai":
    case "openai":
      return "oai";
    case "oai-compatible":
      return "oai-compatible";
    case "oai-responses-compatible":
      return "oai-responses-compatible";
    case "azure":
    case "azure openai":
    case "azure-oai":
    case "azure-openai":
    case "azure-openai-compatible":
      return "azure-openai";
    case "google":
    case "gemini":
    case "google-generative-ai":
      return "google";
    default:
      return null;
  }
}

export function isApiCompat(value: string): value is ApiCompat {
  return normalizeApiCompat(value) === value;
}

const KNOWN_CLAUDE_PREFIX = "claude-";

// Cap for non-Claude models on the Anthropic-compat path. The SDK hard-codes
// max_tokens=4096 for unknown models, which truncates extended thinking
// (MiniMax-M2 thinking alone exceeds that). Earlier code deleted the field
// entirely, but the Anthropic spec marks it required — DeepSeek's strict
// (Rust serde) implementation rejects with `missing field max_tokens` and a
// generic 400 that surfaces as `Bad Request` upstream. Setting a high value
// satisfies the spec and gives every provider room for thinking + tool_use.
const NON_CLAUDE_MAX_TOKENS = 32768;

/**
 * Fetch wrapper that overrides @ai-sdk/anthropic's hard-coded max_tokens=4096
 * with NON_CLAUDE_MAX_TOKENS for non-Claude models on the Anthropic-compat
 * path.
 */
async function setMaxTokensFetch(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const finalInit = (() => {
    if (init?.body && typeof init.body === "string") {
      try {
        const body = JSON.parse(init.body);
        body.max_tokens = NON_CLAUDE_MAX_TOKENS;
        return { ...init, body: JSON.stringify(body) };
      } catch {
        return init;
      }
    }
    return init;
  })();
  return observingFetch(url, finalInit);
}

/**
 * Wraps globalThis.fetch with structured provider diagnostics. Error response
 * bodies are deliberately not read or logged; provider details are conveyed
 * through status and bounded metadata headers instead.
 *
 * Without this we only see indirect signals (model_first_token + no
 * model_request_end → "stalled stream"), which conflates rate limiting
 * with real model slowness, network issues, or provider hangs.
 */
async function observingFetch(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const startedAt = Date.now();
  const method = init?.method ?? (url instanceof Request ? url.method : "GET");
  const requestUrl = new URL(typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url);
  // 5min hard timeout on the whole HTTP exchange (including streaming body).
  // Without it a silent provider stream hangs the SessionDO indefinitely.
  const callerSignal = init?.signal === undefined && url instanceof Request ? url.signal : init?.signal;
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, AbortSignal.timeout(MODEL_REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(MODEL_REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await globalThis.fetch(url, { ...init, signal });
  } catch (err) {
    const elapsed = Date.now() - startedAt;
    logProvider("warn", {
      op: "model.provider_fetch",
      method,
      provider_host: requestUrl.host,
      outcome: "network_error",
      elapsed_ms: elapsed,
      err,
    }, "Provider fetch failed before receiving a response");
    throw err;
  }
  const elapsed = Date.now() - startedAt;
  const status = res.status;
  // Collect rate-limit signals from common header names across providers.
  const retryAfter = res.headers.get("retry-after");
  const limitRemaining =
    res.headers.get("x-ratelimit-remaining-requests") ??
    res.headers.get("x-ratelimit-remaining-tokens") ??
    res.headers.get("x-ratelimit-remaining");
  const limitReset =
    res.headers.get("x-ratelimit-reset-requests") ??
    res.headers.get("x-ratelimit-reset-tokens") ??
    res.headers.get("x-ratelimit-reset");
  const providerRequestId =
    res.headers.get("request-id") ??
    res.headers.get("x-request-id") ??
    res.headers.get("anthropic-request-id");
  const interesting = status >= 400 || retryAfter || (limitRemaining && parseInt(limitRemaining, 10) < 5);
  if (interesting) {
    logProvider("warn", {
      op: "model.provider_fetch",
      method,
      provider_host: requestUrl.host,
      http_status: status,
      elapsed_ms: elapsed,
      retry_after: retryAfter ?? undefined,
      rate_limit_remaining: limitRemaining ?? undefined,
      rate_limit_reset: limitReset ?? undefined,
      provider_request_id: providerRequestId ?? undefined,
    }, "Provider fetch returned a diagnostic response");
  } else if (status >= 200 && status < 300 && elapsed > 5000) {
    // Slow OK response — useful for diagnosing per-call latency
    logProvider("info", {
      op: "model.provider_fetch",
      method,
      provider_host: requestUrl.host,
      http_status: status,
      elapsed_ms: elapsed,
      provider_request_id: providerRequestId ?? undefined,
    }, "Provider fetch was slow");
  }
  return res;
}

/**
 * A few OpenAI-compatible gateways translate Gemini function calls but omit
 * `tool_calls[].index` from their SSE chunks. The OpenAI schema requires that
 * field, and AI SDK correctly rejects the malformed stream before a tool can
 * execute. Complete the missing, deterministic array index at the gateway
 * boundary. Well-formed chunks are returned byte-for-byte unchanged.
 */
export function normalizeOpenAiCompatibleSseData(data: string): string {
  if (data === "[DONE]") return data;
  try {
    const chunk = JSON.parse(data) as {
      choices?: Array<{ delta?: { tool_calls?: Array<Record<string, unknown>> } }>
    };
    let changed = false;
    for (const choice of chunk.choices ?? []) {
      const toolCalls = choice.delta?.tool_calls;
      if (!toolCalls) continue;
      toolCalls.forEach((toolCall, index) => {
        if (typeof toolCall.index !== "number") {
          toolCall.index = index;
          changed = true;
        }
      });
    }
    return changed ? JSON.stringify(chunk) : data;
  } catch {
    // Non-JSON SSE frames (comments, gateway diagnostics) are not ours to
    // reinterpret. The OpenAI provider will handle or ignore them normally.
    return data;
  }
}

async function normalizingOpenAiCompatibleFetch(
  url: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const response = await observingFetch(url, init);
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
    return response;
  }

  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let remainder = "";
  const rewriteLine = (line: string) => {
    const match = line.match(/^(data:\s*)(.*)$/);
    return match ? `${match[1]}${normalizeOpenAiCompatibleSseData(match[2])}` : line;
  };
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      remainder += decoder.decode(chunk, { stream: true });
      const lines = remainder.split(/(\r?\n)/);
      remainder = lines.pop() ?? "";
      for (let index = 0; index < lines.length; index += 2) {
        controller.enqueue(encoder.encode(`${rewriteLine(lines[index] ?? "")}${lines[index + 1] ?? ""}`));
      }
    },
    flush(controller) {
      remainder += decoder.decode();
      if (remainder) controller.enqueue(encoder.encode(rewriteLine(remainder)));
    },
  });
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(response.body.pipeThrough(stream), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function useOpenAI(compat: ApiCompat): boolean {
  return compat === "oai" || compat === "oai-compatible" || compat === "oai-responses-compatible" || compat === "azure-openai";
}

const AZURE_OPENAI_API_VERSION = "2024-10-21";

/**
 * Azure's classic deployment contract is different from OpenAI's: the
 * deployment belongs in the URL, and `api-version` is mandatory. Newer Azure
 * v1 endpoints already accept the OpenAI URL shape, so retain that path when
 * the configured base explicitly ends in `/openai/v1`.
 */
export function azureChatCompletionsUrl(requestUrl: string, deployment: string): string {
  const url = new URL(requestUrl);
  if (/\/openai\/v1\/chat\/completions$/.test(url.pathname)) return url.toString();
  url.pathname = `${url.pathname.replace(/\/chat\/completions$/, "")}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions`;
  url.searchParams.set("api-version", AZURE_OPENAI_API_VERSION);
  return url.toString();
}

/** Azure OpenAI uses an `api-key` header rather than OpenAI's Bearer key. */
function azureOpenAiFetch(apiKey: string, deployment: string) {
  return async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(url, init);
    const azureRequest = new Request(azureChatCompletionsUrl(request.url, deployment), request);
    const headers = new Headers(azureRequest.headers);
    headers.delete("authorization");
    headers.set("api-key", apiKey);
    return normalizingOpenAiCompatibleFetch(new Request(azureRequest, { headers }));
  };
}

function normalizeResponsesStreamError(error: unknown, headers?: Record<string, string>): unknown {
  if (typeof error !== "object" || error === null || !("error" in error)) return error;
  const detail = error.error;
  if (typeof detail !== "object" || detail === null || !("code" in detail)
    || detail.code !== "rate_limit_exceeded" || !("message" in detail)
    || typeof detail.message !== "string") return error;

  const requestHeaders = Object.fromEntries(
    Object.entries(headers ?? {}).filter(([name]) =>
      /^(x-request-id|x-gw-log-id|apim-request-id)$/i.test(name)),
  );
  return new RateLimitedError(`${detail.code}: ${detail.message}`, {
    cause: { responseHeaders: requestHeaders },
  });
}

export function resolveModel(
  model: string | { id: string; speed?: "standard" | "fast" },
  apiKey: string,
  baseURL?: string,
  compat?: ApiCompat,
  customHeaders?: Record<string, string>,
): LanguageModel {
  const modelString = typeof model === "string" ? model : model.id;

  // Strip provider prefix if present: "anthropic/claude-sonnet-4-6" → "claude-sonnet-4-6"
  const modelId = modelString.includes("/")
    ? modelString.split("/").slice(1).join("/")
    : modelString;

  const effectiveCompat = normalizeApiCompat(compat) ?? "ant";

  if (useOpenAI(effectiveCompat)) {
    const openai = createOpenAI({
      apiKey,
      baseURL: baseURL || undefined,
      headers: customHeaders,
      fetch: effectiveCompat === "azure-openai"
        ? azureOpenAiFetch(apiKey, modelId)
        : effectiveCompat === "oai-compatible"
          ? normalizingOpenAiCompatibleFetch
          : observingFetch,
    });
    if (effectiveCompat === "oai-responses-compatible") {
      return wrapLanguageModel({
        model: openai.responses(modelId),
        middleware: {
          specificationVersion: "v3",
          wrapStream: async ({ doStream }) => {
            const result = await doStream();
            type StreamPart = typeof result.stream extends ReadableStream<infer Part> ? Part : never;
            return {
              ...result,
              stream: result.stream.pipeThrough(new TransformStream<StreamPart, StreamPart>({
                transform(part, controller) {
                  controller.enqueue(part.type === "error" ? {
                    ...part,
                    error: normalizeResponsesStreamError(part.error, result.response?.headers),
                  } : part);
                },
              })),
            };
          },
          transformParams: async ({ params }) => {
            const openaiOptions = params.providerOptions?.openai;
            // Compatible gateways may not retain response items between requests.
            // Replay the transcript and carry reasoning as encrypted content.
            return {
              ...params,
              providerOptions: {
                ...params.providerOptions,
                openai: {
                  store: false,
                  include: ["reasoning.encrypted_content"],
                  ...openaiOptions,
                },
              },
            };
          },
        },
      });
    }
    // Keep existing OpenAI-compatible formats on chat/completions.
    // Reasons:
    //   - Third-party OpenAI-compat gateways (CF AI Gateway, Groq, DeepSeek,
    //     xAI Grok, etc.) only support /v1/chat/completions
    //   - Responses API requires server-side persistence of function call IDs;
    //     orgs with Zero Data Retention enabled get "Item with id 'fc_...' not
    //     found" errors mid-loop
    //   - chat/completions is the de-facto standard contract for OpenAI-compat
    return openai.chat(modelId);
  }

  if (effectiveCompat === "google") {
    const google = createGoogleGenerativeAI({
      apiKey,
      baseURL: baseURL || undefined,
      headers: customHeaders,
      fetch: observingFetch,
    });
    return google(modelId);
  }

  // ant / ant-compatible
  const isKnownClaude = modelId.startsWith(KNOWN_CLAUDE_PREFIX);

  const headers: Record<string, string> = {};
  if (baseURL) headers["X-Sub-Module"] = "managed-agents";
  if (customHeaders) Object.assign(headers, customHeaders);

  // @ai-sdk/anthropic appends `/messages` directly to baseURL — no `/v1`
  // segment is added. Real api.anthropic.com endpoints include `/v1` in the
  // SDK default, so deployments pointing at proxies must too. Auto-append
  // `/v1` if the user supplied a bare host so common env values work.
  const normalizedBaseURL = baseURL
    ? /\/v\d+(\/)?$/.test(baseURL)
      ? baseURL.replace(/\/$/, "")
      : `${baseURL.replace(/\/$/, "")}/v1`
    : undefined;

  const anthropic = createAnthropic({
    apiKey,
    baseURL: normalizedBaseURL,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    // setMaxTokensFetch composes observingFetch internally for non-Claude;
    // Claude path uses observingFetch directly so 429/rate-limit logging
    // applies regardless of which provider/model we're talking to.
    fetch: isKnownClaude ? observingFetch : setMaxTokensFetch,
  });

  return anthropic(modelId);
}

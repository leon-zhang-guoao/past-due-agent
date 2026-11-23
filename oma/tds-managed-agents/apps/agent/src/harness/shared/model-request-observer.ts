import { generateEventId, type SessionEvent } from "@open-managed-agents/shared";
import type { HarnessRuntime } from "../interface";

export interface ModelRequestObserver {
  start(): void;
  firstToken(): void;
  end(input: {
    finishReason?: string;
    inputTokens?: number;
    outputTokens?: number;
    cacheReadInputTokens?: number;
    cacheCreationInputTokens?: number;
    finalTextLength?: number;
    providerResponseId?: string;
  }): void;
  error(error: unknown): void;
  abort(): void;
}

type ObserverOptions = {
  sessionId?: string;
  provider?: string;
  operation?: string;
  now?: () => number;
  log?: (level: "info" | "warn", fields: Record<string, unknown>, message: string) => void;
};

type ProviderFailure = {
  status?: number;
  requestId?: string;
  gatewayLogId?: string;
  apimRequestId?: string;
  code?: string;
  summary: string;
  errorClass: string;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function scalar(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function redact(value: string): string {
  return value
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|rk|pk|ghp|github_pat)-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/((?:api[_-]?key|token|password|secret)\s*[=:]\s*)[^\s,;]+/gi, "$1[redacted]");
}

export function summarizeModelRequestError(error: unknown): ProviderFailure {
  const root = record(error);
  const chain: Record<string, unknown>[] = [];
  const pending: unknown[] = [root];
  const seen = new Set<unknown>();
  while (pending.length > 0) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const currentRecord = current as Record<string, unknown>;
    chain.push(currentRecord);
    pending.push(currentRecord.cause, currentRecord.lastError, currentRecord.error);
  }
  const headers = new Map<string, string | undefined>();
  for (const current of chain) {
    const responseHeaders = record(current.responseHeaders);
    for (const [key, value] of Object.entries(responseHeaders ?? {})) {
      const normalized = key.toLowerCase();
      if (!headers.has(normalized) || !headers.get(normalized)) headers.set(normalized, scalar(value));
    }
  }
  const status = chain.map((current) => current.statusCode ?? current.status)
    .find((value): value is number => typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599);
  const gatewayLogId = headers.get("x-gw-log-id");
  const apimRequestId = headers.get("apim-request-id");
  const requestId = headers.get("request-id") ?? headers.get("x-request-id") ?? headers.get("anthropic-request-id")
    ?? gatewayLogId ?? apimRequestId;
  const azureStatus = Number(headers.get("x-ms-oai-capi-original-status-code"));
  const normalizedStatus = status ?? (Number.isInteger(azureStatus) && azureStatus >= 400 && azureStatus <= 599 ? azureStatus : undefined);
  let code = chain.map((current) => scalar(current.code) ?? scalar(current.type)).find(Boolean);
  let message = chain.map((current) => scalar(current.message)).find(Boolean) ?? "Model provider request failed";
  for (const rawBody of chain.map((current) => scalar(current.responseBody)).filter((value): value is string => Boolean(value))) {
    try {
      const body = JSON.parse(rawBody) as unknown;
      const bodyRecord = record(body);
      const detail = record(bodyRecord?.error) ?? bodyRecord;
      code ??= scalar(detail?.code) ?? scalar(detail?.type);
      message = scalar(detail?.message) ?? message;
    } catch {
      // Never persist unstructured response bodies; the Error message remains the bounded fallback.
    }
  }
  const summary = redact([code, message].filter(Boolean).join(": ")).slice(0, 500);
  return {
    status: normalizedStatus,
    requestId: requestId ? redact(requestId).slice(0, 200) : undefined,
    gatewayLogId: gatewayLogId ? redact(gatewayLogId).slice(0, 200) : undefined,
    apimRequestId: apimRequestId ? redact(apimRequestId).slice(0, 200) : undefined,
    code: code ? redact(code).slice(0, 100) : undefined,
    summary,
    errorClass: error instanceof Error ? error.name : "Error",
  };
}

export function createModelRequestObserver(
  runtime: Pick<HarnessRuntime, "broadcast">,
  model: string,
  options: ObserverOptions = {},
): ModelRequestObserver {
  let requestId: string | undefined;
  let startedAt: number | undefined;
  let firstTokenAt: number | undefined;
  let closed = false;
  const now = options.now ?? (() => performance.now());
  const operation = options.operation ?? "model.request";
  const provider = options.provider?.trim() || "unknown";
  const log = options.log ?? ((level, fields, message) => {
    // Keep this late-bound import-free: harness adapters can inject a logger in tests.
    void import("../runtime-log").then(({ logAgentRuntime }) => logAgentRuntime(level, operation, message, fields));
  });
  const emitLog = (outcome: string, extra: Record<string, unknown> = {}) => {
    if (!requestId) return;
    log(outcome === "success" ? "info" : outcome === "started" ? "info" : "warn", {
      ...(options.sessionId ? { session_id: options.sessionId } : {}),
      model_request_id: requestId,
      model,
      provider,
      operation,
      outcome,
      ...(startedAt === undefined ? {} : { elapsed_ms: Math.max(0, now() - startedAt) }),
      ...(firstTokenAt === undefined ? {} : { time_to_first_token_ms: Math.max(0, firstTokenAt - (startedAt ?? firstTokenAt)) }),
      ...extra,
    }, outcome === "started" ? "Model request started" : "Model request completed");
  };
  const start = () => {
    if (requestId && !closed) return;
    requestId = generateEventId();
    startedAt = now();
    firstTokenAt = undefined;
    closed = false;
    runtime.broadcast({ type: "span.model_request_start", id: requestId, model } as SessionEvent);
    emitLog("started");
  };
  const close = (outcome: string, event: Record<string, unknown>, logFields: Record<string, unknown> = {}) => {
    if (!requestId || closed) return;
    closed = true;
    runtime.broadcast({ type: "span.model_request_end", model, model_request_start_id: requestId, ...event } as SessionEvent);
    emitLog(outcome, logFields);
  };

  return {
    start,
    firstToken: () => {
      if (!requestId) start();
      if (!requestId || closed || firstTokenAt !== undefined) return;
      firstTokenAt = now();
      runtime.broadcast({ type: "span.model_first_token", model, model_request_start_id: requestId } as SessionEvent);
    },
    end: (input) => close("success", {
      ...(input.providerResponseId ? { provider_response_id: input.providerResponseId } : {}),
      model_usage: {
        input_tokens: input.inputTokens ?? 0,
        output_tokens: input.outputTokens ?? 0,
        ...(input.cacheReadInputTokens === undefined ? {} : { cache_read_input_tokens: input.cacheReadInputTokens }),
        ...(input.cacheCreationInputTokens === undefined ? {} : { cache_creation_input_tokens: input.cacheCreationInputTokens }),
      },
      finish_reason: input.finishReason ?? "stop",
      final_text_length: input.finalTextLength ?? 0,
      is_error: false,
    }, {
      finish_reason: input.finishReason ?? "stop",
      ...(input.inputTokens === undefined ? {} : { input_tokens: input.inputTokens }),
      ...(input.outputTokens === undefined ? {} : { output_tokens: input.outputTokens }),
      ...(input.cacheReadInputTokens === undefined ? {} : { cache_read_input_tokens: input.cacheReadInputTokens }),
      ...(input.cacheCreationInputTokens === undefined ? {} : { cache_creation_input_tokens: input.cacheCreationInputTokens }),
      ...(input.providerResponseId ? { provider_response_id: input.providerResponseId } : {}),
    }),
    error: (error) => {
      const details = summarizeModelRequestError(error);
      close("error", {
        finish_reason: "error", final_text_length: 0, is_error: true,
        error_message: details.summary,
        error_class: details.errorClass,
        ...(details.status ? { provider_http_status: details.status } : {}),
        ...(details.requestId ? { provider_request_id: details.requestId } : {}),
        ...(details.gatewayLogId ? { provider_gateway_log_id: details.gatewayLogId } : {}),
        ...(details.apimRequestId ? { provider_apim_request_id: details.apimRequestId } : {}),
        ...(details.code ? { provider_error_code: details.code } : {}),
      }, {
        error_class: details.errorClass,
        ...(details.status ? { provider_http_status: details.status } : {}),
        ...(details.requestId ? { provider_request_id: details.requestId } : {}),
        ...(details.gatewayLogId ? { provider_gateway_log_id: details.gatewayLogId } : {}),
        ...(details.apimRequestId ? { provider_apim_request_id: details.apimRequestId } : {}),
        ...(details.code ? { provider_error_code: details.code } : {}),
      });
    },
    abort: () => close("aborted", { finish_reason: "aborted", final_text_length: 0, is_error: false }),
  };
}

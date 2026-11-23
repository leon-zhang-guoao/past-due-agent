import { randomUUID } from "node:crypto";
import type { Logger } from "@open-managed-agents/observability";

type InternalModelRequestOptions<T> = {
  operation: string;
  /** Created by the owning operation and reused for all its model requests. */
  operationId: string;
  modelId: string;
  model: unknown;
  logger: Logger;
  run: () => Promise<T>;
  resultMetadata?: (result: T) => Record<string, unknown> | Promise<Record<string, unknown>>;
  now?: () => number;
  createId?: () => string;
};

function safeError(error: unknown) {
  const chain: Record<string, unknown>[] = [];
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    chain.push(record);
    pending.push(record.cause, record.lastError, record.error);
  }
  const headers = new Map<string, string>();
  for (const current of chain) {
    const responseHeaders = current.responseHeaders;
    if (!responseHeaders || typeof responseHeaders !== "object") continue;
    for (const [key, headerValue] of Object.entries(responseHeaders)) {
      if (typeof headerValue === "string" && headerValue.trim() && !headers.has(key.toLowerCase())) {
        headers.set(key.toLowerCase(), headerValue.trim());
      }
    }
  }
  const status = chain.map((current) => current.statusCode ?? current.status)
    .find((candidate): candidate is number => typeof candidate === "number" && Number.isInteger(candidate) && candidate >= 100 && candidate <= 599);
  const azureStatus = Number(headers.get("x-ms-oai-capi-original-status-code"));
  const providerStatus = status ?? (Number.isInteger(azureStatus) && azureStatus >= 400 && azureStatus <= 599 ? azureStatus : undefined);
  const errorCode = chain.map((current) => current.code ?? current.type)
    .find((candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0)
    ?.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 100);
  const requestId = chain.map((current) => current.requestId ?? current.providerRequestId ?? current.request_id)
    .find((candidate): candidate is string => typeof candidate === "string")
    ?? headers.get("request-id") ?? headers.get("x-request-id") ?? headers.get("anthropic-request-id");
  const gatewayLogId = headers.get("x-gw-log-id");
  const apimRequestId = headers.get("apim-request-id");
  return {
    error_category: error instanceof Error ? error.name : "Error",
    ...(providerStatus === undefined ? {} : { provider_status: providerStatus }),
    ...(errorCode ? { provider_error_code: errorCode } : {}),
    ...(requestId ? { provider_request_id: requestId.slice(0, 200) } : {}),
    ...(gatewayLogId ? { provider_gateway_log_id: gatewayLogId.slice(0, 200) } : {}),
    ...(apimRequestId ? { provider_apim_request_id: apimRequestId.slice(0, 200) } : {}),
  };
}

function providerOf(model: unknown): string | undefined {
  if (!model || typeof model !== "object") return undefined;
  const provider = (model as { provider?: unknown }).provider;
  return typeof provider === "string" ? provider : undefined;
}

/** Adds safe operation-level diagnostics to a Main-node model request. */
export async function runInternalModelRequest<T>(options: InternalModelRequestOptions<T>): Promise<T> {
  const now = options.now ?? (() => performance.now());
  const modelRequestId = (options.createId ?? randomUUID)();
  const startedAt = now();
  const common = {
    service: "main-node",
    operation: options.operation,
    operation_id: options.operationId,
    model_request_id: modelRequestId,
    model_id: options.modelId,
    ...(providerOf(options.model) ? { provider: providerOf(options.model) } : {}),
  };
  options.logger.info({ ...common, op: "model_request.start" }, "model request started");
  try {
    const result = await options.run();
    const resultRecord = result && typeof result === "object" ? result as Record<string, unknown> : {};
    const response = resultRecord.response && typeof resultRecord.response === "object"
      ? resultRecord.response as Record<string, unknown>
      : {};
    const headers = response.headers && typeof response.headers === "object"
      ? response.headers as Record<string, unknown>
      : {};
    const metadata = await options.resultMetadata?.(result) ?? {};
    const outcome = metadata.outcome === "error" ? "error" : "success";
    const endFields = {
      ...common,
      op: "model_request.end",
      ...metadata,
      outcome,
      duration_ms: Math.max(0, now() - startedAt),
      ...(typeof resultRecord.finishReason === "string" ? { finish_reason: resultRecord.finishReason } : {}),
      ...(resultRecord.usage && typeof resultRecord.usage === "object" && typeof (resultRecord.usage as Record<string, unknown>).inputTokens === "number" ? { input_tokens: (resultRecord.usage as Record<string, number>).inputTokens } : {}),
      ...(resultRecord.usage && typeof resultRecord.usage === "object" && typeof (resultRecord.usage as Record<string, unknown>).outputTokens === "number" ? { output_tokens: (resultRecord.usage as Record<string, number>).outputTokens } : {}),
      ...(resultRecord.usage && typeof resultRecord.usage === "object" && typeof (resultRecord.usage as Record<string, unknown>).totalTokens === "number" ? { total_tokens: (resultRecord.usage as Record<string, number>).totalTokens } : {}),
      ...(typeof response.id === "string" ? { provider_response_id: response.id } : {}),
      ...(typeof headers["x-request-id"] === "string" ? { provider_request_id: headers["x-request-id"] } : {}),
      ...(typeof headers["request-id"] === "string" ? { provider_request_id: headers["request-id"] } : {}),
    };
    if (outcome === "error") options.logger.error(endFields, "model request failed");
    else options.logger.info(endFields, "model request completed");
    return result;
  } catch (error) {
    options.logger.error({
      ...common,
      op: "model_request.end",
      outcome: "error",
      duration_ms: Math.max(0, now() - startedAt),
      ...safeError(error),
    }, "model request failed");
    throw error;
  }
}

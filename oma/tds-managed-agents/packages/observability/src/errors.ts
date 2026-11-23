// Error normalization — kept structurally identical to packages/shared so
// downstream log aggregators see one schema.

export interface NormalizedErr {
  message: string;
  name: string;
  stack?: string;
  cause?: string;
}

/** Remove common credential forms before an Error crosses a log boundary. */
export function redactErrorText(value: string): string {
  return value
    .replace(/(\bBearer\s+)[^\s,;"']+/gi, "$1[REDACTED]")
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password)["']?\s*[=:]\s*["']?)[^\s,;"']+/gi, "$1[REDACTED]")
    .replace(/((?:authorization|proxy-authorization)\s*:\s*)[^\r\n]+/gi, "$1[REDACTED]");
}

function hasResponseBody(value: unknown): boolean {
  const pending: unknown[] = [value];
  const seen = new Set<unknown>();
  while (pending.length) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    if ("responseBody" in record || "body" in record || "response" in record) return true;
    pending.push(record.cause, record.error);
  }
  return false;
}

function safeObjectErrorProjection(source: Record<string, unknown>, omitMessage: boolean): string {
  const safe: Record<string, string | number> = {};
  for (const key of ["name", "message", "code", "type", "status", "statusCode", "requestId", "providerRequestId", "request_id"] as const) {
    if (omitMessage && key === "message") continue;
    const value = source[key];
    if (typeof value === "string") safe[key] = redactErrorText(value).slice(0, 500);
    else if (typeof value === "number" && Number.isFinite(value)) safe[key] = value;
  }
  return JSON.stringify(safe);
}

export function normalizeErr(err: unknown): NormalizedErr | string {
  if (err instanceof Error) {
    const bodyBearing = hasResponseBody(err);
    const out: NormalizedErr = {
      message: bodyBearing ? "Provider response omitted" : redactErrorText(err.message || "(empty)"),
      name: redactErrorText(err.name || "Error").slice(0, 200),
    };
    if (err.stack && !bodyBearing) {
      out.stack = redactErrorText(err.stack.split("\n").slice(0, 6).join("\n"));
    }
    if ("cause" in err && err.cause !== undefined && !bodyBearing) {
      out.cause = redactErrorText(String(err.cause));
    }
    return out;
  }
  if (typeof err === "string") return redactErrorText(err);
  try {
    if (err && typeof err === "object") {
      const source = err as Record<string, unknown>;
      return safeObjectErrorProjection(source, hasResponseBody(err)).slice(0, 2000);
    }
    return redactErrorText(String(err).slice(0, 2000));
  } catch {
    return redactErrorText(String(err).slice(0, 2000));
  }
}

export function errFields(err: unknown): { error_name: string; error_message: string } {
  if (err instanceof Error) {
    return {
      error_name: redactErrorText(err.name || "Error").slice(0, 200),
      error_message: hasResponseBody(err) ? "Provider response omitted" : redactErrorText((err.message || "(empty)").slice(0, 500)),
    };
  }
  if (typeof err === "string") {
    return { error_name: "string", error_message: redactErrorText(err.slice(0, 500)) };
  }
  if (err && typeof err === "object") {
    return {
      error_name: "object",
      error_message: hasResponseBody(err)
        ? "Provider response omitted"
        : safeObjectErrorProjection(err as Record<string, unknown>, false).slice(0, 500),
    };
  }
  return { error_name: typeof err, error_message: String(err).slice(0, 500) };
}

// Typed error class hierarchy for OMA. Replaces brittle string-pattern
// error classification (see commit 30e162b's TRANSIENT/FATAL allowlists).
//
// Boundary wrappers around external SDK calls (CF Containers, model
// providers, billing meters) should re-throw native errors as instances
// of these classes via `classifyExternalError` (or by direct construction
// when the boundary has typed knowledge of the failure mode). The
// processUserMessage retry switch then operates on `instanceof` checks
// instead of substring matching — robust to vendor-side wording changes
// and net-new transient failure modes.
//
// Zero-dep design: this file is consumed by both CF Workers (DO) and
// Node runtimes — no node:* imports, no CF types. ES2022 `cause` is
// supported via a manual assign so we don't depend on tsconfig
// `target: ES2022` propagating through every consumer.

export class OmaError extends Error {
  constructor(message: string, opts?: { cause?: unknown }) {
    super(message);
    this.name = this.constructor.name;
    if (opts?.cause !== undefined) {
      // Direct assign instead of `super(message, { cause })` so we don't
      // require lib.es2022+. Most modern runtimes (Node 18+, recent
      // workerd) accept the second arg, but keeping this manual is the
      // portable form.
      (this as { cause?: unknown }).cause = opts.cause;
    }
  }
}

// ─── Retryable (transient) — call site should retry once before giving up.
//
// These are infra / capacity / network conditions that re-running the
// turn can recover from. They include the CF rollout error that motivated
// this rewrite (mid-turn container kill on wrangler deploy).

/** CF rollout, container OOM, container restart, "Sandbox error" wrapper. */
export class TransientInfraError extends OmaError {}

/** 429 / 503 from a model provider, "rate limit exceeded", "quota exceeded". */
export class RateLimitedError extends OmaError {}

/** DNS, connection refused, fetch failed, request timeouts. */
export class NetworkError extends OmaError {}

/** LLM provider returned a non-2xx with no clearer signal (5xx, malformed). */
export class ModelError extends OmaError {}

// ─── Fatal — retry won't help, surface to user immediately.

/** Agent / environment / vault not found, mis-shaped config, missing field. */
export class ConfigError extends OmaError {}

/** Insufficient balance, plan limit hit, 402 from the billing meter. */
export class BillingError extends OmaError {}

/** 401 / 403 from a model provider or downstream auth gate. */
export class AuthError extends OmaError {}

/** Stable, client-facing classification for a failed harness turn. */
export interface HarnessFailure {
  type:
    | "rate_limited"
    | "network_failed"
    | "infrastructure_failed"
    | "model_failed"
    | "authentication_failed"
    | "billing_failed"
    | "configuration_failed"
    | "harness_turn_failed";
  message: string;
  retryable: boolean;
}

/**
 * Heuristic mapper: native/external error → typed OmaError.
 *
 * Used by boundary wrappers when they don't have enough info to type the
 * error directly. Falls back to the original error if no pattern matches
 * — the caller decides whether to treat unclassified as transient (the
 * current `processUserMessage` policy is retry-by-default).
 *
 * If `err` is already an OmaError, it's returned as-is so wrappers can
 * compose without double-classification.
 */
export function classifyExternalError(err: unknown): OmaError | unknown {
  if (err instanceof OmaError) return err;
  const msg = err instanceof Error ? err.message : String(err);

  // SDK API errors carry a status even when their message has no status text.
  const status = externalHttpStatus(err);
  if (typeof status === "number") {
    if (status === 429) return new RateLimitedError(msg, { cause: err });
    if (status === 401 || status === 403) return new AuthError(msg, { cause: err });
    if (status === 402) return new BillingError(msg, { cause: err });
    if (status === 408) return new NetworkError(msg, { cause: err });
    if (status >= 500 && status <= 599) return new TransientInfraError(msg, { cause: err });
    if (status >= 400 && status <= 499) return new ModelError(msg, { cause: err });
  }

  // CF Containers — the motivating case. "version rollout" is the exact
  // string CF emits when a wrangler deploy kills a container mid-turn;
  // "container to exit", "container is not listening", and the generic
  // "Sandbox error" wrapper all surface from the @cloudflare/sandbox SDK
  // when the underlying container fails for transient reasons.
  if (/version rollout|container to exit|container is not listening|Sandbox error/i.test(msg)) {
    return new TransientInfraError(msg, { cause: err });
  }

  // Rate limits + provider-side capacity exhaustion.
  if (/rate limit|429|quota exceeded/i.test(msg)) {
    return new RateLimitedError(msg, { cause: err });
  }
  if (/503|service unavailable|temporarily unavailable/i.test(msg)) {
    return new TransientInfraError(msg, { cause: err });
  }

  // Network — DNS, TCP, request timeouts.
  if (/timeout|ECONNREFUSED|ETIMEDOUT|fetch failed|network/i.test(msg)) {
    return new NetworkError(msg, { cause: err });
  }

  // Auth — model provider or downstream gate said no.
  if (/unauthorized|forbidden|401|403/i.test(msg)) {
    return new AuthError(msg, { cause: err });
  }

  // Billing — wallet empty, plan exhausted.
  if (/insufficient balance|payment required|402/i.test(msg)) {
    return new BillingError(msg, { cause: err });
  }

  // Config — missing entity in the system catalog. Match phrasing the
  // processUserMessage catch and main worker already use ("Agent not
  // found", "Environment not found", etc.).
  if (/(Agent|Environment|Vault) not found/i.test(msg)) {
    return new ConfigError(msg, { cause: err });
  }

  return err; // unclassified — let caller decide
}

/**
 * Convert an execution-plane error into the portable session-error contract.
 * This deliberately does not schedule a retry: queue/turn ownership remains
 * with the runtime, while clients receive the same error semantics everywhere.
 */
export function describeHarnessFailure(err: unknown): HarnessFailure {
  const explicitRetryable = externalRetryability(err);
  const azureUnavailable = azureUpstreamStatus(err);
  if (azureUnavailable === "503") {
    return {
      type: "model_failed",
      message: "Model service temporarily unavailable (Azure upstream HTTP 503). Please retry.",
      retryable: explicitRetryable !== false,
    };
  }
  const classified = classifyExternalError(err);
  const message = classified instanceof Error ? classified.message : String(classified);
  let type: HarnessFailure["type"] = "harness_turn_failed";
  let retryable = true;

  if (classified instanceof RateLimitedError) type = "rate_limited";
  else if (classified instanceof NetworkError) type = "network_failed";
  else if (classified instanceof TransientInfraError) type = "infrastructure_failed";
  else if (classified instanceof ModelError) {
    type = "model_failed";
    retryable = false;
  } else if (classified instanceof AuthError) {
    type = "authentication_failed";
    retryable = false;
  } else if (classified instanceof BillingError) {
    type = "billing_failed";
    retryable = false;
  } else if (classified instanceof ConfigError) {
    type = "configuration_failed";
    retryable = false;
  }

  if (explicitRetryable === false) retryable = false;
  return { type, message, retryable };
}

function azureUpstreamStatus(error: unknown): string | undefined {
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length > 0) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const candidate = current as {
      cause?: unknown;
      lastError?: unknown;
      responseHeaders?: unknown;
    };
    const headers = candidate.responseHeaders;
    if (headers && typeof headers === "object") {
      for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
        if (name.toLowerCase() === "x-ms-oai-capi-original-status-code" && typeof value === "string") {
          return value;
        }
      }
    }
    pending.push(candidate.cause, candidate.lastError);
  }
  return undefined;
}

/** RetryError wraps the provider APICallError in lastError. */
function externalHttpStatus(error: unknown): number | undefined {
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const candidate = current as { statusCode?: unknown; cause?: unknown; lastError?: unknown };
    if (typeof candidate.statusCode === "number") return candidate.statusCode;
    pending.push(candidate.lastError, candidate.cause);
  }
  return undefined;
}

function externalRetryability(error: unknown): boolean | undefined {
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const candidate = current as { retryable?: unknown; isRetryable?: unknown; cause?: unknown; lastError?: unknown };
    if (typeof candidate.retryable === "boolean") return candidate.retryable;
    if (typeof candidate.isRetryable === "boolean") return candidate.isRetryable;
    pending.push(candidate.lastError, candidate.cause);
  }
  return undefined;
}

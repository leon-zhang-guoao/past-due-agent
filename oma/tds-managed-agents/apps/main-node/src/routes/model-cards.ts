import { bindDecision } from "../lib/node-decisions.js";
import { Hono } from "hono";
import type { Logger } from "@open-managed-agents/observability";
import { randomUUID } from "node:crypto";
import { runInternalModelRequest } from "../lib/internal-model-request-diagnostics.js";
import {
  ModelCardDuplicateModelIdError,
  ModelCardDecisionsConfigurationError,
  validateDecisionsCapability,
  validateDecisionsUrl,
  ModelCardNotFoundError,
  type ModelCardRow,
  type ModelCardService,
} from "@open-managed-agents/model-cards-store";

type Vars = { tenant_id: string; user_id?: string };

const MAX_PROVIDER_ERROR_METADATA_BYTES = 8 * 1024;

async function providerErrorCode(response: Response): Promise<{ error_code?: string; error_type?: string }> {
  const reader = response.clone().body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  try {
    while (bytesRead < MAX_PROVIDER_ERROR_METADATA_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const bounded = value.subarray(0, MAX_PROVIDER_ERROR_METADATA_BYTES - bytesRead);
      chunks.push(bounded);
      bytesRead += bounded.byteLength;
      if (bounded.byteLength < value.byteLength) break;
    }
  } finally {
    // Do not await cancellation of a tee branch: it may wait for the original
    // response branch, which is consumed by the route after diagnostics finish.
    void reader.cancel().catch(() => {});
  }
  let boundedBody = "";
  try {
    boundedBody = new TextDecoder().decode(Buffer.concat(chunks));
    const parsed = JSON.parse(boundedBody) as {
      code?: unknown;
      type?: unknown;
      error?: { code?: unknown; type?: unknown } | string;
    };
    const error = parsed.error && typeof parsed.error === "object" ? parsed.error : {};
    const code = typeof error.code === "string" ? error.code : typeof parsed.code === "string" ? parsed.code : undefined;
    const type = typeof error.type === "string" ? error.type : typeof parsed.type === "string" ? parsed.type : undefined;
    return diagnosticErrorType(code, type);
  } catch { /* Large bodies may truncate before the closing JSON delimiter. */ }
  const code = boundedBody.match(/(?:"code"\s*:\s*")([^"\\]{1,100})(?:")/)?.[1];
  const type = boundedBody.match(/(?:"type"\s*:\s*")([^"\\]{1,100})(?:")/)?.[1];
  return diagnosticErrorType(code, type);
}

function diagnosticErrorType(code?: string, type?: string): { error_code?: string; error_type?: string } {
  return {
    ...(code ? { error_code: code.replace(/[^a-z0-9_.-]/gi, "").slice(0, 100) } : {}),
    ...(type ? { error_type: type.replace(/[^a-z0-9_.-]/gi, "").slice(0, 100) } : {}),
  };
}

/**
 * Adapt a `ModelCardRow` to the public API shape. Drops the row's internal
 * `tenant_id` and converts NULL → undefined for optional fields. Field names
 * are 1:1 with the row otherwise.
 */
function toApiShape(card: ModelCardRow) {
  return {
    id: card.id,
    model_id: card.model_id,
    model: card.model,
    provider: card.provider,
    supports_decisions: card.supports_decisions ?? false,
    decisions_url: card.decisions_url ?? undefined,
    api_key_preview: card.api_key_preview,
    base_url: card.base_url ?? undefined,
    custom_headers: card.custom_headers ?? undefined,
    is_default: card.is_default,
    created_at: card.created_at,
    updated_at: card.updated_at ?? undefined,
    archived_at: card.archived_at,
  };
}

/**
 * Best-effort capability probe for a freshly-created model card. Calls the
 * provider's smallest available endpoint with the user-supplied api_key /
 * base_url / custom_headers and returns ok=true on 2xx, otherwise ok=false
 * with the upstream's own error message.
 *
 * Bounded to 6s for existing formats, 20s for the Responses tool probe.
 * Failures NEVER roll back the card (it's already persisted)
 * — purpose is "tell the user upfront whether their key / endpoint works"
 * rather than discovering at first agent run.
 *
 * Provider routing:
 *   - "ant" / "anthropic" / "ant-compatible"  → POST {base}/v1/messages with
 *       max_tokens: 1, model: <model>, messages: [{role:user, content:"hi"}]
 *   - "oai" / "openai" / "oai-compatible"     → POST {base}/v1/chat/completions
 *       with max_completion_tokens: 16, model: <model>
 *   - "oai-responses-compatible"              → POST {base}/responses
 *       with a required no-op function tool, to verify agent tool calling
 *   - "google" / "gemini"                       → POST {base}/models/{model}:generateContent
 *       with an x-goog-api-key header
 *   - Azure non-v1 endpoints                   → POST {base}/openai/deployments/{model}/chat/completions?api-version=2024-10-21
 *   - anything else                            → ok=null (skipped, can't probe)
 */
async function probeModelCard(opts: {
  provider: string;
  model: string;
  apiKey: string;
  baseUrl: string | null;
  decisionsUrl?: string | null;
  customHeaders: Record<string, string> | null;
  logger?: Logger;
}): Promise<{ ok: boolean; message?: string } | { ok: null; reason: "unsupported_provider" }> {
  const provider = opts.provider.toLowerCase();
  const isAnt = /^(ant|anthropic|ant-compatible)$/.test(provider);
  const isOai = /^(oai|openai|oai-compatible)$/.test(provider);
  const isOaiResponses = provider === "oai-responses-compatible";
  const isAzureOpenAi = /^(azure|azure-oai|azure-openai)$/.test(provider);
  const isGoogle = /^(google|gemini|google-generative-ai)$/.test(provider);
  if (!isAnt && !isOai && !isOaiResponses && !isAzureOpenAi && !isGoogle) return { ok: null, reason: "unsupported_provider" };
  if (isOaiResponses && !opts.baseUrl) {
    return { ok: false, message: "OpenAI Responses-compatible requires a Base URL ending before /responses." };
  }
  if (isAzureOpenAi && !opts.baseUrl) {
    return { ok: false, message: "Azure OpenAI requires Base URL (for example https://<resource>.openai.azure.com/openai/v1)." };
  }

  // Match the runtime provider exactly: a custom base_url is already the
  // complete provider base (and may contain routing segments after /v1), so
  // append only the endpoint. Add /v1 solely for the official defaults.
  const base = opts.baseUrl?.replace(/\/+$/, "");
  const googleModel = opts.model.replace(/^models\//, "");
  const azureDeploymentEndpoint = isAzureOpenAi && base && !/\/openai\/v1$/i.test(base);
  const url = isAnt
    ? `${base ?? "https://api.anthropic.com/v1"}/messages`
    : isOaiResponses
      ? `${base}/responses`
    : azureDeploymentEndpoint
      ? `${base}/openai/deployments/${encodeURIComponent(opts.model)}/chat/completions?api-version=2024-10-21`
      : isOai || isAzureOpenAi
      ? `${base ?? "https://api.openai.com/v1"}/chat/completions`
      : `${base ?? "https://generativelanguage.googleapis.com/v1beta"}/models/${encodeURIComponent(googleModel)}:generateContent`;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(opts.customHeaders ?? {}),
  };
  let body: string;
  if (isAnt) {
    headers["x-api-key"] = opts.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = JSON.stringify({
      model: opts.model,
      max_tokens: 16,
      messages: [{ role: "user", content: "hi" }],
    });
  } else if (isOaiResponses) {
    headers["authorization"] = `Bearer ${opts.apiKey}`;
    body = JSON.stringify({
      model: opts.model,
      input: "hi",
      max_output_tokens: 256,
      tools: [{
        type: "function",
        name: "oma_probe",
        description: "Confirm that function calling works.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        strict: true,
      }],
      tool_choice: "required",
    });
  } else if (isOai) {
    headers["authorization"] = `Bearer ${opts.apiKey}`;
    body = JSON.stringify({
      ...(azureDeploymentEndpoint ? {} : { model: opts.model }),
      max_completion_tokens: 16,
      messages: [{ role: "user", content: "hi" }],
    });
  } else if (isAzureOpenAi) {
    headers["api-key"] = opts.apiKey;
    body = JSON.stringify({
      model: opts.model,
      max_completion_tokens: 16,
      messages: [{ role: "user", content: "hi" }],
    });
  } else {
    headers["x-goog-api-key"] = opts.apiKey;
    body = JSON.stringify({
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      generationConfig: { maxOutputTokens: 16 },
    });
  }

  try {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), isOaiResponses ? 20_000 : 6000);
    let res: Response;
    try {
      const invoke = () => fetch(url, { method: "POST", headers, body, signal: ac.signal });
      res = opts.logger
        ? await runInternalModelRequest({
            operation: "model_card.connectivity_probe",
            operationId: randomUUID(),
            model: { provider: opts.provider, modelId: opts.model },
            modelId: opts.model,
            logger: opts.logger,
            run: invoke,
            resultMetadata: async (response) => ({
              outcome: response.ok ? "success" : "error",
              provider_status: response.status,
              ...(!response.ok ? { error_category: "ProviderHttpError", ...await providerErrorCode(response) } : {}),
              ...(response.headers.get("x-request-id") ? { provider_request_id: response.headers.get("x-request-id")! } : {}),
              ...(response.headers.get("request-id") ? { provider_request_id: response.headers.get("request-id")! } : {}),
            }),
          })
        : await invoke();
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 200 && res.status < 300) {
      if (isOaiResponses) {
        const payload = await res.json().catch(() => null) as {
          output?: Array<{ type?: string; name?: string }>;
        } | null;
        if (!payload?.output?.some((item) => item.type === "function_call" && item.name === "oma_probe")) {
          return { ok: false, message: "Responses endpoint returned 2xx without the required function call." };
        }
      }
      return { ok: true };
    }
    const upstream = await res.text().catch(() => "");
    // Try to extract the structured error.message; fall back to raw body.
    let detail = upstream.slice(0, 240).trim();
    try {
      const j = JSON.parse(upstream) as { error?: { message?: string } | string };
      const m =
        typeof j.error === "string"
          ? j.error
          : typeof j.error === "object" && j.error?.message
            ? j.error.message
            : "";
      if (m) detail = m.slice(0, 240);
    } catch {
      /* keep raw */
    }
    // Some providers return 400 when max_tokens is reached but the model
    // DID respond — treat this as a successful connectivity probe since
    // the provider + model + key are all valid.
    if (res.status === 400 && /max.?tokens|output.?limit|length/i.test(detail)) {
      return { ok: true, message: "Model reachable (truncated due to token limit)." };
    }
    return {
      ok: false,
      message: `Provider returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `Probe failed: ${msg.slice(0, 120)}` };
  }
}

type ProbeOptions = Parameters<typeof probeModelCard>[0];

async function probeDecisions(opts: ProbeOptions & { logger?: Logger }): Promise<{ ok: boolean; message?: string }> {
  if (!opts.decisionsUrl && !opts.baseUrl) return { ok: false, message: "Decisions requires a Base URL or Decisions API URL." };
  const invoke = bindDecision(
    { ...opts, baseUrl: opts.baseUrl ?? "", decisionsUrl: opts.decisionsUrl }, { name: "oma_probe", timeoutMs: 6000, includeHttpErrorDetail: true },
  );
  const result = opts.logger
    ? await runInternalModelRequest({
        operation: "model_card.decisions_probe",
        operationId: randomUUID(),
        model: { provider: opts.provider, modelId: opts.model },
        modelId: opts.model,
        logger: opts.logger,
        run: () => invoke({ input: "The sample is blue.", question: "Is the sample blue?" }),
        resultMetadata: (response) => ({ outcome: response.status === "answered" ? "success" : "error" }),
      })
    : await invoke({ input: "The sample is blue.", question: "Is the sample blue?" });
  return result.status === "answered"
    ? { ok: true }
    : { ok: false, message: result.status === "error" ? result.message : "Decisions endpoint refused the probe." };
}

async function probeCard(opts: ProbeOptions & { supportsDecisions?: boolean; logger?: Logger }) {
  if (!opts.supportsDecisions) return probeModelCard(opts);
  const [generation, decisions] = await Promise.all([probeModelCard(opts), probeDecisions(opts)]);
  return { ...generation, decisions };
}

export function buildModelCardRoutes(deps: { modelCards: ModelCardService; logger?: Logger }) {
  const app = new Hono<{ Variables: Vars }>();
  app.onError((error, c) => {
    if (error instanceof ModelCardDecisionsConfigurationError) {
      return c.json({ error: error.message }, 400);
    }
    throw error;
  });

  // POST /v1/model_cards/probe — standalone connectivity test (no card ID
  // needed). Accepts provider/model/api_key/base_url directly in the body
  // so users can test before creating or while editing.
  app.post("/probe", async (c) => {
    const body = await c.req.json<{
      provider: string;
      model: string;
      api_key: string;
      base_url?: string;
      supports_decisions?: boolean;
      decisions_url?: string | null;
      custom_headers?: Record<string, string>;
    }>();
    if (!body.provider || !body.model || !body.api_key) {
      return c.json({ error: "provider, model, and api_key are required" }, 400);
    }
    validateDecisionsCapability(body.supports_decisions, body.provider);
    validateDecisionsUrl(body.decisions_url, body.provider);
    const result = await probeCard({
      supportsDecisions: body.supports_decisions,
      decisionsUrl: body.decisions_url,
      provider: body.provider,
      model: body.model,
      apiKey: body.api_key,
      baseUrl: body.base_url || null,
      customHeaders: body.custom_headers || null,
      logger: deps.logger,
    });
    return c.json(result);
  });

  // POST /v1/model_cards — create
  app.post("/", async (c) => {
    const t = c.get("tenant_id");
    const body = await c.req.json<{
      model_id: string;
      model?: string;
      provider: string;
      api_key: string;
      base_url?: string;
      supports_decisions?: boolean;
      decisions_url?: string | null;
      custom_headers?: Record<string, string>;
      is_default?: boolean;
    }>();

    if (!body.model_id || !body.provider || !body.api_key) {
      return c.json({ error: "model_id, provider, and api_key are required" }, 400);
    }
    try {
      const card = await deps.modelCards.create({
        tenantId: t,
        modelId: body.model_id,
        supportsDecisions: body.supports_decisions,
        decisionsUrl: body.decisions_url,
        provider: body.provider,
        model: body.model,
        apiKey: body.api_key,
        baseUrl: body.base_url ?? null,
        customHeaders: body.custom_headers ?? null,
        makeDefault: !!body.is_default,
      });
      // Probe the model with a minimal request so the user finds out NOW
      // whether the api_key + base_url + custom_headers actually work.
      const probe = await probeCard({
        supportsDecisions: card.supports_decisions,
        decisionsUrl: card.decisions_url,
        provider: body.provider,
        model: body.model ?? body.model_id,
        apiKey: body.api_key,
        baseUrl: body.base_url ?? null,
        customHeaders: body.custom_headers ?? null,
        logger: deps.logger,
      });
      return c.json({ ...toApiShape(card), probe }, 201);
    } catch (err) {
      if (err instanceof ModelCardDuplicateModelIdError) {
        return c.json({ error: err.message }, 409);
      }
      throw err;
    }
  });

  // GET /v1/model_cards — list (simplified limit+offset pagination)
  app.get("/", async (c) => {
    const t = c.get("tenant_id");

    const limitRaw = c.req.query("limit");
    let limit = 100;
    if (limitRaw) {
      const n = Number(limitRaw);
      if (!Number.isNaN(n) && n >= 1) limit = Math.min(n, 1000);
    }

    const offsetRaw = c.req.query("offset");
    let offset = 0;
    if (offsetRaw) {
      const n = Number(offsetRaw);
      if (!Number.isNaN(n) && n >= 0) offset = n;
    }

    const items: ModelCardRow[] = [];
    let cursor: string | undefined;
    let skipped = 0;
    do {
      const page = await deps.modelCards.listPage({ tenantId: t, limit, cursor });
      for (const card of page.items) {
        if (card.archived_at !== null) continue;
        if (skipped < offset) {
          skipped++;
          continue;
        }
        items.push(card);
        if (items.length > limit) break;
      }
      cursor = page.nextCursor;
    } while (cursor && items.length <= limit);

    const sliced = items.slice(0, limit);
    const hasMore = items.length > limit;
    return c.json({ data: sliced.map(toApiShape), has_more: hasMore });
  });

  // GET /v1/model_cards/:id — get single
  app.get("/:id", async (c) => {
    const t = c.get("tenant_id");
    const card = await deps.modelCards.get({
      tenantId: t,
      cardId: c.req.param("id"),
    });
    if (!card) return c.json({ error: "Model card not found" }, 404);
    return c.json(toApiShape(card));
  });

  // POST /v1/model_cards/:id — update
  app.post("/:id", async (c) => {
    const t = c.get("tenant_id");
    const id = c.req.param("id");
    const body = await c.req.json<{
      model_id?: string;
      model?: string;
      provider?: string;
      api_key?: string;
      base_url?: string | null;
      supports_decisions?: boolean;
      decisions_url?: string | null;
      custom_headers?: Record<string, string> | null;
      is_default?: boolean;
    }>();
    try {
      const updated = await deps.modelCards.update({
        tenantId: t,
        cardId: id,
        modelId: body.model_id,
        model: body.model,
        supportsDecisions: body.supports_decisions,
        decisionsUrl: body.decisions_url,
        provider: body.provider,
        baseUrl: body.base_url === undefined
          ? undefined
          : (body.base_url || null),
        customHeaders: body.custom_headers === undefined
          ? undefined
          : (body.custom_headers || null),
        apiKey: body.api_key,
        isDefault: body.is_default,
      });
      return c.json(toApiShape(updated));
    } catch (err) {
      if (err instanceof ModelCardNotFoundError) {
        return c.json({ error: "Model card not found" }, 404);
      }
      if (err instanceof ModelCardDuplicateModelIdError) {
        return c.json({ error: err.message }, 409);
      }
      throw err;
    }
  });

  // DELETE /v1/model_cards/:id — delete
  app.delete("/:id", async (c) => {
    const t = c.get("tenant_id");
    const id = c.req.param("id");
    try {
      await deps.modelCards.delete({ tenantId: t, cardId: id });
      return c.json({ type: "model_card_deleted", id });
    } catch (err) {
      if (err instanceof ModelCardNotFoundError) {
        return c.json({ error: "Model card not found" }, 404);
      }
      throw err;
    }
  });

  // POST /v1/model_cards/:id/probe — test connectivity + model availability
  app.post("/:id/probe", async (c) => {
    const t = c.get("tenant_id");
    const id = c.req.param("id");
    const body = await c.req.json<{
      provider?: string;
      model?: string;
      base_url?: string | null;
      supports_decisions?: boolean;
      decisions_url?: string | null;
      custom_headers?: Record<string, string> | null;
    }>().catch(() => ({} as Partial<ModelCardRow>));
    const card = await deps.modelCards.get({ tenantId: t, cardId: id });
    if (!card) return c.json({ error: "Model card not found" }, 404);
    const apiKey = await deps.modelCards.getApiKey({ tenantId: t, cardId: id });
    if (!apiKey) return c.json({ error: "API key not found" }, 404);
    const provider = body.provider ?? card.provider;
    const model = body.model ?? card.model;
    const baseUrl = body.base_url === undefined ? card.base_url : body.base_url;
    const decisionsUrl = body.decisions_url === undefined ? card.decisions_url : body.decisions_url;
    const supportsDecisions = body.supports_decisions === undefined
      ? provider === card.provider && model === card.model
        && baseUrl?.replace(/\/+$/, "") === card.base_url?.replace(/\/+$/, "")
        && decisionsUrl === card.decisions_url && card.supports_decisions
      : body.supports_decisions;
    validateDecisionsCapability(supportsDecisions, provider);
    validateDecisionsUrl(decisionsUrl, provider);
    const result = await probeCard({
      supportsDecisions,
      decisionsUrl,
      provider,
      model,
      apiKey,
      baseUrl,
      customHeaders: body.custom_headers === undefined ? card.custom_headers : body.custom_headers,
      logger: deps.logger,
    });
    return c.json(result);
  });

  // GET /v1/model_cards/:id/key — internal: get actual API key
  app.get("/:id/key", async (c) => {
    const t = c.get("tenant_id");
    const id = c.req.param("id");
    const apiKey = await deps.modelCards.getApiKey({ tenantId: t, cardId: id });
    if (apiKey === null) return c.json({ error: "Key not found" }, 404);
    return c.json({ api_key: apiKey });
  });

  return app;
}

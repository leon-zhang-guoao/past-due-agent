import { isDefaultContextRejection, resolveDefaultContextBudget, withDefaultContextBudget } from "./default-context-budget";
import { knownModelContextWindowTokens, resolveModelCapabilities } from "./shared/model-capabilities";
import { withReadImageBudget } from "./shared/read-images";
import { Output, hasToolCall, jsonSchema, streamText, stepCountIs, wrapLanguageModel } from "ai";
import type { ContentPart, ModelMessage, LanguageModel, SystemModelMessage } from "ai";
import type { HarnessInterface, HarnessContext, HarnessRuntime, FileResolver } from "./interface";
import type { SessionEvent, ContentBlock, AgentToolUseEvent, UserMessageEvent } from "@open-managed-agents/shared";
import { generateEventId, classifyExternalError, ModelError } from "@open-managed-agents/shared";
import { loadDefaultContext } from "./default-context-checkpoint";
import { eventsToMessagesAsync } from "../runtime/history";
import { SummarizeCompactionStrategy, resolveCompactionStrategy } from "./compaction";
import type { CompactionStrategy } from "./compaction";
import { llmLoggingMiddleware, llmLogKey } from "./llm-logging-middleware";
import { createToolResultProjection } from "./tool-result-projection";
import { emitToolCallEvent, emitToolResultEvent } from "./shared/tool-event-bridge";
import { raceWithAbort } from "./shared/abort";
import { responsePresentationGuidance } from "./platform-guidance";
import { logAgentRuntime } from "./runtime-log";
import { summarizeModelRequestError } from "./shared/model-request-observer";
export { isBuiltinTool } from "./shared/tool-event-bridge";

const MCP_FALLBACK_EXECUTE_TIMEOUT_MS = 30_000;
const LENGTH_RETRY_MIN_INPUT_TOKENS = 16_384;

async function consumeStreamUntilAbort(
  consume: () => PromiseLike<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  await raceWithAbort(consume(), signal);
}

/**
 * A Console command, not an ordinary natural-language request. The command
 * still enters the durable conversation as `user.message`, but the harness
 * enforces the presentation tool at the provider boundary so rendering does
 * not depend on the model independently deciding to call a tool.
 */
export function presentationToolChoiceFor(
  userMessage: UserMessageEvent,
  tools: Record<string, unknown> | undefined,
  force = true,
): { type: "tool"; toolName: "present_response_blocks" } | undefined {
  const action = (userMessage.metadata as {
    presentation?: { action?: unknown };
  } | undefined)?.presentation?.action;
  return force && action === "render_latest_response" && tools?.present_response_blocks
    ? { type: "tool", toolName: "present_response_blocks" }
    : undefined;
}

export function isPresentationRenderCommand(userMessage: UserMessageEvent): boolean {
  return (userMessage.metadata as {
    presentation?: { action?: unknown };
  } | undefined)?.presentation?.action === "render_latest_response";
}

/**
 * Explicit rendering is user-initiated, but it should not become an
 * open-ended model judgement call. Detect only durable, structured response
 * shapes that an installed renderer can meaningfully enhance. Prose remains
 * Markdown and does not trigger a cosmetic model turn.
 */
export function latestResponseHasRenderableData(events: readonly SessionEvent[]): boolean {
  const latestMessage = [...events].reverse().find((event) => event.type === "agent.message") as
    | { content?: ContentBlock[] }
    | undefined;
  const text = latestMessage?.content
    ?.filter((block): block is Extract<ContentBlock, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    ?? "";

  // A Markdown table with a header, separator, and at least one data row.
  if (/^\s*\|[^\n]+\|\s*\n\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*\n\s*\|[^\n]+\|/m.test(text)) return true;
  // Explicit JSON and delimited data fences avoid treating arbitrary code as
  // data that deserves a presentation.
  if (/```json\s*\n\s*[\[{]/i.test(text)) return true;
  if (/```(?:csv|tsv)\s*\n[^\n]+\n[^\n]+/i.test(text)) return true;
  // A compact narrative can contain chart-ready observations without a
  // Markdown table. Require multiple measured values plus a relationship cue
  // so incidental dates, IDs, and error codes do not trigger a model turn.
  const unitBearingValues = text.match(/(?:[$€£¥]\s*-?\d[\d,]*(?:\.\d+)?|-?\d[\d,]*(?:\.\d+)?\s*(?:%|percent\b|million\b|billion\b|[kmb]\b|万|亿))/gi) ?? [];
  if (unitBearingValues.length >= 2) return true;
  const measuredValues = text.match(/(?<![A-Za-z0-9])(?:[$€£¥]\s*)?-?\d[\d,]*(?:\.\d+)?\s*(?:%|percent|million|billion|[kmb]\b|万|亿)?/gi) ?? [];
  if (measuredValues.length >= 2
    && /\b(?:trend|grew|growth|declined|compare|comparison|share|distribution|revenue|sales|quarter|month|year|q[1-4])\b|趋势|增长|下降|对比|比较|占比|分布|收入|销售|季度|月份|年度/i.test(text)) return true;
  return false;
}

/**
 * `Render latest response` is a terminal Console command, rather than an
 * open-ended agent turn.  Some OpenAI-compatible providers expose the tool
 * call in `toolCalls` but omit it from the aggregate `toolResults`, even
 * though the SDK has already executed the tool.  The generic fallback below
 * would otherwise execute it again and recursively re-run the same command.
 */
export function shouldFinishPresentationRenderCommand(
  userMessage: UserMessageEvent,
  toolCalls: ReadonlyArray<{ toolName?: unknown }> | undefined,
): boolean {
  return isPresentationRenderCommand(userMessage)
    && Boolean(toolCalls?.some((call) => call.toolName === "present_response_blocks"));
}

/** Stop the model loop only after presentation delivery, not after a rejected
 * presentation tool call. This preserves the model's ability to repair a
 * malformed block while preventing a successful presentation from being
 * followed by another presentation in the same turn. */
export function presentationToolDelivered({
  steps,
}: {
  steps: ReadonlyArray<{
    toolCalls?: ReadonlyArray<{ toolName?: unknown }>;
    toolResults?: ReadonlyArray<{ toolName?: unknown; output?: unknown }>;
  }>;
}): boolean {
  const lastStep = steps[steps.length - 1];
  if (!lastStep?.toolCalls?.some((call) => call.toolName === "present_response_blocks")) return false;
  return Boolean(lastStep.toolResults?.some((result) => {
    if (result.toolName !== "present_response_blocks") return false;
    const output = result.output;
    if (typeof output === "string") return output.startsWith("Presentation delivered");
    if (isRecord(output) && typeof output.value === "string") {
      return output.value.startsWith("Presentation delivered");
    }
    return false;
  }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Ask OMA lives in main-node, but its private diagnostic Session runs through
// this shared default harness. Keep the provider-enforced shape here so Azure
// / OpenAI compatible models cannot fall back to merely echoing the evidence
// envelope. The main-node report normalizer remains the authoritative parser.
const ASK_OMA_DIAGNOSTIC_OUTPUT = Output.object({
  name: "ask_oma_diagnostic_report",
  description: "An evidence-backed Ask OMA diagnostic report",
  schema: jsonSchema({
    type: "object",
    additionalProperties: false,
    required: ["schema_version", "summary", "observations", "hypotheses", "recommendations", "limitations"],
    properties: {
      schema_version: { type: "string", const: "oma.ask-oma-diagnostic-report.v1" },
      summary: { type: "string" },
      observations: { type: "array", items: { type: "object", additionalProperties: false, required: ["statement", "evidence_refs"], properties: { statement: { type: "string" }, evidence_refs: { type: "array", items: { type: "string" } } } } },
      hypotheses: { type: "array", items: { type: "object", additionalProperties: false, required: ["hypothesis", "confidence", "evidence_refs", "counter_evidence", "next_verification"], properties: { hypothesis: { type: "string" }, confidence: { type: "string", enum: ["high", "medium", "low"] }, evidence_refs: { type: "array", items: { type: "string" } }, counter_evidence: { type: "array", items: { type: "string" } }, next_verification: { type: "string" } } } },
      recommendations: { type: "array", items: { type: "object", additionalProperties: false, required: ["action", "rationale", "evidence_refs"], properties: { action: { type: "string" }, rationale: { type: "string" }, evidence_refs: { type: "array", items: { type: "string" } } } } },
      limitations: { type: "array", items: { type: "string" } },
    },
  }),
});

export class DefaultHarness implements HarnessInterface {
  constructor(private readonly options: { budgetModelRequests?: boolean } = {}) {}

  /**
   * Compaction strategy resolved from agent config. Cached on the harness
   * instance so shouldCompact / compact (which don't get ctx) can use it.
   * Set in run() before any compaction hook fires.
   */
  private compactionStrategy: CompactionStrategy = new SummarizeCompactionStrategy();

  async run(ctx: HarnessContext, fallbackDepth = 0, forcePresentationTool = true, lengthRetryDepth = 0): Promise<void> {
    const { agent, userMessage, runtime, tools: configuredTools, model, systemPrompt } = ctx;
    const toolResultProjection = runtime.toolResultLog && createToolResultProjection(runtime.toolResultLog, configuredTools);
    const tools = toolResultProjection
      ? { ...configuredTools, [toolResultProjection.toolName]: toolResultProjection.readTool }
      : configuredTools;

    // Resolve compaction params from agent config. Strategy class is
    // selectable via `agent.metadata.compaction_strategy` (defaults to
    // "summarize" for backward compat); shared knobs (tail, trigger
    // fraction) apply to whichever strategy is picked.
    const meta = (agent.metadata ?? {}) as Record<string, unknown>;
    const triggerFraction = typeof meta.compaction_trigger_fraction === "number"
      ? meta.compaction_trigger_fraction as number
      : undefined;
    const tailMinTokens = typeof meta.compaction_tail_min_tokens === "number"
      ? meta.compaction_tail_min_tokens as number
      : undefined;
    const tailMaxTokens = typeof meta.compaction_tail_max_tokens === "number"
      ? meta.compaction_tail_max_tokens as number
      : undefined;
    const tailMinMessages = typeof meta.compaction_tail_min_messages === "number"
      ? meta.compaction_tail_min_messages as number
      : undefined;
    const strategyName = typeof meta.compaction_strategy === "string"
      ? meta.compaction_strategy as string
      : undefined;
    this.compactionStrategy = resolveCompactionStrategy(strategyName, {
      tailMinTokens,
      tailMaxTokens,
      tailMinMessages,
      triggerFraction,
    });

    // --- Harness decides HOW to deliver context to the model ---

    // 1. Compaction check: ask the harness's own shouldCompact + compact
    // hooks. Default impls live below the class. Custom harnesses override.
    // compact() persists its product as a agent.thread_context_compacted
    // event with summary — derive() then sees the boundary and serves the
    // summarized view from this turn forward (NOT recomputed per turn).
    const allEvents = runtime.history.getEvents();
    if (isPresentationRenderCommand(userMessage)) {
      if (!tools?.present_response_blocks) {
        runtime.broadcast({
          type: "session.warning",
          source: "presentation_command",
          message: "Response rendering is not configured for this Agent. Enable at least one response renderer in Advanced configuration.",
        } as SessionEvent);
        return;
      }
      if (!latestResponseHasRenderableData(allEvents)) {
        runtime.broadcast({
          type: "session.warning",
          source: "presentation_command",
          message: "The latest response does not contain structured data to render. It remains available as Markdown.",
        } as SessionEvent);
        return;
      }
    }
    const capabilities = resolveModelCapabilities(model);
    const estimatedWindow = knownModelContextWindowTokens(model);
    const budget = this.options.budgetModelRequests
      ? resolveDefaultContextBudget(meta, estimatedWindow, capabilities)
      : undefined;
    const ctxWindow = budget?.contextWindow ?? estimatedWindow ?? 200_000;
    const restoredContext = budget ? await loadDefaultContext(runtime, allEvents) : undefined;
    if (!restoredContext && this.shouldCompact && this.compact && this.shouldCompact(allEvents, { contextWindowTokens: ctxWindow })) {
      try {
        await this.compact(allEvents, runtime, {
          model: budget ? withDefaultContextBudget(model, budget, runtime, undefined, undefined, undefined, ctx.session_id) : model,
          systemPrompt, tools, sessionId: ctx.session_id,
        });
      } catch (err) {
        // Compaction is best-effort. Log and continue — the next turn will
        // try again. Don't fail the whole turn over a summarize error.
        const details = summarizeModelRequestError(err);
        logAgentRuntime("warn", "agent.compaction.failed", "Compaction failed", {
          session_id: ctx.session_id,
          error_class: details.errorClass,
          ...(details.status ? { provider_http_status: details.status } : {}),
          ...(details.requestId ? { provider_request_id: details.requestId } : {}),
          ...(details.code ? { provider_error_code: details.code } : {}),
        });
      }
    }

    // 2. Derive ModelMessage[] from events. Default = eventsToMessagesAsync
    // (strict bijection inverse of write-side, with boundary handling +
    // async file_id → bytes resolution via ctx.fileFetcher). Custom harnesses
    // can override for sliding-window / RAG / etc. — the await unwraps either
    // sync or async overrides so existing implementations keep working.
    const contextEvents = restoredContext?.events ?? runtime.history.getEvents();
    const messages = this.deriveModelContext
      ? await this.deriveModelContext(contextEvents, { fileFetcher: ctx.fileFetcher })
      : await eventsToMessagesAsync(contextEvents, ctx.fileFetcher);

    // 3. Apply provider-specific cache strategy. Anthropic: tag system block
    // + last tool + last message + (optional) one mid-conversation breakpoint
    // for long turns. Other providers: no-op (OpenAI prompt caching is
    // automatic; Google uses cachedContent; MiniMax TBD).
    //
    // AI SDK doesn't expose a provider-agnostic cache abstraction — each
    // provider exposes its own knobs via providerOptions. We branch on
    // model.provider here. To add OpenAI/Gemini cache support later, extend
    // the strategy table below; the harness loop above doesn't change.
    const presentationSystemPrompt = tools?.present_response_blocks
      ? `${systemPrompt}\n\n${responsePresentationGuidance}`
      : systemPrompt;
    const cached = applyProviderCacheStrategy(model, presentationSystemPrompt, tools, messages);
    const finalMessages = cached.messages;

    // 4. Resolve model id (used by per-step span events emitted via the
    //    streamText `start-step`/`finish-step` chunk + onStepFinish hooks).
    //    The OUTER span.model_request_start/end pair around streamText() that
    //    used to live here was removed: ai-sdk's streamText loops internally
    //    (one call per tool round-trip), so a single outer span hid the actual
    //    per-call timing + per-call usage that Anthropic's Managed Agents wire
    //    spec exposes.
    const modelId = typeof agent.model === "string" ? agent.model : agent.model.id;

    // 5. Run agent loop with retry + timeout + prompt caching.
    //
    // Streaming mode: streamText emits text-delta chunks via onChunk as
    // tokens arrive. We forward each delta through `runtime.broadcastChunk`
    // (broadcast + persist to streams table; NOT to events log) so chatbot
    // clients see live token-by-token rendering.
    //
    // Message boundary: one logical "message" = one step's text part.
    // We mint a fresh `currentMessageId` lazily on first text-delta of
    // each step, broadcast a stream_start, accumulate chunks, then on
    // onStepFinish (which still owns the persisted `agent.message`)
    // broadcast stream_end with the same id and finalize the stream
    // row. The same id lands on the `agent.message` event so clients
    // can swap chunk display for canonical content.
      // Single-attempt model call. Retry/keepAlive/permanent-stall logic
      // moved out to runtime/turn-runtime.ts (Primitive 1). Caller decides
      // whether to retry on TurnAborted; default-loop just runs the model
      // once and propagates errors. Stale-chunk detection stays here
      // because it needs direct access to streamText's onChunk timing —
      // turn-runtime would need a chunk-arrival callback to do it from
      // outside, which is more plumbing for marginal gain.
      const result = await (async () => {
      let currentMessageId: string | null = null;
      // Per-step thinking and tool-input streams keyed by the AI SDK
      // chunk's id (reasoning) or toolCallId (tool input). Multiple
      // can be in flight simultaneously within one step (parallel
      // tool calls). Cleared between steps via onStepFinish, but the
      // canonical event landing is what tells the client to swap.
      const liveThinking = new Set<string>();
      const liveToolInput = new Set<string>();

      // Per-step model_request span pair. We hook ai-sdk's
      // `experimental_onStepStart` (fires before each provider call) to mint
      // an id + broadcast span.model_request_start, and pair via
      // model_request_start_id from onStepFinish / onError / onAbort.
      // The `experimental_` prefix means vercel-ai may rename / change
      // signature without notice; pin the ai-sdk version on dep upgrade.
      // Anthropic's Managed Agents wire spec uses one pair per actual
      // model call (not per streamText loop), which is what this gives us.
      //
      // OMA extension: between start and end we also emit
      // span.model_first_token at the first chunk of each step (any chunk
      // type counts — text, reasoning, tool-input). Splits the bar into
      // TTFT vs generation in the timeline. `stepSawFirstChunk` is the
      // per-step latch; reset on each onStepStart.
      let stepStartId: string | null = null;
      let stepSawFirstChunk = false;
      let stepStartedAt = 0;
      let stepFirstTokenAt: number | undefined;
      // A provider may continue delivering chunks after it has ignored the
      // caller's abort signal. Once the turn has been abandoned, suppress
      // those late callbacks so they cannot write output into a later turn.
      let streamAbandoned = false;
      let providerError: unknown;

      const endAbortedStep = () => {
        if (!stepStartId) return;
        const elapsedMs = Math.max(0, performance.now() - stepStartedAt);
        runtime.broadcast({
          type: "span.model_request_end",
          model: modelId,
          model_request_start_id: stepStartId,
          finish_reason: "aborted",
          final_text_length: 0,
          is_error: false,
          ...(llmLogCtx
            ? { body_r2_key: llmLogKey(llmLogCtx.tenant_id, llmLogCtx.session_id, stepStartId) }
            : {}),
        });
        logAgentRuntime("info", "model.request", "Model request completed", {
          session_id: ctx.session_id, model_request_id: stepStartId, model: modelId,
          provider: (model as { provider?: string }).provider ?? "unknown", outcome: "aborted", elapsed_ms: elapsedMs,
          ...(stepFirstTokenAt === undefined ? {} : { time_to_first_token_ms: Math.max(0, stepFirstTokenAt - stepStartedAt) }),
        });
        stepStartId = null;
      };

      const streamStartedAt = Date.now();
      logAgentRuntime("info", "model.stream.started", "Model stream started", { model: modelId, message_count: finalMessages.length, tool_count: Object.keys(cached.tools ?? {}).length });

      // LLM full-body logging: wrap the model so every provider call's
      // request + response is teed to R2 keyed by the per-step span
      // event id. When env.llmLog is absent (test harnesses, non-CF),
      // we skip the wrap entirely so the model object passes through.
      // The spanIdResolver closure reads `stepStartId`, which AI SDK
      // mints in experimental_onStepStart (called BEFORE the provider
      // doStream call) — so the middleware always sees the right id at
      // wrapStream invocation time.
      // Note: wrapLanguageModel only accepts LanguageModelV3 instances
      // (not the LanguageModel union which includes string ids). All
      // resolveModel returns are V3 instances; cast through unknown to
      // satisfy the wrapper's narrower type without runtime conversion.
      const llmLogCtx = ctx.env.llmLog;
      const wrappedModel: LanguageModel = llmLogCtx
        ? (wrapLanguageModel({
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            model: model as any,
            middleware: llmLoggingMiddleware({
              tenant_id: llmLogCtx.tenant_id,
              session_id: llmLogCtx.session_id,
              r2: llmLogCtx.r2,
              spanIdResolver: () => stepStartId,
            }),
          }) as unknown as LanguageModel)
        : model;

      try {
      // Force only the command's first provider request. Some
      // OpenAI-compatible gateways return an empty `stop` response for a
      // forced tool, so that first request gets one unforced fallback below.
      // A successful presentation is terminal and is handled after the
      // stream completes; it never asks the model for a cosmetic conclusion.
      const presentationToolChoice = presentationToolChoiceFor(
        userMessage,
        cached.tools,
        forcePresentationTool && fallbackDepth === 0,
      );
      const isPresentationCommand = isPresentationRenderCommand(userMessage);
      const r = streamText({
      model: withReadImageBudget(budget ? withDefaultContextBudget(wrappedModel, budget, runtime, model, restoredContext, () => stepStartId, ctx.session_id) : wrappedModel),
      // Empty system prompt → omit entirely. Anthropic's API rejects an
      // empty `system` block ("system: text content blocks must be non-
      // empty"); the AI SDK forwards the empty string as a block instead
      // of skipping it. Pass undefined so the SDK omits the field.
      system: cached.system && (typeof cached.system !== "string" || cached.system.length > 0)
        ? cached.system
        : undefined,
      messages: finalMessages,
      ...(toolResultProjection ? {
        prepareStep: async ({ messages }) => ({ messages: await toolResultProjection.project(messages) }),
      } : {}),
      tools: cached.tools,
      ...(presentationToolChoice ? { toolChoice: presentationToolChoice } : {}),
      ...(agent.metadata?.ask_oma_diagnostic === true
        ? { output: ASK_OMA_DIAGNOSTIC_OUTPUT }
        : {}),
      // A response-render command is complete once its presentation event is
      // delivered. Do not ask the model for a cosmetic follow-up text turn:
      // the event already contains ordered Markdown blocks and extension
      // fallbacks, and some OpenAI-compatible providers return an empty stop
      // on that unnecessary continuation.
      // A presentation is a terminal side effect for this turn. Stop after
      // the first successful tool step even when the model chose to present
      // during an ordinary attachment analysis, otherwise it may emit the
      // same presentation again after seeing "Presentation delivered".
      // The SDK can continue when an error chunk follows a completed tool
      // call. A streamed context rejection after output is terminal.
      stopWhen: [
        () => budget !== undefined && isDefaultContextRejection(providerError),
        presentationToolDelivered,
        stepCountIs(100),
      ],
      abortSignal: runtime.abortSignal,

      onChunk: ({ chunk }) => {
        if (streamAbandoned) return;
        // First chunk of this step → emit span.model_first_token. Pair via
        // model_request_start_id so consumers can split TTFT (start →
        // first_token) from generation (first_token → end). Any chunk
        // counts: text-delta, reasoning-delta, or tool-input-start —
        // whichever fires first signals "the model has begun responding".
        if (!stepSawFirstChunk && stepStartId) {
          stepSawFirstChunk = true;
          stepFirstTokenAt = performance.now();
          runtime.broadcast({
            type: "span.model_first_token",
            model: modelId,
            model_request_start_id: stepStartId,
          });
        }

        if (chunk.type === "text-delta") {
          if (!currentMessageId) {
            currentMessageId = generateEventId();
            // Fire-and-forget: AI SDK doesn't await onChunk. The stream_start
            // event lands at clients via WS broadcast before chunks via the
            // same single-threaded DO send queue.
            void runtime.broadcastStreamStart(currentMessageId);
          }
          void runtime.broadcastChunk(currentMessageId, chunk.text);
        } else if (chunk.type === "reasoning-delta") {
          // AI SDK assigns a stable id per reasoning block. Use it as
          // the thinking_id so the client can correlate with the
          // matching agent.thinking event landing in onStepFinish.
          const tid = (chunk as { id: string; text: string }).id;
          if (!liveThinking.has(tid)) {
            liveThinking.add(tid);
            void runtime.broadcastThinkingStart(tid);
          }
          void runtime.broadcastThinkingChunk(tid, (chunk as { text: string }).text);
        } else if (chunk.type === "tool-input-start") {
          // toolCallId here matches the eventual tool-call's id, which
          // becomes agent.tool_use.id. Same correlation contract.
          const c = chunk as { id: string; toolName: string };
          if (!liveToolInput.has(c.id)) {
            liveToolInput.add(c.id);
            void runtime.broadcastToolInputStart(c.id, c.toolName);
          }
        } else if (chunk.type === "tool-input-delta") {
          const c = chunk as { id: string; delta: string };
          if (!liveToolInput.has(c.id)) {
            // Some providers skip the start event; mint lazily.
            liveToolInput.add(c.id);
            void runtime.broadcastToolInputStart(c.id);
          }
          void runtime.broadcastToolInputChunk(c.id, c.delta);
        }
      },

      // experimental_: vercel-ai may rename / change signature without
      // notice. Pin ai-sdk version on dep upgrade. The stable alternative
      // (consume `result.fullStream` for `start-step` chunks) requires
      // intercepting the iterator; this is materially simpler.
      experimental_onStepStart: () => {
        if (streamAbandoned) return;
        stepStartId = generateEventId();
        stepStartedAt = performance.now();
        stepFirstTokenAt = undefined;
        stepSawFirstChunk = false;
        runtime.broadcast({
          type: "span.model_request_start",
          id: stepStartId,
          model: modelId,
        });
        logAgentRuntime("info", "model.request", "Model request started", {
          session_id: ctx.session_id, model_request_id: stepStartId, model: modelId,
          provider: (model as { provider?: string }).provider ?? "unknown", outcome: "started",
        });
      },

      onStepFinish: async (step) => {
        if (streamAbandoned) return;
        // Match the SDK's toResponseMessages: assistant parts retain their
        // relative order, then client-executed results form the tool message.
        // Execution can finish A before call C arrives; persisting that raw
        // interleaving would reconstruct a different (and invalid) prompt.
        const parts = step.content as ReadonlyArray<ContentPart<any>>;
        const isResult = (part: ContentPart<any>) => part.type === "tool-result" || part.type === "tool-error";
        const historyParts = [...parts.filter((part) => !isResult(part)), ...parts.filter(isResult)];
        for (const part of historyParts) {
          switch (part.type) {
            case "reasoning": {
              // AI SDK reasoning parts in step.content[] don't carry the
              // chunk id directly, but onChunk minted at most one stream
              // per step in practice. Drain whichever streams are live so
              // the client closes their pulsing bubbles. The canonical
              // agent.thinking carries thinking_id only when we can
              // correlate (single-stream case); multi-stream steps just
              // see the stream_end + a thinking event without correlation
              // (renderer falls back to dropping all live streams when
              // any thinking lands — see frontend).
              const partWithId = part as { type: "reasoning"; text: string; id?: string; providerMetadata?: unknown };
              const tid = partWithId.id ?? (liveThinking.size === 1 ? [...liveThinking][0] : undefined);
              if (tid) {
                await runtime.broadcastThinkingEnd(tid, "completed");
                liveThinking.delete(tid);
              }
              runtime.broadcast({
                type: "agent.thinking",
                text: part.text,
                providerOptions: part.providerMetadata as Record<string, unknown> | undefined,
                ...(tid ? { thinking_id: tid } : {}),
              } as SessionEvent);
              break;
            }
            case "text": {
              // Trim trailing whitespace at write time. Anthropic's @ai-sdk
              // provider trims the LAST text of the LAST assistant message
              // before sending; without our normalization, the same stored
              // assistant text would render with vs. without `\n` depending on
              // whether it's the tail of the conversation, busting the cache
              // on the next turn.
              const messageId = currentMessageId ?? generateEventId();
              if (currentMessageId) {
                await runtime.broadcastStreamEnd(currentMessageId, "completed");
              }
              runtime.broadcast({
                type: "agent.message",
                message_id: messageId,
                content: [{ type: "text", text: part.text.replace(/\s+$/, "") }],
              } as SessionEvent);
              currentMessageId = null; // reset for next step
              break;
            }
            case "tool-call": {
              const partTC = part as { type: "tool-call"; toolCallId: string };
              if (liveToolInput.has(partTC.toolCallId)) {
                await runtime.broadcastToolInputEnd(partTC.toolCallId, "completed");
                liveToolInput.delete(partTC.toolCallId);
              }
              emitToolCallEvent(runtime, tools, part, {
                internalTool: part.toolName === toolResultProjection?.toolName,
              });
              break;
            }
            case "tool-result":
            case "tool-error":
              emitToolResultEvent(runtime, part);
              break;
            // source / file / tool-approval-request: not produced by current
            // tool surface; intentionally skipped. Add cases here if those
            // become reachable — the bijection requires every part write a
            // matching wire event.
          }
        }
        // Defensive: any thinking/tool-input streams that didn't pair
        // with a step.content entry get aborted so the client doesn't
        // leave bubbles spinning forever.
        for (const tid of liveThinking) {
          await runtime.broadcastThinkingEnd(tid, "aborted");
        }
        liveThinking.clear();
        for (const tid of liveToolInput) {
          await runtime.broadcastToolInputEnd(tid, "aborted");
        }
        liveToolInput.clear();

        if (providerError !== undefined) return;

        // Per-step span.model_request_end. Carries this step's usage and
        // finishReason — Anthropic's wire format puts model_usage at this
        // granularity (per actual model API call), not aggregated across
        // the whole streamText loop. Pair via model_request_start_id so
        // consumers don't have to FIFO-match.
        const stepText = (step.content as ReadonlyArray<{ type: string; text?: string }>)
          .filter((p) => p.type === "text")
          .map((p) => p.text ?? "")
          .join("");
        const providerResponseId = (step.response as { id?: string } | undefined)?.id;
        // body_r2_key: pointer to the R2-persisted full request/response
        // for this provider call. Computable from session_id + event_id
        // at read time; we surface it on the event so consumers don't
        // have to know the key layout. Absent when llm logging is off.
        const bodyR2Key = llmLogCtx
          ? llmLogKey(llmLogCtx.tenant_id, llmLogCtx.session_id, stepStartId ?? "")
          : undefined;
        runtime.broadcast({
          type: "span.model_request_end",
          model: modelId,
          model_request_start_id: stepStartId ?? undefined,
          provider_response_id: providerResponseId,
          model_usage: step.usage ? {
            input_tokens: step.usage.inputTokens ?? 0,
            output_tokens: step.usage.outputTokens ?? 0,
            cache_read_input_tokens: step.usage.inputTokenDetails?.cacheReadTokens ?? 0,
            cache_creation_input_tokens: step.usage.inputTokenDetails?.cacheWriteTokens ?? 0,
          } : undefined,
          finish_reason: step.finishReason,
          final_text_length: stepText.length,
          is_error: false,
          ...(bodyR2Key ? { body_r2_key: bodyR2Key } : {}),
        });
        logAgentRuntime("info", "model.request", "Model request completed", {
          session_id: ctx.session_id, model_request_id: stepStartId, model: modelId,
          provider: (model as { provider?: string }).provider ?? "unknown", outcome: "success",
          elapsed_ms: Math.max(0, performance.now() - stepStartedAt),
          ...(stepFirstTokenAt === undefined ? {} : { time_to_first_token_ms: Math.max(0, stepFirstTokenAt - stepStartedAt) }),
          finish_reason: step.finishReason,
          ...(step.usage ? { input_tokens: step.usage.inputTokens, output_tokens: step.usage.outputTokens } : {}),
          ...(step.usage?.inputTokenDetails?.cacheReadTokens === undefined ? {} : { cache_read_input_tokens: step.usage.inputTokenDetails.cacheReadTokens }),
          ...(step.usage?.inputTokenDetails?.cacheWriteTokens === undefined ? {} : { cache_creation_input_tokens: step.usage.inputTokenDetails.cacheWriteTokens }),
          ...(providerResponseId ? { provider_response_id: providerResponseId } : {}),
        });
        // Clear so onError / onAbort don't double-close.
        stepStartId = null;
      },

      onError: ({ error }) => {
        if (streamAbandoned) return;
        providerError = error;
        // streamText aborts the stream on error before onStepFinish can fire
        // for the failing step. Without closing here, the span.model_request_start
        // we emitted in the start-step chunk hangs unpaired. Mirror the
        // shape of the success-path end so consumers can treat is_error as
        // the success/fail discriminator.
        if (!stepStartId) return;
        const details = summarizeModelRequestError(error);
        runtime.broadcast({
          type: "span.model_request_end",
          model: modelId,
          model_request_start_id: stepStartId,
          finish_reason: "error",
          final_text_length: 0,
          is_error: true,
          error_message: details.summary,
          error_class: details.errorClass,
          ...(details.status ? { provider_http_status: details.status } : {}),
          ...(details.requestId ? { provider_request_id: details.requestId } : {}),
          ...(details.gatewayLogId ? { provider_gateway_log_id: details.gatewayLogId } : {}),
          ...(details.apimRequestId ? { provider_apim_request_id: details.apimRequestId } : {}),
          ...(details.code ? { provider_error_code: details.code } : {}),
          ...(llmLogCtx
            ? { body_r2_key: llmLogKey(llmLogCtx.tenant_id, llmLogCtx.session_id, stepStartId) }
            : {}),
        } as SessionEvent);
        logAgentRuntime("warn", "model.request", "Model request completed", {
          session_id: ctx.session_id, model_request_id: stepStartId, model: modelId,
          provider: (model as { provider?: string }).provider ?? "unknown", outcome: "error", error_class: details.errorClass,
          elapsed_ms: Math.max(0, performance.now() - stepStartedAt),
          ...(details.status ? { provider_http_status: details.status } : {}),
          ...(details.requestId ? { provider_request_id: details.requestId } : {}),
          ...(details.gatewayLogId ? { provider_gateway_log_id: details.gatewayLogId } : {}),
          ...(details.apimRequestId ? { provider_apim_request_id: details.apimRequestId } : {}),
          ...(details.code ? { provider_error_code: details.code } : {}),
          ...(stepFirstTokenAt === undefined ? {} : { time_to_first_token_ms: Math.max(0, stepFirstTokenAt - stepStartedAt) }),
        });
        stepStartId = null;
        // A provider failure can arrive after an assistant-thinking or tool
        // input stream has started.  Close those streams just as we do for a
        // user interrupt and for consumeStream() failures; otherwise a
        // Console connected through SSE can remain in "Thinking" forever
        // even though the terminal session.error is written by the runner.
        if (currentMessageId) {
          void runtime.broadcastStreamEnd(currentMessageId, "aborted", "model_error");
          currentMessageId = null;
        }
        for (const tid of liveThinking) {
          void runtime.broadcastThinkingEnd(tid, "aborted");
        }
        liveThinking.clear();
        for (const tid of liveToolInput) {
          void runtime.broadcastToolInputEnd(tid, "aborted");
        }
        liveToolInput.clear();
      },

      onAbort: () => {
        // User interrupt or AbortSignal trip. Same dangling-start problem as
        // onError. is_error stays false — abort is a normal control flow,
        // not a model failure.
        if (streamAbandoned) return;
        endAbortedStep();
        // Drain live chunk-stream registers same way the catch-around-
        // consumeStream below does. onAbort fires when the model emitted
        // its content cleanly but a follow-up await (finishReason / text /
        // step iteration) trips the abort signal — consumeStream itself
        // doesn't throw in that path, so the catch block doesn't run and
        // these stream lifecycles would be left half-open without us
        // emitting the *_stream_end markers here.
        if (currentMessageId) {
          void runtime.broadcastStreamEnd(currentMessageId, "aborted", "interrupted_mid_stream");
          currentMessageId = null;
        }
        for (const tid of liveThinking) {
          void runtime.broadcastThinkingEnd(tid, "aborted");
        }
        liveThinking.clear();
        for (const tid of liveToolInput) {
          void runtime.broadcastToolInputEnd(tid, "aborted");
        }
        liveToolInput.clear();
      },
    });
      // streamText returns a StreamTextResult; consumeStream forces the
      // pipeline to drain so onChunk + onStepFinish fully fire before
      // we read final fields.
      try {
        await consumeStreamUntilAbort(() => r.consumeStream(), runtime.abortSignal);
      } catch (err) {
        const interrupted = runtime.abortSignal?.aborted === true;
        if (interrupted) {
          streamAbandoned = true;
          // Providers that ignore abortSignal also skip AI SDK's onAbort
          // callback. Close the span here so it never remains dangling.
          endAbortedStep();
        }
        // Mid-stream abort (user.interrupt, abort signal trip). The
        // streams table has chunks accumulated so far; if we don't
        // finalize + persist as agent.message here, the partial text
        // sits at status='streaming' until cold-start recovery picks
        // it up. broadcastStreamEnd("aborted") does both: finalizes
        // the row AND appends agent.message with the partial (see
        // session-do.ts:broadcastStreamEnd) so the next turn's LLM
        // context includes what the model said before the cut.
        //
        // Re-throw so drainEventQueue's TurnAborted handling still
        // runs (status_idle, queue flush already happened in the
        // POST /event handler).
        //
        // Drain ALL three live-stream registers, not just the message
        // one — onStepFinish is the only place that drains thinking +
        // tool-input streams normally, but it doesn't run on abort. A
        // half-open thinking_stream_start without a matching
        // thinking_stream_end leaves the client's "Claude is thinking…"
        // bubble pulsing forever. Same for tool-input streams.
        if (currentMessageId) {
          await runtime.broadcastStreamEnd(currentMessageId, "aborted", "interrupted_mid_stream");
          currentMessageId = null;
        }
        for (const tid of liveThinking) {
          await runtime.broadcastThinkingEnd(tid, "aborted");
        }
        liveThinking.clear();
        for (const tid of liveToolInput) {
          await runtime.broadcastToolInputEnd(tid, "aborted");
        }
        liveToolInput.clear();
        throw err;
      }
      // consumeStream may resolve after reporting a provider error via its
      // callback. Surface it before SDK getters replace it with NoOutput.
      if (providerError !== undefined && !runtime.abortSignal?.aborted) throw providerError;
      const finishReason = await r.finishReason;
      const finalText = await r.text;
      const toolCalls = await r.toolCalls;
      const toolResults = await r.toolResults;
      const usage = await r.usage;

      // Silent-stop detection: model returned with empty text + no tool
      // calls mid-conversation. Two flavors observed on MiniMax-M2:
      //   - finish_reason="stop"   — transient model hiccup
      //   - finish_reason="length" — runaway reasoning consumed the entire
      //     token budget without producing answer text or tool call
      //     (`sess-6o5qhaa3v1l5r82h` 2026-05-02: 20 KB of agent.thinking,
      //     0 chars final text). Without surfacing this as an error the
      //     turn looks "successful" but ships nothing to the user.
      // Throw so the failure is visible in events; the caller decides whether
      // to retry (current default-loop has no internal retry — the throw
      // propagates as a `unexpected` TurnError up to drainEventQueue).
      if (
        (finishReason === "stop" || finishReason === "length")
        && (!finalText || finalText.trim().length === 0)
        && (!toolCalls || toolCalls.length === 0)
      ) {
        // The current stream (if any) is bogus — abort it before retry mints a fresh id.
        if (currentMessageId) {
          await runtime.broadcastStreamEnd(currentMessageId, "aborted", "silent_stop");
        }
        // Throw as ModelError so processUserMessage's catch classifies
        // it as fatal (no retry). silent_stop is deterministic per
        // (model, prompt) — observed 2026-05-11 sess-y2bfxm1de4e1zqxm
        // burning 12 LLM calls retrying the same empty response 3x ×
        // 4 messages. classifyExternalError doesn't have a pattern
        // for it; we know the class at the throw site, just type it.
        if (presentationToolChoice) {
          logAgentRuntime("warn", "presentation.forced_tool_empty", "Provider returned an empty forced tool response; retrying without tool choice");
          return undefined;
        }
        if (isPresentationCommand) {
          // Rendering is an optional presentation enhancement over an answer
          // the user can already see. A model that cannot produce a block
          // must not fail the whole Session after the command's single
          // unforced retry. Preserve the original response and make the
          // limitation observable to the Console / SDK instead.
          runtime.broadcast({
            type: "session.warning",
            source: "presentation_command",
            message: "Could not generate a visualization for the latest response. The original response is unchanged.",
            details: { reason: "silent_stop", finish_reason: finishReason },
          } as SessionEvent);
          return { finishReason, text: finalText, toolCalls, toolResults, usage };
        }
        if (finishReason === "length") {
          return { finishReason, text: finalText, toolCalls, toolResults, usage, retryWithMoreOutput: true as const };
        }
        throw new ModelError(`silent_stop: model returned finish_reason=${finishReason} with empty text and no tool calls`);
      }
      return { finishReason, text: finalText, toolCalls, toolResults, usage };
      } catch (err) {
        // Boundary: streamText + the read awaits above (finishReason /
        // text / toolCalls / usage) are the LLM-provider edge. Native
        // SDK errors (Anthropic 401/429/5xx, the `silent_stop` Error we
        // throw above, network failures during streamText's underlying
        // fetch) are remapped to typed OmaErrors here so
        // processUserMessage's catch dispatches by class (BillingError /
        // AuthError → fatal; everything else → retry-by-default) instead
        // of substring matching the message.
        // TODO: extend wrapper coverage to other boundaries as new
        // failure modes surface (D1 client, KV ops, MCP transport).
        throw classifyExternalError(runtime.abortSignal?.aborted ? err : (providerError ?? err));
      } finally {
        const totalElapsed = Date.now() - streamStartedAt;
        logAgentRuntime("info", "model.stream.completed", "Model stream completed", { elapsed_ms: totalElapsed });
      }
    })();

    if (result && "retryWithMoreOutput" in result && result.retryWithMoreOutput) {
      const maximum = resolveModelCapabilities(model)?.maxOutputTokens;
      const configuredMaximum = typeof meta.context_output_tokens === "number"
        ? meta.context_output_tokens : undefined;
      const knownOutputCeiling = maximum ?? configuredMaximum;
      const retryInputFloor = budget ? Math.min(budget.input, LENGTH_RETRY_MIN_INPUT_TOKENS) : 0;
      const retryMaximum = Math.min(
        knownOutputCeiling ?? 0,
        configuredMaximum ?? Number.MAX_SAFE_INTEGER,
        budget ? budget.contextWindow - retryInputFloor : Number.MAX_SAFE_INTEGER,
      );
      if (
        !runtime.abortSignal?.aborted
        && budget
        && retryMaximum
        && budget.output < retryMaximum
        && lengthRetryDepth < 1
      ) {
        const nextOutput = retryMaximum;
        const nextInput = Math.min(
          budget.input,
          budget.contextWindow - nextOutput,
          resolveModelCapabilities(model)?.maxInputTokens ?? Number.MAX_SAFE_INTEGER,
        );
        logAgentRuntime("warn", "model.empty_response_retry", "Empty model response; retrying with a larger output budget", { next_max_output_tokens: nextOutput, previous_max_output_tokens: budget.output });
        await this.run({
          ...ctx,
          agent: { ...agent, metadata: {
            ...meta,
            context_input_tokens: nextInput,
            context_output_tokens: nextOutput,
          } },
        }, fallbackDepth, false, lengthRetryDepth + 1);
        return;
      }
      throw new ModelError(
        `silent_stop: model returned finish_reason=length with empty text and no tool calls after output budget ${budget?.output ?? "unknown"}`,
      );
    }
    if (!result) {
      if (runtime.abortSignal?.aborted) return;
      // This retry is intentionally limited to a provider's empty response
      // to the forced first request. The user command and renderer schema
      // remain in context; only the provider-level force is removed.
      await this.run(ctx, fallbackDepth, false);
      return;
    }

    // The presentation block is the complete response to this explicit
    // Console command.  Never let the generic tool-result fallback turn it
    // into another model request: doing so produces a new presentation on
    // every recursion for providers that do not surface aggregate results.
    if (shouldFinishPresentationRenderCommand(userMessage, result.toolCalls)) {
      return;
    }

    // An interrupt can arrive after stream consumption but before the
    // fallback continuation is scheduled.  Do not start another provider
    // request after the user has pressed Stop.
    if (runtime.abortSignal?.aborted) return;

    // 8. Detect tool calls the SDK returned without executing. This should be
    // rare (streamText normally executes tools and puts their results in the
    // next step), but remote MCP transports can finish a tool-call step
    // without producing a tool-result. Previously that made the session look
    // successful: we emitted agent.mcp_tool_use, then the runner set idle,
    // leaving the model with neither a result nor a follow-up turn.
    //
    // Execute only tools that explicitly expose execute(). Tools without it
    // remain client-owned confirmation/custom actions below. Re-enter the
    // harness after appending the canonical result so the next model request
    // sees the normal tool-result message in history.
    if (result.toolCalls?.length) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const resultedIds = new Set((result.toolResults as any[])?.map((r: any) => r.toolCallId) ?? []);
      const pending = result.toolCalls
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .filter((c: any) => !resultedIds.has(c.toolCallId))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((c: any) => c as { toolCallId: string; toolName: string; input?: unknown });
      const executablePending = pending.filter((call) => typeof tools[call.toolName]?.execute === "function");

      if (executablePending.length) {
        if (fallbackDepth >= 99) {
          throw new ModelError("tool continuation exceeded the 100-step limit");
        }
        for (const call of executablePending) {
          if (runtime.abortSignal?.aborted) return;
          try {
            const execute = tools[call.toolName].execute;
            const isMcp = call.toolName.startsWith("mcp__") || call.toolName.startsWith("mcp_");
            let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
            const timeout = isMcp
              ? new Promise<never>((_, reject) => {
                  timeoutHandle = setTimeout(
                    () => reject(new Error(`MCP tool ${call.toolName} timed out after ${MCP_FALLBACK_EXECUTE_TIMEOUT_MS / 1000}s`)),
                    MCP_FALLBACK_EXECUTE_TIMEOUT_MS,
                  );
                })
              : null;
            if (isMcp) logAgentRuntime("info", "mcp.fallback_execute_started", "Fallback tool execution started", { tool_name: call.toolName, tool_call_id: call.toolCallId });
            let output: unknown;
            try {
              output = await (timeout
                ? Promise.race([
                    execute(call.input ?? {}, {
                      toolCallId: call.toolCallId,
                      messages: finalMessages,
                      abortSignal: runtime.abortSignal,
                    }),
                    timeout,
                  ])
                : execute(call.input ?? {}, {
                    toolCallId: call.toolCallId,
                    messages: finalMessages,
                    abortSignal: runtime.abortSignal,
                  }));
            } finally {
              if (timeoutHandle) clearTimeout(timeoutHandle);
            }
            if (isMcp) logAgentRuntime("info", "mcp.fallback_execute_completed", "Fallback tool execution completed", { tool_name: call.toolName, tool_call_id: call.toolCallId });
            emitToolResultEvent(runtime, {
              type: "tool-result",
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              output,
            } as ContentPart<any> & { type: "tool-result" });
          } catch (error) {
            if (call.toolName.startsWith("mcp__") || call.toolName.startsWith("mcp_")) {
              logAgentRuntime("warn", "mcp.fallback_execute_failed", "Fallback tool execution failed", { tool_name: call.toolName, tool_call_id: call.toolCallId, err: error });
            }
            emitToolResultEvent(runtime, {
              type: "tool-error",
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              error: error instanceof Error ? error.message : String(error),
            } as ContentPart<any> & { type: "tool-error" });
          }
        }
        if (runtime.abortSignal?.aborted) return;
        await this.run(ctx, fallbackDepth + 1);
        return;
      }

      const confirmationIds = pending.map((call) => call.toolCallId);
      if (confirmationIds.length) {
        // HarnessRuntime makes this optional because external runtimes may not
        // implement confirmations. Once Default reaches this branch, however,
        // the call is explicitly client-owned and must be surfaced to the
        // session state machine. Do not silently discard it when a Node
        // runtime has not initialized the queue yet.
        (ctx.runtime.pendingConfirmations ??= []).push(...confirmationIds);
      }
    }

    // 9. Per-step model_request span pairs are emitted in onStepFinish above.
    //    The aggregate-around-streamText pair that used to live here was
    //    removed — Anthropic's wire format puts model_usage at per-call
    //    granularity, so we track it the same way. The session state still
    //    aggregates total token spend below via reportUsage(result.usage).

    // 10. Report token usage
    if (result.usage && runtime.reportUsage) {
      await runtime.reportUsage(
        result.usage.inputTokens ?? 0,
        result.usage.outputTokens ?? 0
      );
    }
  }

  // -- Default hook implementations --
  // Custom harnesses can override any of these by extending DefaultHarness
  // and replacing the method, or by implementing HarnessInterface directly.

  /**
   * Default: async eventsToMessagesAsync (byte-deterministic + handles
   * agent.thread_context_compacted boundary + resolves file_id sources via
   * the supplied fileFetcher). Override for sliding window / RAG /
   * hierarchical strategies.
   */
  deriveModelContext(
    events: SessionEvent[],
    opts?: { fileFetcher?: FileResolver },
  ): Promise<ModelMessage[]> {
    return eventsToMessagesAsync(events, opts?.fileFetcher);
  }

  /**
   * Default: delegate to this.compactionStrategy (configured in run() from
   * agent.metadata overrides). Custom harnesses can override by extending
   * DefaultHarness and replacing this method.
   */
  shouldCompact(events: SessionEvent[], ctx: { contextWindowTokens: number }): boolean {
    return this.compactionStrategy.shouldCompact(events, ctx);
  }

  /**
   * Default: run this.compactionStrategy.compact and broadcast the result
   * as an `agent.thread_context_compacted` event with the summary attached.
   * eventsToMessages then honors the boundary marker on subsequent derives.
   *
   * Threads systemPrompt + tools + the provider cache strategy through to
   * the strategy so it can build a same-shape request that matches main
   * agent's prefix bytes (cache reuse).
   */
  async compact(
    events: SessionEvent[],
    runtime: HarnessRuntime,
    ctx: { model: LanguageModel; systemPrompt: string; tools: Record<string, any>; sessionId?: string },
  ): Promise<void> {
    const startedAt = Date.now();
    const ctxWindow = resolveContextWindowTokens(ctx.model);
    const result = await this.compactionStrategy.compact(events, {
      model: ctx.model,
      contextWindowTokens: ctxWindow,
      systemPrompt: ctx.systemPrompt,
      tools: ctx.tools,
      applyCacheStrategy: (sys, tls, msgs) => applyProviderCacheStrategy(ctx.model, sys, tls, msgs),
      runtime,
      sessionId: ctx.sessionId,
    });
    if (!result) return;

    // Empty-summary defense (upstream layer). If a strategy returns a
    // result whose summary contains no actual text, do NOT broadcast the
    // boundary event. Otherwise eventsToMessages would later "honor" the
    // empty boundary and silently drop the entire pre-boundary history.
    //
    // Observed in the wild on MiniMax: model returns finish_reason="tool-calls"
    // with empty text → SummarizeCompactionStrategy returns
    // summary=[{type:"text", text:""}] → boundary written → next derive
    // tosses 60 turns of conversation. The new cc-style / opencode-style
    // strategies catch this themselves (return null) but the legacy
    // `summarize` strategy does not, so this layer is the safety net for
    // any strategy that doesn't self-defend.
    const hasContent = result.summary?.some(
      (b) => (b.type === "text" && b.text.trim().length > 0)
        || b.type === "image"
        || b.type === "document",
    );
    if (!hasContent) {
          logAgentRuntime("warn", "agent.compaction.empty_summary", "Compaction strategy produced an empty summary; skipping boundary write");
      return;
    }

    runtime.broadcast({
      type: "agent.thread_context_compacted",
      original_message_count: result.original_message_count,
      compacted_message_count: result.compacted_message_count,
      summary: result.summary,
      trigger: "auto",
      pre_tokens: result.pre_tokens,
      strategy: this.compactionStrategy.name,
      duration_ms: Math.max(0, Date.now() - startedAt),
      source: "oma_default",
    });
  }

  /**
   * No-op. Pre-2026-05-17 this wrote each `platformReminder` as a
   * `<system-reminder>` user.message event so Claude would treat the
   * skill body as user-side context. Operators objected: skill bodies
   * leaked into the visible chat feed and polluted the event log even
   * though the content is static per session.
   *
   * Reminders now flow into the system prompt directly — see
   * `composeSystemPrompt(rawSystemPrompt, platformReminders)` in
   * `session-do.ts`. Each reminder is wrapped in
   * `<source name="…">…</source>` inside the system prompt, so the
   * model still has structural cues about which skill/memory each
   * chunk came from.
   *
   * Custom harnesses that DO want the legacy behavior (e.g. a RAG
   * loop that materializes skills only after retrieving them) can
   * override this method and broadcast their own user.message events.
   */
  async onSessionInit(_ctx: HarnessContext, _runtime: HarnessRuntime): Promise<void> {
    // intentionally empty — see jsdoc
  }
}

// === Token estimation + context-window resolution ===
// Both are best-effort heuristics. The bijection itself doesn't depend on
// these — they only drive WHEN to compact, not what the model sees.

/** Crude: 4 chars ≈ 1 token. Fine for compaction trigger; not for billing. */
function estimateMessageTokens(m: ModelMessage): number {
  const s = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
  return Math.ceil(s.length / 4);
}

function estimateMessagesTokens(messages: ModelMessage[]): number {
  let total = 0;
  for (const m of messages) total += estimateMessageTokens(m);
  return total;
}

/**
 * Map a LanguageModel to its context window in tokens. ai-sdk doesn't
 * expose this uniformly, so we hand-encode the common cases. Fallback to
 * 200K (Claude 4+ minimum) if unknown.
 */
function resolveContextWindowTokens(model: LanguageModel): number {
  return knownContextWindowTokens(model) ?? 200_000;
}

function knownContextWindowTokens(model: LanguageModel): number | undefined {
  return knownModelContextWindowTokens(model);
}

// === Provider-specific prompt cache strategy ===
//
// AI SDK has no provider-agnostic cache abstraction. Each provider exposes
// its own knobs via providerOptions, so we branch on model.provider:
//   anthropic: cache_control breakpoints on system / last tool / mid / last msg
//   openai:    automatic on the API side (no client-side knob to set)
//   google:    cachedContent (different model — explicit cache resource creation)
//   others:    no-op
//
// Adding a provider later: add a case below; the calling harness code
// doesn't change.

interface CacheStrategyResult {
  system: string | SystemModelMessage | SystemModelMessage[];
  tools: Record<string, any>;
  messages: ModelMessage[];
}

function applyProviderCacheStrategy(
  model: LanguageModel,
  systemPrompt: string,
  tools: Record<string, any>,
  messages: ModelMessage[],
): CacheStrategyResult {
  const provider = (model as any)?.provider as string | undefined;
  if (typeof provider === "string" && provider.toLowerCase().includes("anthropic")) {
    return applyAnthropicCacheControl(systemPrompt, tools, messages);
  }
  // No-op for other providers — system stays a string, no providerOptions
  // injected, no message mutation. Add cases here when wiring OpenAI /
  // Gemini / MiniMax cache support.
  return { system: systemPrompt, tools, messages };
}

/**
 * Anthropic prompt-cache strategy — up to 4 breakpoints per request.
 *
 * Render order is tools → system → messages. Marks (in priority order):
 *  1. `system` — promote string → SystemModelMessage with cacheControl.
 *     Caches both `tools` (everything before system in the prefix) and
 *     `system` itself.
 *  2. last `tool` — covers the tool block alone if system also contained
 *     dynamic content (defensive — system change shouldn't shift tools).
 *  3. last `message` — the conversation tail breakpoint. Most cache hits
 *     come from this on multi-turn chats.
 *  4. mid-conversation `message` — only if messages.length > 30. Anthropic's
 *     20-block lookback window means long single turns blow past the
 *     boundary; an intermediate breakpoint catches reads inside the turn.
 *
 * All marker bytes are stable (cacheControl object is identical across
 * turns), so adding them doesn't itself bust cache.
 */
function applyAnthropicCacheControl(
  systemPrompt: string,
  tools: Record<string, any>,
  messages: ModelMessage[],
): CacheStrategyResult {
  const ephemeral = { anthropic: { cacheControl: { type: "ephemeral" } } };

  // (1) System block as cached SystemModelMessage. Required for system to
  // cache at all — string-form `system` is wrapped by the provider with no
  // providerOptions, which means cache_control is omitted on the wire.
  //
  // Skip the cache_control wrapper when systemPrompt is empty: Anthropic's
  // API rejects `cache_control` on empty text blocks ("system.0:
  // cache_control cannot be set for empty text blocks"), and an empty
  // system isn't worth caching anyway. Pass the empty string through —
  // the SDK omits the system block entirely when given an empty string,
  // which is the desired wire shape.
  const system: SystemModelMessage | string = systemPrompt
    ? { role: "system", content: systemPrompt, providerOptions: ephemeral }
    : systemPrompt;

  // (2) Tools: tag the LAST tool's providerOptions so the entire tools
  // block becomes a 2nd cache breakpoint.
  const toolNames = Object.keys(tools);
  let cachedTools: Record<string, any> = tools;
  if (toolNames.length > 0) {
    const lastName = toolNames[toolNames.length - 1];
    const lastTool = tools[lastName];
    cachedTools = {
      ...tools,
      [lastName]: {
        ...lastTool,
        providerOptions: { ...(lastTool?.providerOptions ?? {}), ...ephemeral },
      },
    };
  }

  // (3) Last 1 message — Claude Code style.
  const cachedMessages: ModelMessage[] = messages.map((m) => ({ ...m }));
  if (cachedMessages.length > 0) {
    const last = cachedMessages[cachedMessages.length - 1] as any;
    last.providerOptions = { ...(last.providerOptions ?? {}), ...ephemeral };
  }

  return { system, tools: cachedTools, messages: cachedMessages };
}

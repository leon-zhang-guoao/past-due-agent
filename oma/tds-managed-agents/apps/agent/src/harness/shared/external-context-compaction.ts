import type { LanguageModel, ModelMessage } from "ai";
import type { ContentBlock, SessionEvent } from "@open-managed-agents/shared";
import type { HarnessContext } from "../interface";
import { resolveCompactionStrategy } from "../compaction";
import { hasConfiguredModelBudget, knownModelContextWindowTokens } from "./model-capabilities";
import { resolveDefaultContextBudget } from "../default-context-budget";
import { logAgentRuntime } from "../runtime-log";
import { summarizeModelRequestError } from "./model-request-observer";

export function knownExternalContextWindowTokens(model: LanguageModel): number | undefined {
  return knownModelContextWindowTokens(model);
}

function hasSummaryContent(summary: ContentBlock[]): boolean {
  return summary.some(
    (block) => (block.type === "text" && block.text.trim().length > 0)
      || block.type === "image"
      || block.type === "document",
  );
}

/** Shared durable compaction seam for provider-native harness histories. */
export async function compactExternalHarnessHistory(ctx: Pick<
  HarnessContext,
  "agent" | "runtime" | "model" | "systemPrompt" | "tools" | "session_id"
>): Promise<void> {
  const metadata = (ctx.agent.metadata ?? {}) as Record<string, unknown>;
  const strategy = resolveCompactionStrategy(
    typeof metadata.compaction_strategy === "string" ? metadata.compaction_strategy : undefined,
    {
      triggerFraction: typeof metadata.compaction_trigger_fraction === "number" ? metadata.compaction_trigger_fraction : undefined,
      tailMinTokens: typeof metadata.compaction_tail_min_tokens === "number" ? metadata.compaction_tail_min_tokens : undefined,
      tailMaxTokens: typeof metadata.compaction_tail_max_tokens === "number" ? metadata.compaction_tail_max_tokens : undefined,
      tailMinMessages: typeof metadata.compaction_tail_min_messages === "number" ? metadata.compaction_tail_min_messages : undefined,
    },
  );
  const events = ctx.runtime.history.getEvents();
  const knownWindow = knownModelContextWindowTokens(ctx.model);
  const contextWindowTokens = knownWindow || hasConfiguredModelBudget(metadata)
    ? resolveDefaultContextBudget(metadata, knownWindow).contextWindow
    : 200_000;
  if (!strategy.shouldCompact(events, { contextWindowTokens })) return;

  try {
    const startedAt = Date.now();
    const result = await strategy.compact(events, {
      model: ctx.model,
      contextWindowTokens,
      systemPrompt: ctx.systemPrompt,
      tools: ctx.tools,
      // External harnesses use provider-native request shapes, so use a
      // provider-neutral compaction request rather than Default's cache tags.
      applyCacheStrategy: (systemPrompt, tools, messages: ModelMessage[]) => ({
        system: systemPrompt,
        tools,
        messages,
      }),
      runtime: ctx.runtime,
      sessionId: ctx.session_id,
    });
    if (!result || !hasSummaryContent(result.summary)) return;

    ctx.runtime.broadcast({
      type: "agent.thread_context_compacted",
      original_message_count: result.original_message_count,
      compacted_message_count: result.compacted_message_count,
      summary: result.summary,
      trigger: "auto",
      pre_tokens: result.pre_tokens,
      strategy: strategy.name,
      duration_ms: Math.max(0, Date.now() - startedAt),
      source: "oma_external",
    } as SessionEvent);
  } catch (error) {
    const details = summarizeModelRequestError(error);
    logAgentRuntime("warn", "agent.external_compaction.failed", "External harness compaction failed", {
      session_id: ctx.session_id,
      error_class: details.errorClass,
      ...(details.status ? { provider_http_status: details.status } : {}),
      ...(details.requestId ? { provider_request_id: details.requestId } : {}),
      ...(details.code ? { provider_error_code: details.code } : {}),
    });
  }
}

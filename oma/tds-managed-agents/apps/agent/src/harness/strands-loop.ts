import { Agent, AfterToolsEvent, Message, TextBlock } from "@strands-agents/sdk";
import { HumanInTheLoop } from "@strands-agents/sdk/vended-interventions/hitl";
import type { HarnessContext, HarnessInterface } from "./interface";
import type { CustomToolConfig } from "@open-managed-agents/api-types";
import { RateLimitedError } from "@open-managed-agents/shared";
import { getToolPermission } from "./tools";
import { StrandsEventBridge } from "./strands/event-bridge";
import { StrandsHistoryAdapter } from "./strands/history-adapter";
import { StrandsModelAdapter } from "./strands/model-adapter";
import { StrandsToolAdapter } from "./strands/tool-adapter";
import { compactExternalHarnessHistory, knownExternalContextWindowTokens } from "./shared/external-context-compaction";
import { createModelRequestObserver } from "./shared/model-request-observer";
import { MODEL_REQUEST_TIMEOUT_MS } from "./shared/model-stream-retry";
import { createToolResultProjection } from "./tool-result-projection";
import { resolveDefaultContextBudget } from "./default-context-budget";
import { hasConfiguredModelBudget, resolveModelCapabilities } from "./shared/model-capabilities";
import { loadDefaultContext } from "./default-context-checkpoint";
import { SessionStrandsConversationManager } from "./strands/conversation-manager";
import { raceWithAbort } from "./shared/abort";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Strands exposes tool results through its AfterToolsEvent rather than the AI
 * SDK step shape used by the Default harness. A successful presentation is a
 * terminal side effect for this turn; rejected presentations must remain
 * non-terminal so the model can repair and retry them.
 */
export function strandsToolsDeliveredPresentation(message: {
  content?: readonly unknown[];
}): boolean {
  return Boolean(
    message.content?.some((block) => {
      if (
        !isRecord(block) ||
        block.type !== "toolResultBlock" ||
        block.status !== "success" ||
        !Array.isArray(block.content)
      ) {
        return false;
      }

      return block.content.some(
        (item) =>
          isRecord(item) &&
          item.type === "textBlock" &&
          typeof item.text === "string" &&
          item.text.startsWith("Presentation delivered"),
      );
    }),
  );
}

function explainToolAdaptationFailure(ctx: HarnessContext, error: unknown): Error {
  const baseError = error instanceof Error ? error : new Error(String(error));
  const match = /^Strands harness requires execute\(\) for enabled tool "([^"]+)"\.$/.exec(baseError.message);
  if (!match) return baseError;

  const toolName = match[1]!;
  const permission = ctx.agent.tools
    ? getToolPermission(ctx.agent, toolName)
    : "always_allow";
  const sessionVersion = ctx.agent.version ?? "unknown";
  const prefix =
    `Strands harness cannot adapt enabled tool "${toolName}" because it has no execute(). ` +
    `Session agent version ${sessionVersion} resolves permission_policy as "${permission}".`;

  return new Error(
    `${prefix} This is unexpected for ${permission}; inspect the session agent snapshot and tool-construction logs.`,
  );
}

function requiresConfirmation(ctx: HarnessContext, toolName: string): boolean {
  const isCustomTool = (ctx.agent.tools ?? []).some(
    (tool) => tool.type === "custom" && (tool as CustomToolConfig).name === toolName,
  );
  const permission = ctx.agent.tools
    ? getToolPermission(ctx.agent, toolName)
    : "always_allow";
  return toolName !== "present_response_blocks" && (isCustomTool || permission === "always_ask");
}

/**
 * Strands owns only the pre-tool pause. OMA persists the confirmation,
 * executes the approved call, and replays the durable event history on the
 * next harness turn. It deliberately does not use a Strands SessionManager.
 */
function createHitlInterventions(ctx: HarnessContext): HumanInTheLoop[] {
  const confirmationRequired = Object.keys(ctx.tools).some((toolName) => requiresConfirmation(ctx, toolName));
  if (!confirmationRequired) return [];

  return [new HumanInTheLoop({
    allowedTools: ["*", ...Object.keys(ctx.tools)
      .filter((toolName) => requiresConfirmation(ctx, toolName))
      .map((toolName) => `!${toolName}`)],
  })];
}

export class StrandsHarness implements HarnessInterface {
  constructor(private readonly options: { firstModelOutputTimeoutMs?: number } = {}) {}

  async run(ctx: HarnessContext): Promise<void> {
    const projection = ctx.runtime.toolResultLog && createToolResultProjection(ctx.runtime.toolResultLog, ctx.tools);
    const metadata = ctx.agent.metadata ?? {};
    const capabilities = resolveModelCapabilities(ctx.model);
    const budget = projection || capabilities || hasConfiguredModelBudget(metadata)
      ? resolveDefaultContextBudget(metadata, knownExternalContextWindowTokens(ctx.model), capabilities)
      : undefined;
    const restored = projection && await loadDefaultContext(ctx.runtime, ctx.runtime.history.getEvents());
    if (!restored) await compactExternalHarnessHistory(ctx);
    const historyEvents = restored?.events ?? ctx.runtime.history.getEvents();
    const input = StrandsHistoryAdapter.toInvokeArgs(ctx.userMessage);
    const messages = StrandsHistoryAdapter.toMessages(historyEvents.filter((event) => event !== ctx.userMessage), {
      excludeUserMessageIds: ctx.userMessage.id ? [ctx.userMessage.id] : [],
      pinLatestUserMessage: input.length === 0,
    });
    if (restored) {
      const references = restored.handoff.references;
      const available = references.length ? `\nAvailable tool result references: ${references.join(", ")}.` : "";
      const expired = restored.expired.length ? `\nMissing or expired: ${restored.expired.join(", ")}.` : "";
      messages.unshift(new Message({
        role: "user",
        content: [new TextBlock(`<conversation-summary>\n${restored.handoff.summary}${available}${expired}\n</conversation-summary>`)],
      }));
    }
    const configuredTools = projection ? { ...ctx.tools, [projection.toolName]: projection.readTool } : ctx.tools;
    let tools;
    try {
      tools = StrandsToolAdapter.adaptAll({
        tools: configuredTools,
        customToolNames: new Set(
          (ctx.agent.tools ?? [])
            .filter((tool): tool is CustomToolConfig => tool.type === "custom")
            .map((tool) => tool.name),
        ),
      });
    } catch (error) {
      throw explainToolAdaptationFailure(ctx, error);
    }
    const observer = createModelRequestObserver(
      ctx.runtime,
      typeof ctx.agent.model === "string" ? ctx.agent.model : ctx.agent.model.id,
      { sessionId: ctx.session_id, provider: (ctx.model as { provider?: string }).provider },
    );
    ctx.runtime.abortSignal?.addEventListener("abort", () => observer.abort(), { once: true });
    const { model } = StrandsModelAdapter.create({
      omaModel: ctx.model,
      systemPrompt: ctx.systemPrompt,
      abortSignal: ctx.runtime.abortSignal,
      reportUsage: ctx.runtime.reportUsage,
      observer,
      project: projection?.project,
      budget,
      retry: this.options.firstModelOutputTimeoutMs === undefined ? undefined : {
        firstOutputMs: this.options.firstModelOutputTimeoutMs,
        totalMs: MODEL_REQUEST_TIMEOUT_MS,
        backoffMs: 500 + Math.floor(Math.random() * 1000),
      },
    });

    const bridge = new StrandsEventBridge({
      runtime: ctx.runtime,
      tools: configuredTools,
      internalTool: projection?.toolName,
      requiresConfirmation: (toolName) => toolName !== projection?.toolName && requiresConfirmation(ctx, toolName),
    });

    const interventions = createHitlInterventions(ctx);
    const agent = new Agent({
      name: ctx.agent.name,
      id: ctx.session_id ?? ctx.agent.id ?? "oma-strands-session",
      description: ctx.agent.description,
      model,
      messages,
      tools,
      systemPrompt: ctx.systemPrompt,
      printer: false,
      ...(budget && projection && metadata.compaction_enabled !== false ? {
        conversationManager: new SessionStrandsConversationManager(
          ctx.runtime, projection.project, budget.triggerFraction, restored?.handoff.references ?? [],
        ),
      } : {}),
      ...(interventions.length > 0 ? { interventions } : {}),
    });

    agent.addHook(AfterToolsEvent, (event) => {
      if (strandsToolsDeliveredPresentation(event.message)) {
        event.endTurn = true;
      }
    });

    // A native summary can replace any unpinned message outside the recent
    // window, including the task that this tool loop is still executing.
    const invocation = input.length === 0 ? [] : [new Message({
      role: "user",
      content: input,
      metadata: { custom: { pinned: true } },
    })];
    const stream = agent.stream(invocation, {
      cancelSignal: ctx.runtime.abortSignal,
      invocationState: {
        abortSignal: ctx.runtime.abortSignal,
      },
    });

    const consume = async () => {
      try {
        let next = await stream.next();
        while (!next.done) {
          await bridge.handleEvent(next.value);
          next = await stream.next();
        }

        await bridge.handleFinalResult(next.value);
      } catch (error) {
        // Persist an error result for every emitted call before propagating the
        // failure, preserving the tool-call/result contract for later turns.
        await bridge.abort();
        // Strands wraps adapter exceptions in its own ModelError.
        if (error instanceof Error && error.cause instanceof RateLimitedError) throw error.cause;
        throw error;
      }
    };

    if (ctx.runtime.keepAliveWhile) {
      await raceWithAbort(ctx.runtime.keepAliveWhile(consume), ctx.runtime.abortSignal);
    } else {
      await raceWithAbort(consume(), ctx.runtime.abortSignal);
    }
  }
}

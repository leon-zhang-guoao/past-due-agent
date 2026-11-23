import type { HarnessContext, HarnessInterface } from "./interface";
import type { SessionEvent } from "@open-managed-agents/shared";
import { getToolPermission } from "./tools";
import { deepAgentsContextSandboxPath, toDeepAgentsToolName } from "./deepagents/tool-adapter";
import { composeSystemPrompt } from "./platform-guidance";
import { createMiddleware } from "langchain";
import { MemorySaver } from "@langchain/langgraph";
import { resolveDefaultContextBudget } from "./default-context-budget";
import { hasConfiguredModelBudget, resolveModelCapabilities } from "./shared/model-capabilities";
import { createToolResultProjection } from "./tool-result-projection";
import { knownExternalContextWindowTokens, compactExternalHarnessHistory } from "./shared/external-context-compaction";
import { createModelRequestObserver } from "./shared/model-request-observer";
import { raceWithAbort } from "./shared/abort";

const DEEPAGENTS_PLANNING_GUIDANCE = [
  "## DeepAgents Native Capability Use",
  "",
  "- `write_todos` is a native DeepAgents planning tool. If you need to create or update a plan, call `write_todos` directly.",
  "- Do not invoke `write_todos` by calling `write`, `write_file`, or any other filesystem tool with a nested `{ name, arguments }` payload.",
  "- The `write_todos` input is `{ todos: [{ content: string, status: \"pending\" | \"in_progress\" | \"completed\" }] }`.",
  "- When asked to test or demonstrate planning, use a real `write_todos` tool call instead of describing a hypothetical API.",
].join("\n");

const DEEPAGENTS_DELEGATION_GUIDANCE = [
  "## DeepAgents Native Delegation",
  "",
  "- Before every native `task` call, begin its `description` with `[task-title: <short label>]`.",
  "- The short label must identify only the task scope, use two to six words, and must not include `Subtask` or execution instructions.",
  "- Keep the remaining description as the complete instructions for the delegated reviewer.",
  "- When several delegated tasks are independent, issue their `task` tool calls together in one model response so they run concurrently. Wait for their results before synthesizing a final answer.",
].join("\n");

function deepAgentsSystemPrompt(ctx: HarnessContext): string {
  const features = resolveDeepAgentsHarnessFeatures(ctx.agent);
  const nativeGuidance = [
    features.planning ? DEEPAGENTS_PLANNING_GUIDANCE : undefined,
    features.delegation ? DEEPAGENTS_DELEGATION_GUIDANCE : undefined,
  ].filter(Boolean);
  if (ctx.rawSystemPrompt === undefined || ctx.platformReminders === undefined) {
    return [ctx.systemPrompt, ...nativeGuidance].filter(Boolean).join("\n\n");
  }
  const remindersWithoutMountedFileHints = ctx.platformReminders.filter(
    ({ source }) => !source.startsWith("skill_files:"),
  );
  const prompt = composeSystemPrompt(ctx.rawSystemPrompt, remindersWithoutMountedFileHints);
  return [prompt, ...nativeGuidance].filter(Boolean).join("\n\n");
}

export function resolveDeepAgentsHarnessFeatures(agent: HarnessContext["agent"]) {
  const tools = agent.harness_config?.deepagents?.tools;
  return {
    planning: tools?.write_todos !== false,
    delegation: tools?.task !== false,
    nativeSkills: tools?.native_skills !== false,
  };
}

type DeepAgentsTodo = {
  content: string;
  status: "pending" | "in_progress" | "completed";
};

const DEEPAGENTS_TODO_STATUSES = new Set<DeepAgentsTodo["status"]>([
  "pending",
  "in_progress",
  "completed",
]);

/**
 * Rebuild the native todo state exclusively from completed OMA events. The
 * LangGraph state remains disposable: a fresh DeepAgents graph receives this
 * projection for every turn and never becomes a competing truth source.
 */
export function deriveDeepAgentsTodos(events: readonly SessionEvent[]): DeepAgentsTodo[] | undefined {
  const pending = new Map<string, DeepAgentsTodo[]>();
  let latest: DeepAgentsTodo[] | undefined;

  for (const event of events) {
    if (event.type === "agent.tool_use" && event.name === "write_todos" && typeof event.id === "string") {
      const threadId = (event as { session_thread_id?: unknown }).session_thread_id;
      if (threadId && threadId !== "sthr_primary") continue;
      const todos = parseDeepAgentsTodos(event.input);
      if (todos) pending.set(event.id, todos);
      continue;
    }
    if (event.type !== "agent.tool_result" || (event as { is_error?: boolean }).is_error === true) continue;
    const todos = pending.get(event.tool_use_id);
    if (todos) latest = todos;
  }

  return latest;
}

function parseDeepAgentsTodos(input: Record<string, unknown> | undefined): DeepAgentsTodo[] | undefined {
  if (!input || !Array.isArray(input.todos)) return undefined;
  const todos: DeepAgentsTodo[] = [];
  for (const candidate of input.todos) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return undefined;
    const { content, status } = candidate as { content?: unknown; status?: unknown };
    if (
      typeof content !== "string"
      || !content.trim()
      || typeof status !== "string"
      || !DEEPAGENTS_TODO_STATUSES.has(status as DeepAgentsTodo["status"])
    ) return undefined;
    todos.push({ content: content.trim(), status: status as DeepAgentsTodo["status"] });
  }
  return todos;
}

function deepAgentsInterruptOn(ctx: HarnessContext): Record<string, true> | undefined {
  const interruptOn: Record<string, true> = {};
  for (const toolName of Object.keys(ctx.tools ?? {})) {
    if (toolName === "present_response_blocks") continue;
    if (getToolPermission(ctx.agent, toolName) === "always_ask") {
      interruptOn[toDeepAgentsToolName(toolName)] = true;
    }
  }
  return Object.keys(interruptOn).length > 0 ? interruptOn : undefined;
}

export function buildDeepAgentsHarnessConfiguredEvent(
  agent: HarnessContext["agent"],
) {
  const features = resolveDeepAgentsHarnessFeatures(agent);
  return {
    type: "session.harness_configured" as const,
    harness: "deepagents",
    version: "advanced-beta",
    tools: {
      write_todos: features.planning,
      task: features.delegation,
      native_skills: features.nativeSkills,
    },
  };
}

function selectedFeatureMiddleware(features: ReturnType<typeof resolveDeepAgentsHarnessFeatures>) {
  const excluded = new Set<string>();
  if (!features.planning) excluded.add("write_todos");
  if (!features.delegation) excluded.add("task");
  if (excluded.size === 0) return [];

  return [
    createMiddleware({
      name: "OMADeepAgentsFeatureSelection",
      wrapModelCall(request, handler) {
        return handler({
          ...request,
          tools: request.tools?.filter((candidate) => {
            const name = candidate && typeof candidate === "object" && "name" in candidate
              ? String(candidate.name)
              : "";
            return !excluded.has(name);
          }),
        });
      },
    }),
  ];
}

function toolName(candidate: unknown): string | undefined {
  if (!candidate || typeof candidate !== "object" || !("name" in candidate)) return undefined;
  const name = (candidate as { name?: unknown }).name;
  return typeof name === "string" ? name : undefined;
}

function toolVisibilityMiddleware(
  ctx: HarnessContext,
  features: ReturnType<typeof resolveDeepAgentsHarnessFeatures>,
) {
  let emitted = false;
  const expectedTools = [
    ...(features.planning ? ["write_todos"] : []),
    ...(features.delegation ? ["task"] : []),
  ];
  return createMiddleware({
    name: "OMADeepAgentsToolVisibility",
    wrapModelCall(request, handler) {
      if (!emitted) {
        emitted = true;
        const visibleTools = (request.tools ?? [])
          .map(toolName)
          .filter((name): name is string => Boolean(name));
        const missingExpectedTools = expectedTools.filter(
          (name) => !visibleTools.includes(name),
        );
        ctx.runtime.broadcast({
          type: "session.harness_tools_visible",
          harness: "deepagents",
          tools: visibleTools,
          expected_tools: expectedTools,
          missing_expected_tools: missingExpectedTools,
        });
        if (missingExpectedTools.length > 0) {
          ctx.runtime.broadcast({
            type: "session.warning",
            source: "deepagents_tools",
            message: `DeepAgents native tools missing from model request: ${missingExpectedTools.join(", ")}`,
            details: {
              expected_tools: expectedTools,
              visible_tools: visibleTools,
            },
          });
        }
      }
      return handler(request);
    },
  });
}

function deepAgentsMiddleware(
  ctx: HarnessContext,
  features: ReturnType<typeof resolveDeepAgentsHarnessFeatures>,
) {
  return [
    ...selectedFeatureMiddleware(features),
    toolVisibilityMiddleware(ctx, features),
  ];
}

function deepAgentsSkillSources(
  ctx: HarnessContext,
  features: ReturnType<typeof resolveDeepAgentsHarnessFeatures>,
): string[] | undefined {
  if (!features.nativeSkills) return undefined;
  const hasMountedSkillEntrypoint = ctx.platformReminders?.some(
    ({ source }) => source.startsWith("skill_files:"),
  );
  if (!hasMountedSkillEntrypoint) return undefined;
  const homeDir = ctx.runtime.sandbox.getHomeDir?.() ?? "/home/user";
  return [`${homeDir}/.skills/`];
}

function delegatedReviewerTools(tools: unknown[]): unknown[] {
  // `present_response_blocks` delivers directly to the session runtime. Native
  // DeepAgents subagents do not carry an OMA thread id into that callback, so
  // giving it to a reviewer would publish the review on Main and consume the
  // coordinator's one presentation delivery. Reviewers return findings to the
  // coordinator; only the coordinator may render the final response.
  return tools.filter((tool) => toolName(tool) !== "present_response_blocks");
}

export function buildDeepAgentsAgentOptions(
  ctx: HarnessContext,
  input: {
    model: unknown;
    backend: unknown;
    tools: unknown[];
    contextMiddleware?: ReturnType<typeof createMiddleware>;
  },
) {
  const features = resolveDeepAgentsHarnessFeatures(ctx.agent);
  const skills = deepAgentsSkillSources(ctx, features);
  const interruptOn = deepAgentsInterruptOn(ctx);
  return {
    name: ctx.agent.name,
    model: input.model,
    systemPrompt: deepAgentsSystemPrompt(ctx),
    backend: input.backend,
    skills,
    tools: input.tools,
    subagents: features.delegation ? [{
      name: "general-purpose",
      description: "General-purpose delegated reviewer for focused, multi-step analysis.",
      systemPrompt: [
        deepAgentsSystemPrompt(ctx),
        "You are a delegated reviewer. Complete only the assigned task and return a clear, evidence-based report to the coordinator.",
        "Do not render a final user response; the coordinator owns the final answer and any response presentation.",
      ].join("\n\n"),
      model: input.model,
      tools: delegatedReviewerTools(input.tools) as never,
      skills,
      ...(input.contextMiddleware ? { middleware: [input.contextMiddleware] } : {}),
      ...(interruptOn ? { interruptOn } : {}),
    }] : undefined,
    // HITL requires a concrete checkpointer. Keep it scoped to this freshly
    // built root graph: OMA never persists or resumes it; canonical events
    // remain the source for approvals and cross-turn state.
    ...(interruptOn ? { checkpointer: new MemorySaver(), interruptOn } : {}),
    middleware: [
      ...deepAgentsMiddleware(ctx, features),
      ...(input.contextMiddleware ? [input.contextMiddleware] : []),
    ],
  };
}

export function buildDeepAgentsInvokeInput(
  historyEvents: readonly SessionEvent[],
  historyMessages: unknown[],
  userMessages: unknown[],
) {
  const todos = deriveDeepAgentsTodos(historyEvents);
  return {
    messages: [...historyMessages, ...userMessages],
    ...(todos ? { todos } : {}),
  };
}

export class DeepAgentsHarness implements HarnessInterface {
  async run(ctx: HarnessContext): Promise<void> {
    const measureStartupStep = async <T>(stage: string, run: () => T | Promise<T>): Promise<T> => {
      const startedAt = performance.now();
      try {
        return await run();
      } finally {
        try {
          ctx.runtime.reportStartupStep?.(stage, performance.now() - startedAt);
        } catch {
          // Timing diagnostics must not change harness execution.
        }
      }
    };
    const hasDurableResults = Boolean(ctx.runtime.toolResultLog?.append);
    if (!hasDurableResults) {
      await measureStartupStep("compact_history", () => compactExternalHarnessHistory(ctx));
    }
    const projection = hasDurableResults && ctx.runtime.toolResultLog
      ? createToolResultProjection(ctx.runtime.toolResultLog, ctx.tools)
      : undefined;
    const tools = projection ? { ...ctx.tools, [projection.toolName]: projection.readTool } : ctx.tools;
    const [
      { createDeepAgent },
      { DeepAgentsEventBridge },
      { DeepAgentsHistoryAdapter },
      { DeepAgentsModelAdapter },
      { DeepAgentsToolAdapter },
      { durableDeepAgentsTools },
    ] = await measureStartupStep("load_modules", () => Promise.all([
      import("deepagents"),
      import("./deepagents/event-bridge"),
      import("./deepagents/history-adapter"),
      import("./deepagents/model-adapter"),
      import("./deepagents/tool-adapter"),
      import("./deepagents/context-middleware"),
    ]));

    const { historyEvents, historyMessages, userMessages, backend, supplementalTools } =
      await measureStartupStep("adapt_history_and_tools", () => {
        const historyEvents = ctx.runtime.history.getEvents();
        return {
          historyEvents,
          historyMessages: DeepAgentsHistoryAdapter.toMessages(historyEvents, {
            excludeUserMessageIds: ctx.userMessage.id ? [ctx.userMessage.id] : [],
            previewResult: projection?.previewEvent,
          }),
          userMessages: DeepAgentsHistoryAdapter.toInvokeMessages(ctx.userMessage),
          backend: DeepAgentsToolAdapter.createBackend({
            tools,
            contextSandbox: projection ? ctx.runtime.sandbox : undefined,
            abortSignal: ctx.runtime.abortSignal,
          }),
          supplementalTools: DeepAgentsToolAdapter.createSupplementalTools({
            tools,
            abortSignal: ctx.runtime.abortSignal,
          }),
        };
      });
    ctx.runtime.broadcast(
      buildDeepAgentsHarnessConfiguredEvent(ctx.agent),
    );

    const bridge = new DeepAgentsEventBridge({
      runtime: ctx.runtime,
      tools,
      internalTool: projection?.toolName,
      approvalInput: projection ? (name, input) => {
        if (name !== "read") return input;
        const sandboxPath = deepAgentsContextSandboxPath(ctx.runtime.sandbox, input.file_path);
        return sandboxPath ? { ...input, file_path: sandboxPath } : input;
      } : undefined,
      requiresConfirmation: (toolName) =>
        toolName !== "present_response_blocks" && toolName !== projection?.toolName && getToolPermission(ctx.agent, toolName) === "always_ask",
      parentThreadId:
        (ctx.userMessage as unknown as { session_thread_id?: string }).session_thread_id
        ?? "sthr_primary",
    });

    const metadata = ctx.agent.metadata ?? {};
    const capabilities = resolveModelCapabilities(ctx.model);
    const budget = projection || capabilities || hasConfiguredModelBudget(metadata)
      ? resolveDefaultContextBudget(metadata, knownExternalContextWindowTokens(ctx.model), capabilities)
      : undefined;
    const observer = createModelRequestObserver(
      ctx.runtime,
      typeof ctx.agent.model === "string" ? ctx.agent.model : ctx.agent.model.id,
      { sessionId: ctx.session_id, provider: (ctx.model as { provider?: string }).provider },
    );
    ctx.runtime.abortSignal?.addEventListener("abort", () => observer.abort(), { once: true });
    const agent = await measureStartupStep("create_agent", () => createDeepAgent(buildDeepAgentsAgentOptions(ctx, {
      model: DeepAgentsModelAdapter.create({
        omaModel: ctx.model,
        maxInputTokens: budget?.input,
        maxOutputTokens: budget?.output,
        projectToolResults: projection?.project,
        abortSignal: ctx.runtime.abortSignal,
        reportUsage: ctx.runtime.reportUsage,
        observer,
      }),
      backend,
      tools: supplementalTools,
      contextMiddleware: projection ? durableDeepAgentsTools(bridge, projection, tools) : undefined,
    }) as never));

    const run = await measureStartupStep("start_stream", () => raceWithAbort(
      agent.streamEvents(
        buildDeepAgentsInvokeInput(historyEvents, historyMessages, userMessages) as never,
        {
          version: "v3",
          configurable: {
            thread_id: ctx.session_id ?? ctx.agent.id ?? "oma-deepagents-session",
          },
        },
      ),
      ctx.runtime.abortSignal,
    ));

    const consume = () => bridge.handleRun(run);
    if (ctx.runtime.keepAliveWhile) {
      await raceWithAbort(ctx.runtime.keepAliveWhile(consume), ctx.runtime.abortSignal);
    } else {
      await raceWithAbort(consume(), ctx.runtime.abortSignal);
    }
  }
}

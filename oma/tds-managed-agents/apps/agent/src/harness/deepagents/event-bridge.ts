import { AIMessage, AIMessageChunk, ToolMessage } from "langchain";
import { formatDeepAgentsSubtaskLabel } from "@open-managed-agents/api-types";
import { generateEventId, type SessionEvent } from "@open-managed-agents/shared";
import type { HarnessRuntime } from "../interface";
import { emitToolCallEvent, emitToolResultEvent } from "../shared/tool-event-bridge";
import { toOmaToolName } from "./tool-adapter";

type ModelToolCall = { id?: string; name: string; args?: Record<string, unknown> };
type ToolFrameState = {
  calls: Set<string>;
  results: Set<string>;
  active: Set<string>;
  lastModelCalls?: ModelToolCall[];
};

export interface DeepAgentsEventBridgeOptions {
  runtime: HarnessRuntime;
  tools: Record<string, unknown>;
  parentThreadId?: string;
  internalTool?: string;
  approvalInput?: (name: string, input: Record<string, unknown>) => Record<string, unknown>;
  toolFrames?: Map<string, ToolFrameState>;
  requiresConfirmation?: (toolName: string) => boolean;
}

type DeepAgentsRunStream = {
  messages?: AsyncIterable<unknown>;
  toolCalls?: AsyncIterable<unknown>;
  subagents?: AsyncIterable<unknown>;
  output?: Promise<DeepAgentsRunOutput>;
};

type DeepAgentsRunOutput = {
  messages?: unknown[];
  __interrupt__?: unknown[];
};

const DEEPAGENTS_INTRINSIC_TOOLS = new Set(["write_todos", "task"]);

function getMessageText(message: unknown, includeImageNotice = false): Promise<string> {
  const candidate = message as { text?: string | Promise<string>; content?: unknown };
  if (candidate.text instanceof Promise) return candidate.text;
  if (typeof candidate.text === "string") return Promise.resolve(candidate.text);
  if (typeof candidate.content === "string") return Promise.resolve(candidate.content);
  if (Array.isArray(candidate.content)) {
    return Promise.resolve(
      candidate.content
        .map((part) => {
          if (part && typeof part === "object" && "text" in part) {
            return String((part as { text?: unknown }).text ?? "");
          }
          if (includeImageNotice && part && typeof part === "object" && "type" in part && part.type === "image") {
            return "[Image inspected. Read the file again to inspect it.]";
          }
          return "";
        })
        .join(""),
    );
  }
  return Promise.resolve("");
}

function toolNameFromMessage(message: unknown): string {
  return toOmaToolName((message as { name?: string }).name ?? "unknown");
}

function isAiMessageLike(message: unknown): boolean {
  const typed = message as {
    getType?: () => unknown;
    type?: unknown;
    role?: unknown;
  };
  return (
    AIMessageChunk.isInstance(message) ||
    AIMessage.isInstance(message) ||
    (typeof message === "object" &&
      message !== null &&
      (typed.getType?.() === "ai" || typed.type === "ai" || typed.role === "assistant") &&
      !("tool_call_id" in message))
  );
}

function isToolMessageLike(message: unknown): boolean {
  return (
    ToolMessage.isInstance(message) ||
    (typeof message === "object" && message !== null && "tool_call_id" in message)
  );
}

function subagentThreadId(subagent: {
  cause?: { type?: string; tool_call_id?: string };
}): string {
  const causeId = subagent.cause?.type === "toolCall"
    ? subagent.cause.tool_call_id
    : undefined;
  const stablePart = (causeId ?? generateEventId())
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .slice(0, 48);
  return `sthr_da_${stablePart}`;
}

export function subagentThreadIdFromToolCall(toolCallId: string): string {
  const stablePart = toolCallId
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .slice(0, 48);
  return `sthr_da_${stablePart}`;
}

function parseJsonObject(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function extractDeepAgentsTaskText(raw: unknown): string | undefined {
  const value = typeof raw === "string" ? parseJsonObject(raw) ?? raw : raw;
  if (typeof value === "string") return value.trim() || undefined;
  if (!value || typeof value !== "object") return undefined;

  const candidate = value as {
    content?: unknown;
    update?: { messages?: unknown[] };
    messages?: unknown[];
  };
  if (typeof candidate.content === "string") return candidate.content.trim() || undefined;

  const messages = candidate.update?.messages ?? candidate.messages;
  if (!Array.isArray(messages)) return undefined;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as {
      content?: unknown;
      kwargs?: { content?: unknown };
    } | undefined;
    const content = message?.kwargs?.content ?? message?.content;
    if (typeof content === "string" && content.trim()) return content.trim();
  }
  return undefined;
}

function emitDeepAgentsToolCall(
  options: DeepAgentsEventBridgeOptions,
  call: {
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
  },
): void {
  if (DEEPAGENTS_INTRINSIC_TOOLS.has(call.toolName)) {
    options.runtime.broadcast({
      type: "agent.tool_use",
      id: call.toolCallId,
      name: call.toolName,
      input: call.input,
    });
    return;
  }
  const requiresConfirmation = options.requiresConfirmation?.(call.toolName) ?? false;
  if (requiresConfirmation) {
    options.runtime.pendingConfirmations ??= [];
    if (!options.runtime.pendingConfirmations.includes(call.toolCallId)) {
      options.runtime.pendingConfirmations.push(call.toolCallId);
    }
  }
  emitToolCallEvent(options.runtime, options.tools, {
    type: "tool-call",
    ...call,
    input: requiresConfirmation ? options.approvalInput?.(call.toolName, call.input) ?? call.input : call.input,
  }, {
    ...(requiresConfirmation ? { evaluatedPermission: "ask" as const } : {}),
    internalTool: call.toolName === options.internalTool,
  });
}

export class DeepAgentsEventBridge {
  private readonly toolFrame: ToolFrameState;
  private readonly emittedSubagentCauseIds = new Set<string>();
  private readonly emittedTaskThreadIds = new Set<string>();
  private readonly taskDisplayNames = new Map<string, string>();
  private readonly taskAttemptsByDescription = new Map<string, { baseLabel: string; attempts: number }>();
  private taskOrdinal = 0;
  private emittedAgentMessages = 0;
  private sawToolActivity = false;
  private lastToolName: string | undefined;

  constructor(private readonly options: DeepAgentsEventBridgeOptions) {
    const threadId = options.parentThreadId ?? "sthr_primary";
    const frames = options.toolFrames ??= new Map();
    const frame = frames.get(threadId) ?? { calls: new Set<string>(), results: new Set<string>(), active: new Set<string>() };
    frames.set(threadId, frame);
    this.toolFrame = frame;
    // The bridge is recreated for every user turn. Seed the primary bridge
    // from persisted task calls so tab ordinals remain stable across turns.
    // Child bridges retain their own local numbering if native nesting is ever
    // enabled by DeepAgents.
    if ((options.parentThreadId ?? "sthr_primary") !== "sthr_primary") return;
    for (const event of options.runtime.history.getEvents()) {
      if (event.type !== "agent.tool_use" || event.name !== "task" || typeof event.id !== "string") continue;
      this.registerTaskDisplayName(event.id, event.input ?? {});
    }
  }

  forThread(threadId: string): DeepAgentsEventBridge {
    return new DeepAgentsEventBridge({
      ...this.options,
      parentThreadId: threadId,
      runtime: {
        ...this.options.runtime,
        broadcast: (event) => this.options.runtime.broadcast({ ...event, session_thread_id: threadId } as never),
        // OMA's live-stream methods currently publish only on Main.
        broadcastStreamStart: async () => {},
        broadcastChunk: async () => {},
        broadcastStreamEnd: async () => {},
      },
    });
  }

  captureModelToolCalls(calls: ModelToolCall[]): void {
    this.toolFrame.lastModelCalls = calls;
  }

  recordToolCalls(calls: readonly ModelToolCall[]): void {
    for (const call of calls) {
      if (!call.id || this.toolFrame.calls.has(call.id)) continue;
      this.toolFrame.calls.add(call.id);
      const toolName = toOmaToolName(call.name);
      this.sawToolActivity = true;
      this.lastToolName = toolName;
      if (toolName === "task") this.registerTaskDisplayName(call.id, call.args ?? {});
      emitDeepAgentsToolCall(this.options, { toolCallId: call.id, toolName, input: call.args ?? {} });
    }
  }

  async ownToolResult<T>(toolCallId: string | undefined, run: () => Promise<T>): Promise<T> {
    if (!toolCallId) return run();
    this.toolFrame.active.add(toolCallId);
    try {
      return await run();
    } finally {
      this.toolFrame.active.delete(toolCallId);
    }
  }

  private hasToolResult(toolCallId: string): boolean {
    return this.toolFrame.active.has(toolCallId) || this.toolFrame.results.has(toolCallId);
  }

  async persistToolResult(message: ToolMessage, toolName: string): Promise<SessionEvent | undefined> {
    const { runtime } = this.options;
    const append = runtime.toolResultLog?.append;
    const toolCallId = message.tool_call_id;
    if (!append || this.options.requiresConfirmation?.(toolName)) return;
    if (this.toolFrame.results.has(toolCallId)) return;
    const output = await getMessageText(message, toolName === "read");
    this.toolFrame.results.add(toolCallId);
    this.sawToolActivity = true;
    this.lastToolName = toolName;
    const events: Array<Promise<SessionEvent>> = [];
    emitToolResultEvent({
      ...runtime,
      broadcast: (event) => {
        const scoped = { ...event, session_thread_id: this.options.parentThreadId } as typeof event;
        events.push(append(scoped).then((seq) => ({ ...scoped, seq })));
      },
    }, { type: "tool-result", toolCallId, toolName, input: {}, output });
    try {
      return (await Promise.all(events))[0];
    } catch (cause) {
      throw new Error("one or more harness events failed to persist", { cause });
    }
  }

  async handleRun(run: DeepAgentsRunStream): Promise<void> {
    let output: DeepAgentsRunOutput | undefined;
    await Promise.all([
      this.consumeMessages(run.messages),
      this.consumeToolCalls(run.toolCalls),
      this.consumeSubagents(run.subagents),
      (async () => {
        output = await run.output;
      })(),
    ]);
    this.emitInterruptedToolCalls(output);
    await this.emitMissingFinalMessage(output);
  }

  /**
   * LangChain's HITL middleware interrupts in afterModel, before DeepAgent's
   * public message/toolCall streams publish the pending call. The invocation
   * result still contains both the AIMessage (including its stable call id)
   * and the HITL action request. Project that boundary into OMA so the Session
   * Event Log remains the only durable confirmation/resume source.
   */
  private emitInterruptedToolCalls(output?: DeepAgentsRunOutput): void {
    const requests = output?.__interrupt__?.flatMap((rawEntry) => {
      const entry = rawEntry as {
        value?: {
          actionRequests?: Array<{
            name?: string;
            args?: Record<string, unknown>;
          }>;
        };
      };
      return entry.value?.actionRequests ?? [];
    }) ?? [];
    if (requests.length === 0) return;

    const interruptedFrame = output?.messages?.findLast(isAiMessageLike) as {
      tool_calls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>;
    } | undefined;
    const outputCalls = this.toolFrame.lastModelCalls ?? interruptedFrame?.tool_calls ?? [];
    const claimed = new Set<number>();

    for (const request of requests) {
      if (!request.name) continue;
      const requestName = toOmaToolName(request.name);
      const matchIndex = outputCalls.findIndex((call, index) =>
        !claimed.has(index) && call.name && toOmaToolName(call.name) === requestName,
      );
      if (matchIndex >= 0) claimed.add(matchIndex);
      const matched = matchIndex >= 0 ? outputCalls[matchIndex] : undefined;
      const toolCallId = matched?.id ?? generateEventId();
      if (this.toolFrame.calls.has(toolCallId)) continue;

      this.toolFrame.calls.add(toolCallId);
      this.sawToolActivity = true;
      this.lastToolName = requestName;
      emitDeepAgentsToolCall(this.options, {
        toolCallId,
        toolName: requestName,
        input: request.args ?? matched?.args ?? {},
      });
    }
  }

  private async consumeSubagents(subagents?: AsyncIterable<unknown>): Promise<void> {
    if (!subagents) return;

    const active: Promise<void>[] = [];

    for await (const rawSubagent of subagents) {
      const subagent = rawSubagent as DeepAgentsRunStream & {
        name?: string;
        cause?: { type?: string; tool_call_id?: string };
      };
      const name = subagent.name ?? "deepagents-subagent";
      const threadId = subagentThreadId(subagent);
      const causeId = subagent.cause?.type === "toolCall"
        ? subagent.cause.tool_call_id
        : undefined;
      if (subagent.cause?.type === "toolCall" && subagent.cause.tool_call_id) {
        this.emittedSubagentCauseIds.add(subagent.cause.tool_call_id);
      }
      if (!causeId || !this.emittedTaskThreadIds.has(causeId)) {
        this.options.runtime.broadcast({
          type: "session.thread_created",
          session_thread_id: threadId,
          agent_id: `deepagents:${name}`,
          agent_name: (causeId && this.taskDisplayNames.get(causeId)) ?? name,
          parent_thread_id: this.options.parentThreadId ?? "sthr_primary",
        });
        if (causeId) this.emittedTaskThreadIds.add(causeId);
      }

      const childBridge = this.forThread(threadId);
      const work = (async () => {
        try {
          await childBridge.handleRun(subagent);
        } finally {
          this.options.runtime.broadcast({
            type: "session.thread_idle",
            session_thread_id: threadId,
          });
        }
      })();
      // A child may reject while the parent stream is still yielding more
      // children. Register a handler now; report the failure after draining.
      void work.catch(() => {});
      active.push(work);
    }
    // The stream can yield the next subagent before its predecessor finishes.
    // Drain each child concurrently while continuing to discover siblings.
    const outcomes = await Promise.allSettled(active);
    const failure = outcomes.find((outcome) => outcome.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }

  private async consumeMessages(messages?: AsyncIterable<unknown>): Promise<void> {
    if (!messages) return;

    for await (const message of messages) {
      if (isAiMessageLike(message)) {
        const toolCalls = (message as { tool_calls?: Array<{ id?: string; name: string; args?: unknown }> }).tool_calls ?? [];
        this.recordToolCalls(toolCalls as ModelToolCall[]);


        const text = (await getMessageText(message)).replace(/\s+$/, "");
        if (!text || toolCalls.length > 0) continue;
        await this.emitAgentMessage(text);
        continue;
      }

      if (isToolMessageLike(message)) {
        const toolCallId = (message as { tool_call_id?: string }).tool_call_id ?? generateEventId();
        if (this.options.runtime.pendingConfirmations?.includes(toolCallId)) continue;
        if (this.hasToolResult(toolCallId)) continue;
        this.toolFrame.results.add(toolCallId);
        this.sawToolActivity = true;
        this.lastToolName = toolNameFromMessage(message);
        emitToolResultEvent(this.options.runtime, {
          type: "tool-result",
          toolCallId,
          toolName: toolNameFromMessage(message),
          input: {},
          output: await getMessageText(message, this.lastToolName === "read"),
        });
      }
    }
  }

  private async consumeToolCalls(toolCalls?: AsyncIterable<unknown>): Promise<void> {
    if (!toolCalls) return;

    const outputs: Promise<void>[] = [];

    for await (const call of toolCalls) {
      const typed = call as {
        callId?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
        output?: Promise<unknown> | unknown;
      };
      const toolCallId = typed.callId ?? typed.id;
      const toolName = typed.name;
      if (!toolCallId || !toolName) continue;
      const omaToolName = toOmaToolName(toolName);

      if (omaToolName === "task") {
        this.registerTaskDisplayName(toolCallId, typed.input ?? {});
      }

      if (!this.toolFrame.calls.has(toolCallId)) {
        this.toolFrame.calls.add(toolCallId);
        this.sawToolActivity = true;
        this.lastToolName = omaToolName;
        emitDeepAgentsToolCall(this.options, {
          toolCallId,
          toolName: omaToolName,
          input: typed.input ?? {},
        });
      }

      // A native interrupt should normally leave this output unresolved. Do
      // not project one if a provider does expose it: SessionDO owns the
      // single canonical result after the user approves or denies the call.
      if (this.options.requiresConfirmation?.(omaToolName)) continue;

      if (omaToolName === "task") {
        this.ensureTaskThread({
          toolCallId,
          subagentType: typeof typed.input?.subagent_type === "string"
            ? typed.input.subagent_type
            : "general-purpose",
        });
      }

      if (this.hasToolResult(toolCallId)) continue;
      outputs.push(this.consumeToolOutput({
        toolCallId,
        toolName: omaToolName,
        input: typed.input ?? {},
        output: typed.output,
      }));
    }
    await Promise.all(outputs);
  }

  private async emitAgentMessage(text: string): Promise<void> {
    this.emittedAgentMessages += 1;
    const messageId = generateEventId();
    await this.options.runtime.broadcastStreamStart(messageId);
    await this.options.runtime.broadcastChunk(messageId, text);
    await this.options.runtime.broadcastStreamEnd(messageId, "completed");
    this.options.runtime.broadcast({
      type: "agent.message",
      message_id: messageId,
      content: [{ type: "text", text }],
    });
  }

  private ensureTaskThread(task: { toolCallId: string; subagentType: string }): void {
    if (this.emittedTaskThreadIds.has(task.toolCallId)) return;
    this.emittedTaskThreadIds.add(task.toolCallId);
    this.options.runtime.broadcast({
      type: "session.thread_created",
      session_thread_id: subagentThreadIdFromToolCall(task.toolCallId),
      agent_id: `deepagents:${task.subagentType}`,
      agent_name: this.taskDisplayNames.get(task.toolCallId) ?? task.subagentType,
      parent_thread_id: this.options.parentThreadId ?? "sthr_primary",
    });
  }

  private registerTaskDisplayName(toolCallId: string, input: Record<string, unknown>): void {
    if (this.taskDisplayNames.has(toolCallId)) return;
    const description = typeof input.description === "string" ? input.description.trim() : "";
    const previous = description ? this.taskAttemptsByDescription.get(description) : undefined;
    if (previous) {
      previous.attempts += 1;
      this.taskDisplayNames.set(toolCallId, `${previous.baseLabel} (retry ${previous.attempts})`);
      return;
    }
    this.taskOrdinal += 1;
    const baseLabel = formatDeepAgentsSubtaskLabel(this.taskOrdinal, description);
    if (description) this.taskAttemptsByDescription.set(description, { baseLabel, attempts: 0 });
    this.taskDisplayNames.set(toolCallId, baseLabel);
  }

  private async consumeToolOutput(task: {
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
    output: Promise<unknown> | unknown;
  }): Promise<void> {
    const output = await task.output;
    if (this.hasToolResult(task.toolCallId)) return;
    this.toolFrame.results.add(task.toolCallId);
    this.sawToolActivity = true;
    this.lastToolName = task.toolName;
    emitToolResultEvent(this.options.runtime, {
      type: "tool-result",
      toolCallId: task.toolCallId,
      toolName: task.toolName,
      input: task.input,
      output,
    });

    if (task.toolName === "task" && !this.emittedSubagentCauseIds.has(task.toolCallId)) {
      const text = extractDeepAgentsTaskText(output);
      if (!text) return;

      const threadId = subagentThreadIdFromToolCall(task.toolCallId);
      this.emittedSubagentCauseIds.add(task.toolCallId);
      const childRuntime: HarnessRuntime = {
        ...this.options.runtime,
        broadcast: (event) => {
          this.options.runtime.broadcast({
            ...event,
            session_thread_id: threadId,
          } as never);
        },
        broadcastStreamStart: async () => {},
        broadcastChunk: async () => {},
        broadcastStreamEnd: async () => {},
      };
      await new DeepAgentsEventBridge({
        runtime: childRuntime,
        tools: this.options.tools,
        parentThreadId: threadId,
        requiresConfirmation: this.options.requiresConfirmation,
      }).emitAgentMessage(text);
      this.options.runtime.broadcast({
        type: "session.thread_idle",
        session_thread_id: threadId,
      });
    }
  }

  private async emitMissingFinalMessage(output?: DeepAgentsRunOutput): Promise<void> {
    if (this.emittedAgentMessages > 0) return;

    const finalText = await this.extractFinalAssistantText(output?.messages);
    if (finalText) {
      await this.emitAgentMessage(finalText);
      return;
    }

    if (
      !this.sawToolActivity ||
      !this.lastToolName ||
      !DEEPAGENTS_INTRINSIC_TOOLS.has(this.lastToolName)
    ) {
      return;
    }
    await this.emitAgentMessage(this.toolOnlyCompletionText());
  }

  private async extractFinalAssistantText(messages?: unknown[]): Promise<string | undefined> {
    if (!Array.isArray(messages)) return undefined;

    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (!isAiMessageLike(message)) continue;
      const toolCalls = (message as { tool_calls?: unknown[] }).tool_calls ?? [];
      const text = (await getMessageText(message)).replace(/\s+$/, "");
      if (text && toolCalls.length === 0) return text;
    }
    return undefined;
  }

  private toolOnlyCompletionText(): string {
    switch (this.lastToolName) {
      case "write_todos":
        return "Updated the DeepAgents todo list.";
      case "task":
        return "Completed the DeepAgents subagent task.";
      default:
        return "Completed the tool call.";
    }
  }
}

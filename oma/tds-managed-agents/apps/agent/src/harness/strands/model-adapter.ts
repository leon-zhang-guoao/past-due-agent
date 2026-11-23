import { withReadImageBudget } from "../shared/read-images";
import type { ToolResultPart } from "ai";
import { jsonSchema, stepCountIs, streamText } from "ai";
import type { LanguageModel, ModelMessage } from "ai";
import {
  Model,
  ModelContentBlockDeltaEvent,
  ModelContentBlockStartEvent,
  ModelContentBlockStopEvent,
  ModelMessageStartEvent,
  ModelMessageStopEvent,
  ModelMetadataEvent,
  type BaseModelConfig,
  type CountTokensOptions,
  type Message,
  type ModelStreamEvent,
  type StreamOptions,
  type ToolSpec,
} from "@strands-agents/sdk";
import type { ModelRequestObserver } from "../shared/model-request-observer";
import { readModelStream, type ModelStreamRetryPolicy } from "../shared/model-stream-retry";

export interface StrandsModelAdapterOptions {
  omaModel: LanguageModel;
  systemPrompt?: string;
  abortSignal?: AbortSignal;
  reportUsage?: (inputTokens: number, outputTokens: number) => Promise<void>;
  observer?: ModelRequestObserver;
  project?: (messages: ModelMessage[]) => Promise<ModelMessage[]>;
  budget?: { input: number; output: number; source: string };
  retry?: ModelStreamRetryPolicy;
}

export interface AdaptedStrandsModel {
  model: Model<BaseModelConfig>;
}

function mapStopReason(reason: string | undefined): string {
  switch (reason) {
    case "tool-calls":
      return "toolUse";
    case "stop":
      return "endTurn";
    case "length":
      return "maxTokens";
    case "content-filter":
      return "contentFiltered";
    default:
      return reason ?? "endTurn";
  }
}

export function toAiMessages(messages: Message[]): ModelMessage[] {
  const toolNameById = new Map<string, string>();

  for (const message of messages) {
    for (const block of message.content) {
      if (block.type === "toolUseBlock") {
        toolNameById.set(block.toolUseId, block.name);
      }
    }
  }

  return messages.flatMap((message) => {
    const regularContent = message.content.flatMap((block): any[] => {
      switch (block.type) {
        case "textBlock":
          return [{ type: "text" as const, text: block.text }];
        case "toolUseBlock":
          return [{
            type: "tool-call" as const,
            toolCallId: block.toolUseId,
            toolName: block.name,
            input: block.input,
          }];
        default:
          return [];
      }
    });
    const toolResults = message.content.flatMap((block): any[] => {
      if (block.type !== "toolResultBlock") return [];
      return [{
        type: "tool-result" as const,
        toolCallId: block.toolUseId,
        toolName: toolNameById.get(block.toolUseId) ?? "unknown",
        output: toolResultOutput(block),
      }];
    });
    const aiMessages: any[] = [];
    if (toolResults.length > 0) {
      aiMessages.push({ role: "tool" as const, content: toolResults });
    }
    if (regularContent.length > 0) {
      aiMessages.push({ role: message.role, content: regularContent });
    }
    return aiMessages;
  }) as ModelMessage[];
}

/**
 * OpenAI-compatible providers require every assistant tool call to be
 * immediately followed by a result for the same id. Strands may supply an
 * interrupted in-flight call while it advances its own internal loop, so
 * enforce that invariant at the provider boundary as well as in durable
 * history replay.
 */
export function retainCompleteAiToolCallPairs(messages: ModelMessage[]): ModelMessage[] {
  const sanitized: ModelMessage[] = [];

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index] as { role: string; content: Array<{ type?: string; toolCallId?: string }> };
    if (message.role !== "assistant" || !Array.isArray(message.content)) {
      if (message.role !== "tool") sanitized.push(messages[index]!);
      continue;
    }

    const callIds = new Set(
      message.content
        .filter((part) => part.type === "tool-call" && typeof part.toolCallId === "string")
        .map((part) => part.toolCallId!),
    );
    if (callIds.size === 0) {
      sanitized.push(messages[index]!);
      continue;
    }

    const toolMessages: Array<{ original: ModelMessage; resultIds: Set<string> }> = [];
    let cursor = index + 1;
    while (cursor < messages.length) {
      const candidate = messages[cursor] as { role: string; content: Array<{ toolCallId?: string }> };
      if (candidate.role !== "tool") break;
      toolMessages.push({
        original: messages[cursor]!,
        resultIds: new Set(
          candidate.content
            .map((part) => part.toolCallId)
            .filter((id): id is string => typeof id === "string"),
        ),
      });
      cursor += 1;
    }

    const resultIds = new Set(toolMessages.flatMap((entry) => [...entry.resultIds]));
    const completeIds = new Set([...callIds].filter((id) => resultIds.has(id)));
    const content = message.content.filter(
      (part) => part.type !== "tool-call" || completeIds.has(part.toolCallId ?? ""),
    );
    if (content.length > 0) {
      sanitized.push({ ...messages[index]!, content } as ModelMessage);
    }
    const emittedResults = new Set<string>();
    for (const toolMessage of toolMessages) {
      const original = toolMessage.original as { content: Array<{ toolCallId?: string }> };
      const content = original.content.filter((part) => {
        const id = part.toolCallId;
        if (!id || !completeIds.has(id) || emittedResults.has(id)) return false;
        emittedResults.add(id);
        return true;
      });
      if (content.length > 0) {
        sanitized.push({ ...toolMessage.original, content } as ModelMessage);
      }
    }
    index = cursor - 1;
  }

  return sanitized;
}

function toolResultOutput(block: Extract<Message["content"][number], { type: "toolResultBlock" }>): ToolResultPart["output"] {
  if (block.content.some((part) => part.type === "imageBlock" && part.source.type === "imageSourceBytes")) {
    return {
      type: "content",
      value: block.content.flatMap((part): Array<{ type: "text"; text: string } | { type: "image-data"; data: string; mediaType: string }> => {
        if (part.type === "imageBlock" && part.source.type === "imageSourceBytes") {
          return [{ type: "image-data", data: Buffer.from(part.source.bytes).toString("base64"), mediaType: `image/${part.format}` }];
        }
        return part.type === "textBlock" ? [{ type: "text", text: part.text }] : [];
      }),
    };
  }
  return { type: "text", value: toolResultText(block) };
}

function toolResultText(block: Extract<Message["content"][number], { type: "toolResultBlock" }>): string {
  if (block.content.length === 1 && block.content[0]?.type === "textBlock") {
    return block.content[0].text;
  }
  return block.content.map((item) => JSON.stringify(item.toJSON())).join("\n");
}

function toAiTools(toolSpecs: ToolSpec[] | undefined): Record<string, { description: string; inputSchema: unknown }> | undefined {
  if (!toolSpecs || toolSpecs.length === 0) return undefined;

  return Object.fromEntries(
    toolSpecs.map((spec) => [
      spec.name,
      {
        description: spec.description,
        inputSchema: jsonSchema(unwrapJsonSchema(spec.inputSchema) as never),
      },
    ]),
  );
}

function unwrapJsonSchema(inputSchema: unknown): unknown {
  if (
    inputSchema
    && typeof inputSchema === "object"
    && "jsonSchema" in inputSchema
  ) {
    return (inputSchema as { jsonSchema: unknown }).jsonSchema;
  }
  return inputSchema;
}

function isValidJsonText(value: string): boolean {
  if (!value.trim()) return false;
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

function normalizeToolInputChunks(chunks: string[]): string {
  const joined = chunks.join("");
  if (!joined) return "";
  if (isValidJsonText(joined)) return joined;

  for (let index = 1; index < chunks.length; index += 1) {
    const suffix = chunks.slice(index).join("");
    if (isValidJsonText(suffix)) return suffix;
  }

  return joined;
}

class OmaBackedStrandsModel extends Model<BaseModelConfig> {
  private config: BaseModelConfig;

  constructor(private readonly options: StrandsModelAdapterOptions) {
    super();
    const candidate = options.omaModel as { modelId?: string; specificationVersion?: string };
    this.config = {
      modelId: candidate.modelId ?? candidate.specificationVersion,
      ...(options.budget ? {
        // The native proactive threshold compares input tokens to this limit.
        contextWindowLimit: options.budget.input,
        maxTokens: options.budget.output,
      } : {}),
    };
  }

  updateConfig(modelConfig: BaseModelConfig): void {
    this.config = { ...this.config, ...modelConfig };
  }

  getConfig(): BaseModelConfig {
    return this.config;
  }

  private async providerMessages(messages: Message[]): Promise<ModelMessage[]> {
    const paired = retainCompleteAiToolCallPairs(toAiMessages(messages));
    return this.options.project ? this.options.project(paired) : paired;
  }

  private estimate(messages: ModelMessage[], options?: CountTokensOptions): number {
    const system = options?.systemPrompt ?? this.options.systemPrompt;
    return 256 + Math.ceil(new TextEncoder().encode(JSON.stringify([messages, system, options?.toolSpecs])).byteLength / 4);
  }

  async countTokens(messages: Message[], options?: CountTokensOptions): Promise<number> {
    if (!this.options.budget) return super.countTokens(messages, options);
    if (options) return this.estimate(await this.providerMessages(messages), options);
    // The SDK also counts a delta containing the latest tool results without
    // their preceding model message. Keep those results in the estimate.
    const delta = toAiMessages(messages);
    const projected = this.options.project ? await this.options.project(delta) : delta;
    return Math.ceil(new TextEncoder().encode(JSON.stringify(projected)).byteLength / 4);
  }

  async *stream(messages: Message[], options?: StreamOptions): AsyncIterable<ModelStreamEvent> {
    yield new ModelMessageStartEvent({ type: "modelMessageStartEvent", role: "assistant" });

    let activeBlockType: "text" | "reasoning" | "tool" | null = null;
    let sawToolStart = false;
    let activeToolUseId: string | null = null;
    let toolInputChunks: string[] = [];
    let toolInputFlushed = false;

    const flushActiveToolInput = async function* (): AsyncGenerator<ModelStreamEvent, void, undefined> {
      if (activeBlockType !== "tool" || toolInputFlushed) return;
      const input = normalizeToolInputChunks(toolInputChunks);
      toolInputChunks = [];
      toolInputFlushed = true;
      if (!input) return;
      yield new ModelContentBlockDeltaEvent({
        type: "modelContentBlockDeltaEvent",
        delta: { type: "toolUseInputDelta", input },
      });
    };

    const closeActiveBlock = async function* (): AsyncGenerator<ModelStreamEvent, void, undefined> {
      if (!activeBlockType) return;
      if (activeBlockType === "tool") {
        yield* flushActiveToolInput();
      }
      yield new ModelContentBlockStopEvent({ type: "modelContentBlockStopEvent" });
      activeBlockType = null;
      sawToolStart = false;
      activeToolUseId = null;
      toolInputChunks = [];
      toolInputFlushed = false;
    };

    const ensureStarted = async function* (
      blockType: "text" | "reasoning" | "tool",
      toolStart?: { name: string; toolUseId: string },
    ): AsyncGenerator<ModelStreamEvent, void, undefined> {
      if (activeBlockType === blockType) {
        if (blockType !== "tool") return;
        if (sawToolStart && (!toolStart || activeToolUseId === toolStart.toolUseId)) return;
      }
      yield* closeActiveBlock();
      activeBlockType = blockType;
      if (blockType === "tool" && toolStart) {
        sawToolStart = true;
        activeToolUseId = toolStart.toolUseId;
        toolInputChunks = [];
        toolInputFlushed = false;
        yield new ModelContentBlockStartEvent({
          type: "modelContentBlockStartEvent",
          start: {
            type: "toolUseStart",
            name: toolStart.name,
            toolUseId: toolStart.toolUseId,
          },
        });
        return;
      }
      yield new ModelContentBlockStartEvent({ type: "modelContentBlockStartEvent" });
    };

    const aiMessages = await this.providerMessages(messages);
    const budget = this.options.budget;
    const estimatedInput = budget ? this.estimate(aiMessages, options) : undefined;
    if (budget && estimatedInput !== undefined && estimatedInput > budget.input) {
      throw new Error(`Strands request requires approximately ${estimatedInput} input tokens, exceeding the ${budget.input}-token input budget (${budget.source}).`);
    }
    const aiTools = toAiTools(options?.toolSpecs);

    const stream = readModelStream((abortSignal) => streamText({
      model: withReadImageBudget(this.options.omaModel),
      system: typeof options?.systemPrompt === "string"
        ? options.systemPrompt
        : this.options.systemPrompt,
      messages: aiMessages,
      tools: aiTools as never,
      stopWhen: stepCountIs(1) as never,
      abortSignal,
      // The opt-in timeout policy owns the retry budget for this Strands step.
      ...(this.options.retry ? { maxRetries: 0 } : {}),
      ...(budget ? { maxOutputTokens: budget.output } : {}),
      // Consume errors from fullStream so the observer records the original failure.
      onError: () => {},
    }), {
      signal: this.options.abortSignal,
      observer: this.options.observer,
      retry: this.options.retry,
      hasOutput: (part) => {
        switch (part.type) {
          case "text-delta":
          case "reasoning-delta":
            return part.text.length > 0;
          case "tool-input-start":
          case "tool-input-delta":
          case "tool-call":
            return true;
          default:
            return false;
        }
      },
      // Reasoning deltas are observable diagnostics, but do not commit a
      // user-facing answer or tool side effect. A timeout during reasoning
      // can safely retry while the step budget remains.
      canRetryAfterOutput: (part) => part.type === "reasoning-delta",
    });

    let finishReason = "endTurn";
    let usageEvent: ModelMetadataEvent | undefined;

    try {
      let next = await stream.next();
      for (; !next.done; next = await stream.next()) {
        const part = next.value;
        const chunk = part as { type: string; [key: string]: unknown };
        switch (chunk.type) {
        case "text-delta":
          if (!chunk.text) break;
          for await (const event of ensureStarted("text")) yield event;
          yield new ModelContentBlockDeltaEvent({
            type: "modelContentBlockDeltaEvent",
            delta: { type: "textDelta", text: String(chunk.text ?? "") },
          });
          break;
        case "reasoning-delta":
          if (!chunk.text) break;
          for await (const event of ensureStarted("reasoning")) yield event;
          yield new ModelContentBlockDeltaEvent({
            type: "modelContentBlockDeltaEvent",
            delta: { type: "reasoningContentDelta", text: String(chunk.text ?? "") },
          });
          break;
        case "tool-input-start":
          for await (const event of ensureStarted("tool", {
            name: String(chunk.toolName ?? ""),
            toolUseId: String(chunk.id ?? ""),
          })) yield event;
          break;
        case "tool-input-delta":
          for await (const event of ensureStarted("tool")) yield event;
          toolInputChunks.push(String(chunk.delta ?? ""));
          toolInputFlushed = false;
          break;
        case "tool-input-end":
          for await (const event of flushActiveToolInput()) yield event;
          break;
        }
      }

      const steps = next.value;
      let inputTokens = 0;
      let outputTokens = 0;
      for (const step of steps) {
        finishReason = mapStopReason(step.finishReason);
        for await (const event of closeActiveBlock()) yield event;

        if (step.usage || estimatedInput !== undefined) {
          inputTokens += step.usage?.inputTokens ?? estimatedInput ?? 0;
          outputTokens += step.usage?.outputTokens ?? 0;
          usageEvent = new ModelMetadataEvent({
            type: "modelMetadataEvent",
            usage: {
              inputTokens: step.usage.inputTokens ?? 0,
              outputTokens: step.usage.outputTokens ?? 0,
              totalTokens: (step.usage.inputTokens ?? 0) + (step.usage.outputTokens ?? 0),
            },
          });
          yield usageEvent;
          if (step.usage && this.options.reportUsage) {
            await this.options.reportUsage(
              step.usage.inputTokens ?? 0,
              step.usage.outputTokens ?? 0,
            );
          }
        }
      }
      this.options.observer?.end({
        finishReason,
        inputTokens: steps.reduce((total, step) => total + (step.usage?.inputTokens ?? 0), 0),
        outputTokens,
      });
    } catch (error) {
      this.options.observer?.error(error);
      throw error;
    } finally {
      await stream.return([]);
    }

    yield new ModelMessageStopEvent({
      type: "modelMessageStopEvent",
      stopReason: finishReason,
    });
  }
}

export class StrandsModelAdapter {
  static create(options: StrandsModelAdapterOptions): AdaptedStrandsModel {
    return {
      model: new OmaBackedStrandsModel(options),
    };
  }
}

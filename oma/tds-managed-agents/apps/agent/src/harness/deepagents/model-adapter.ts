import { isReadTool, withReadImageBudget } from "../shared/read-images";
import { generateText, jsonSchema, wrapLanguageModel } from "ai";
import { ModelError } from "@open-managed-agents/shared";
import type { LanguageModel, ModelMessage } from "ai";
import {
  BaseChatModel,
  type BaseChatModelCallOptions,
  type BindToolsInput,
} from "@langchain/core/language_models/chat_models";
import type { BaseLanguageModelInput } from "@langchain/core/language_models/base";
import { AIMessage, type AIMessageChunk, type BaseMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import type { Runnable } from "@langchain/core/runnables";
import type { ModelRequestObserver } from "../shared/model-request-observer";

export interface DeepAgentsModelAdapterOptions {
  omaModel: LanguageModel;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  projectToolResults?: (messages: ModelMessage[]) => Promise<ModelMessage[]>;
  abortSignal?: AbortSignal;
  reportUsage?: (inputTokens: number, outputTokens: number) => Promise<void>;
  observer?: ModelRequestObserver;
}

type DeepAgentsCallOptions = BaseChatModelCallOptions & { tools?: BindToolsInput[] };

function contentText(content: BaseMessage["content"]): string {
  if (typeof content === "string") return content;
  return content.map((part) => {
    if (typeof part === "string") return part;
    if (part && typeof part === "object" && "text" in part) return String(part.text);
    return JSON.stringify(part);
  }).join("\n");
}

function toAiMessages(messages: BaseMessage[]): ModelMessage[] {
  const toolNames = new Map<string, string>();
  for (const message of messages) {
    if (message.getType() !== "ai") continue;
    for (const call of (message as AIMessage).tool_calls ?? []) {
      toolNames.set(call.id ?? "", call.name);
    }
  }

  return messages.map((message) => {
    switch (message.getType()) {
      case "system":
        return { role: "system", content: contentText(message.content) };
      case "human":
        return { role: "user", content: contentText(message.content) };
      case "tool": {
        const toolMessage = message as BaseMessage & { tool_call_id: string; name?: string };
        const images = Array.isArray(message.content) && isReadTool(toolMessage.name ?? toolNames.get(toolMessage.tool_call_id) ?? "")
          ? message.content.flatMap((part) =>
              typeof part === "object" && part.type === "image" && "data" in part && typeof part.data === "string"
                && "mimeType" in part && typeof part.mimeType === "string"
                ? [{ type: "image-data" as const, data: part.data, mediaType: part.mimeType }]
                : [])
          : [];
        return {
          role: "tool",
          content: [{
            type: "tool-result",
            toolCallId: toolMessage.tool_call_id,
            toolName: toolMessage.name ?? toolNames.get(toolMessage.tool_call_id) ?? "unknown",
            output: images.length ? { type: "content", value: images } : { type: "text", value: contentText(message.content) },
          }],
        };
      }
      case "ai": {
        const aiMessage = message as AIMessage;
        const content: Array<Record<string, unknown>> = [];
        const text = contentText(aiMessage.content);
        if (text) content.push({ type: "text", text });
        for (const call of aiMessage.tool_calls ?? []) {
          content.push({
            type: "tool-call",
            toolCallId: call.id,
            toolName: call.name,
            input: call.args,
          });
        }
        return { role: "assistant", content };
      }
      default:
        return { role: "user", content: contentText(message.content) };
    }
  }) as ModelMessage[];
}

function normalizeTool(tool: BindToolsInput) {
  const candidate = tool as Record<string, any>;
  const fn = candidate.function as Record<string, any> | undefined;
  const name = String(candidate.name ?? fn?.name ?? "");
  return [name, {
    description: String(candidate.description ?? fn?.description ?? ""),
    inputSchema: toAiInputSchema(candidate.schema ?? candidate.inputSchema ?? fn?.parameters),
  }] as const;
}

function toAiInputSchema(inputSchema: unknown): unknown {
  if (inputSchema === undefined) return undefined;
  if (
    inputSchema
    && typeof inputSchema === "object"
    && "jsonSchema" in inputSchema
  ) {
    return inputSchema;
  }
  if (
    inputSchema
    && typeof inputSchema === "object"
    && "safeParse" in inputSchema
  ) {
    return inputSchema;
  }
  return jsonSchema(inputSchema as never);
}

function toAiTools(tools: BindToolsInput[] | undefined) {
  if (!tools?.length) return undefined;
  return Object.fromEntries(tools.map(normalizeTool));
}

function toAiToolChoice(choice: DeepAgentsCallOptions["tool_choice"]) {
  if (!choice || choice === "auto") return "auto" as const;
  if (choice === "none") return "none" as const;
  if (choice === "any" || choice === "required") return "required" as const;
  if (typeof choice === "string") return { type: "tool" as const, toolName: choice };
  const candidate = choice as Record<string, any>;
  const name = candidate.name ?? candidate.function?.name;
  return name ? { type: "tool" as const, toolName: String(name) } : "auto" as const;
}

class OmaBackedDeepAgentsModel extends BaseChatModel<DeepAgentsCallOptions> {
  constructor(private readonly options: DeepAgentsModelAdapterOptions) {
    super({});
  }

  override get profile() {
    return this.options.maxInputTokens === undefined ? super.profile : { maxInputTokens: this.options.maxInputTokens };
  }

  _llmType(): string {
    return "oma";
  }

  bindTools(
    tools: BindToolsInput[],
    kwargs?: Partial<DeepAgentsCallOptions>,
  ): Runnable<BaseLanguageModelInput, AIMessageChunk, DeepAgentsCallOptions> {
    return this.withConfig({ ...kwargs, tools } as DeepAgentsCallOptions) as Runnable<
      BaseLanguageModelInput,
      AIMessageChunk,
      DeepAgentsCallOptions
    >;
  }

  async _generate(messages: BaseMessage[], options: DeepAgentsCallOptions): Promise<ChatResult> {
    this.options.observer?.start();
    let result;
    try {
      const model = this.options.omaModel;
      const limit = this.options.maxInputTokens;
      const boundedModel = limit === undefined || typeof model === "string" || model.specificationVersion !== "v3"
        ? model : wrapLanguageModel({
        model,
        middleware: {
          specificationVersion: "v3",
          async transformParams({ params }) {
            const estimatedTokens = Math.ceil(new TextEncoder().encode(JSON.stringify([params.prompt, params.tools])).byteLength / 4);
            if (estimatedTokens > limit) {
              throw new ModelError(`DeepAgents model input exceeds the configured budget (${estimatedTokens} > ${limit} tokens).`);
            }
            return params;
          },
        },
      });
      const providerMessages = toAiMessages(messages);
      result = await generateText({
        model: withReadImageBudget(boundedModel),
        messages: await this.options.projectToolResults?.(providerMessages) ?? providerMessages,
        tools: toAiTools(options.tools) as never,
        toolChoice: toAiToolChoice(options.tool_choice),
        maxOutputTokens: this.options.maxOutputTokens,
        abortSignal: options.signal ?? this.options.abortSignal,
      });
    } catch (error) {
      this.options.observer?.error(error);
      throw error;
    }
    const inputTokens = result.usage.inputTokens ?? 0;
    const outputTokens = result.usage.outputTokens ?? 0;
    this.options.observer?.end({
      finishReason: result.finishReason,
      inputTokens,
      outputTokens,
      cacheReadInputTokens: result.usage.inputTokenDetails?.cacheReadTokens,
      cacheCreationInputTokens: result.usage.inputTokenDetails?.cacheWriteTokens,
      finalTextLength: result.text.length,
      providerResponseId: result.response?.id,
    });
    if (this.options.reportUsage) await this.options.reportUsage(inputTokens, outputTokens);

    const message = new AIMessage({
      content: result.text,
      tool_calls: result.toolCalls.map((call) => ({
        id: call.toolCallId,
        name: call.toolName,
        args: call.input && typeof call.input === "object"
          ? call.input as Record<string, unknown>
          : { value: call.input },
        type: "tool_call" as const,
      })),
      usage_metadata: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
      },
      response_metadata: { finish_reason: result.finishReason },
    });
    return {
      generations: [{ text: result.text, message }],
      llmOutput: { tokenUsage: { promptTokens: inputTokens, completionTokens: outputTokens } },
    };
  }
}

export class DeepAgentsModelAdapter {
  static create(options: DeepAgentsModelAdapterOptions): BaseChatModel {
    return new OmaBackedDeepAgentsModel(options);
  }
}

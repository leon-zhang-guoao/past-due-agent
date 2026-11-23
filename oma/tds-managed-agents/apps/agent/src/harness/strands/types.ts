import type { ContentBlock } from "@open-managed-agents/shared";

export interface StrandsToolUseBlock {
  type: "toolUseBlock";
  toolUseId: string;
  name: string;
  input: Record<string, unknown>;
}

export interface StrandsToolResultBlock {
  type: "toolResultBlock";
  toolUseId: string;
  name?: string;
  status: "success" | "error";
  content: ContentBlock[];
}

export interface StrandsToolSpec {
  name: string;
  description: string;
  inputSchema: unknown;
}

export interface StrandsToolContext {
  toolUse: {
    name: string;
    toolUseId: string;
    input: Record<string, unknown>;
  };
  invocationState?: Record<string, unknown>;
}

export type StrandsToolStreamGenerator = AsyncGenerator<never, StrandsToolResultBlock, undefined>;

export interface StrandsTool {
  name: string;
  description: string;
  toolSpec: StrandsToolSpec;
  stream(toolContext: StrandsToolContext): StrandsToolStreamGenerator;
}

export type StrandsMessageContentBlock =
  | ContentBlock
  | StrandsToolUseBlock
  | StrandsToolResultBlock;

export interface StrandsMessage {
  role: "user" | "assistant";
  content: StrandsMessageContentBlock[];
}

export interface StrandsTextDeltaEvent {
  type: "textDelta";
  text: string;
}

export type StrandsModelStreamEvent = StrandsTextDeltaEvent;

export interface StrandsModelUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface StrandsAggregatedResult {
  message: StrandsMessage;
  finishReason?: string;
  usage?: StrandsModelUsage;
}

export interface StrandsStreamOptions {
  systemPrompt?: string;
  tools?: Record<string, unknown>;
}

export interface StrandsModel {
  modelId?: string;
  streamAggregated(
    messages: StrandsMessage[],
    options?: StrandsStreamOptions,
  ): AsyncGenerator<StrandsModelStreamEvent, StrandsAggregatedResult, undefined>;
}

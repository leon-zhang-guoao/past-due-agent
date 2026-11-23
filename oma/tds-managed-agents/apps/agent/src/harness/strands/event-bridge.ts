import type { AgentResult, AgentStreamEvent, ToolResultBlock, ToolUseBlock } from "@strands-agents/sdk";
import { generateEventId } from "@open-managed-agents/shared";
import type { HarnessRuntime } from "../interface";
import { emitToolCallEvent, emitToolResultEvent } from "../shared/tool-event-bridge";

export interface StrandsEventBridgeOptions {
  runtime: HarnessRuntime;
  tools: Record<string, unknown>;
  internalTool?: string;
  requiresConfirmation?: (toolName: string) => boolean;
}

function sdkToolCallToPart(block: ToolUseBlock) {
  return {
    type: "tool-call" as const,
    toolCallId: block.toolUseId,
    toolName: block.name,
    input: block.input as Record<string, unknown>,
  };
}

function sdkToolResultToPart(block: ToolResultBlock, toolName: string) {
  return {
    type: block.status === "error" ? "tool-error" as const : "tool-result" as const,
    toolCallId: block.toolUseId,
    toolName,
    output: block.content.map((entry) =>
      entry.type === "imageBlock"
        ? { type: "text", text: "[Image inspected. Read the file again to inspect it.]" }
        : entry.type === "textBlock"
        ? { type: "text", text: entry.text }
        : JSON.stringify(entry.toJSON()),
    ),
    error: block.error?.message,
  };
}

export class StrandsEventBridge {
  private currentMessageId: string | null = null;
  private readonly pendingToolCalls = new Map<string, string>();
  private readonly deferredToolCalls = new Set<string>();

  constructor(private readonly options: StrandsEventBridgeOptions) {}

  /**
   * Some Strands stream transports yield InterruptEvent; others surface only
   * the terminal AgentResult with stopReason=interrupt. Both must map to the
   * same durable OMA confirmation state.
   */
  private deferConfirmations(): void {
    const candidates = [...this.pendingToolCalls.entries()]
      .filter(([toolCallId, toolName]) =>
        !this.deferredToolCalls.has(toolCallId) &&
        this.options.requiresConfirmation?.(toolName),
      );

    if (candidates.length === 0) {
      throw new Error(
        "Strands HITL interrupt could not be mapped to an OMA always_ask tool call.",
      );
    }

    this.options.runtime.pendingConfirmations ??= [];
    for (const [toolCallId] of candidates) {
      this.deferredToolCalls.add(toolCallId);
      this.options.runtime.pendingConfirmations.push(toolCallId);
    }
  }

  async handleEvent(event: AgentStreamEvent): Promise<void> {
    switch (event.type) {
      case "modelStreamUpdateEvent":
        if (event.event.type === "modelContentBlockDeltaEvent" && event.event.delta.type === "textDelta") {
          if (!this.currentMessageId) {
            this.currentMessageId = generateEventId();
            await this.options.runtime.broadcastStreamStart(this.currentMessageId);
          }
          await this.options.runtime.broadcastChunk(this.currentMessageId, event.event.delta.text);
        }
        break;
      case "contentBlockEvent":
        if (event.contentBlock.type === "reasoningBlock") {
          this.options.runtime.broadcast({
            type: "agent.thinking",
            text: event.contentBlock.text ?? "",
          });
        }
        break;
      case "modelMessageEvent":
        for (const block of event.message.content) {
          if (block.type === "textBlock") {
            const messageId = this.currentMessageId ?? generateEventId();
            if (this.currentMessageId) {
              await this.options.runtime.broadcastStreamEnd(this.currentMessageId, "completed");
            }
            this.options.runtime.broadcast({
              type: "agent.message",
              message_id: messageId,
              content: [{ type: "text", text: block.text.replace(/\s+$/, "") }],
            });
            this.currentMessageId = null;
            continue;
          }

          if (block.type === "toolUseBlock") {
            emitToolCallEvent(this.options.runtime, this.options.tools, sdkToolCallToPart(block), {
              internalTool: block.name === this.options.internalTool,
              evaluatedPermission: this.options.requiresConfirmation?.(block.name) ? "ask" : undefined,
            });
            this.pendingToolCalls.set(block.toolUseId, block.name);
          }
        }
        break;
      case "interruptEvent": {
        if (event.interrupt.source !== "hook") break;
        this.deferConfirmations();
        break;
      }
      case "toolResultEvent":
        emitToolResultEvent(
          this.options.runtime,
          sdkToolResultToPart(event.result, this.pendingToolCalls.get(event.result.toolUseId) ?? "unknown") as never,
        );
        this.pendingToolCalls.delete(event.result.toolUseId);
        break;
    }
  }

  async handleFinalResult(result: AgentResult): Promise<void> {
    if (result.stopReason === "interrupt" && this.deferredToolCalls.size === 0) {
      this.deferConfirmations();
    }
    if (!this.currentMessageId) return;
    await this.options.runtime.broadcastStreamEnd(
      this.currentMessageId,
      result.stopReason === "cancelled" ? "aborted" : "completed",
    );
    this.currentMessageId = null;
  }

  async abort(): Promise<void> {
    this.flushInterruptedToolCalls();
    if (!this.currentMessageId) return;
    await this.options.runtime.broadcastStreamEnd(this.currentMessageId, "aborted", "model_error");
    this.currentMessageId = null;
  }

  /** Close any tool calls that Strands emitted before its stream failed. */
  flushInterruptedToolCalls(): void {
    for (const [toolCallId, toolName] of this.pendingToolCalls) {
      if (this.deferredToolCalls.has(toolCallId)) continue;
      emitToolResultEvent(this.options.runtime, {
        type: "tool-error",
        toolCallId,
        toolName,
        error: "Strands execution stopped before the tool returned a result.",
      } as never);
    }
    this.pendingToolCalls.clear();
    this.deferredToolCalls.clear();
  }
}

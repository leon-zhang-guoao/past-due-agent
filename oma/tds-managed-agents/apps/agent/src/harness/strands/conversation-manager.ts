import { SummarizingConversationManager, TextBlock, type ConversationManagerReduceOptions } from "@strands-agents/sdk";
import type { ModelMessage } from "ai";
import { saveDefaultContext } from "../default-context-checkpoint";
import type { HarnessRuntime } from "../interface";
import { retainCompleteAiToolCallPairs, toAiMessages } from "./model-adapter";
import { logAgentRuntime } from "../runtime-log";

export class SessionStrandsConversationManager extends SummarizingConversationManager {
  private readonly references: Set<string>;

  constructor(
    private readonly runtime: HarnessRuntime,
    private readonly project: (messages: ModelMessage[]) => Promise<ModelMessage[]>,
    compressionThreshold: number,
    references: string[],
  ) {
    super({
      proactiveCompression: { compressionThreshold },
      preserveRecentMessages: 6,
    });
    this.references = new Set(references);
  }

  override async reduce(options: ConversationManagerReduceOptions): Promise<boolean> {
    const before = [...options.agent.messages];
    if (!(await super.reduce(options))) return false;

    const former = new Set(before);
    const retained = new Set(options.agent.messages);
    const summary = options.agent.messages.find((message) => !former.has(message));
    const summaryText = summary?.content.flatMap((block) => block.type === "textBlock" ? [block.text] : []).join("\n");
    if (!summary || !summaryText?.trim()) {
      options.agent.messages.splice(0, options.agent.messages.length, ...before);
      return false;
    }

    const compacted = before.filter((message) => !retained.has(message));
    const last = compacted.at(-1)?.content.at(-1);
    if (last?.type !== "toolResultBlock") return true;

    try {
      const projected = await this.project(retainCompleteAiToolCallPairs(toAiMessages(compacted)));
      for (const message of projected) {
        if (message.role !== "tool") continue;
        for (const part of message.content) {
          if (part.type !== "tool-result" || part.output.type !== "text") continue;
          const reference = part.output.value.match(/^Oversized tool result\. Preview \[0,\d+\) of \d+ UTF-16 code units\. Reference (result:[^\s]+:\d+)\. Use /)?.[1];
          if (reference) this.references.add(reference);
        }
      }
      if (this.references.size > 0) {
        summary.content.push(new TextBlock(`Available tool result references: ${[...this.references].join(", ")}.`));
      }
      await saveDefaultContext(this.runtime, {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: last.toolUseId, toolName: "", output: { type: "text", value: "" } }],
      }, { summary: summaryText, references: [...this.references] });
    } catch (error) {
      // The original Session log is still replayable and the active turn
      // already has a reduced conversation.
      logAgentRuntime("warn", "strands.conversation_handoff_save_failed", "Could not save a conversation handoff", { err: error });
    }
    return true;
  }
}

import { projectToolHistory } from "../../runtime/model-step-events";
import { omitHistoricalReadImages } from "../shared/read-images";
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from "langchain";
import type {
  AgentCustomToolUseEvent,
  AgentMcpToolResultEvent,
  AgentMcpToolUseEvent,
  AgentMessageEvent,
  AgentToolResultEvent,
  AgentToolUseEvent,
  ContentBlock,
  SessionEvent,
  UserMessageEvent,
} from "@open-managed-agents/shared";
import { toDeepAgentsToolName } from "./tool-adapter";
import { selectCompactedHistory, serializeCompactionSummary } from "../../runtime/history";

function toText(content: string | ContentBlock[]): string {
  if (typeof content === "string") return content;
  return content
    .map((block) => block.type === "text" ? block.text : `[${block.type}]`)
    .join("\n");
}

function appendUserMessage(messages: BaseMessage[], event: UserMessageEvent): void {
  messages.push(new HumanMessage(toText(event.content)));
}

function appendAssistantMessage(messages: BaseMessage[], event: AgentMessageEvent): void {
  messages.push(new AIMessage(toText(event.content)));
}

type ToolUseEvent = AgentToolUseEvent | AgentCustomToolUseEvent | AgentMcpToolUseEvent;
type ToolResultEvent = AgentToolResultEvent | AgentMcpToolResultEvent;

function appendToolUses(
  messages: BaseMessage[],
  events: ToolUseEvent[],
): void {
  messages.push(new AIMessage({
    content: "",
    tool_calls: events.map((event) => ({
      id: event.id,
      name: toDeepAgentsToolName(event.name),
      args: event.input,
    })),
  }));
}

function toolResultId(event: ToolResultEvent): string {
  return "mcp_tool_use_id" in event ? event.mcp_tool_use_id : event.tool_use_id;
}

function appendToolResult(messages: BaseMessage[], event: ToolResultEvent, preview?: string): void {
  messages.push(new ToolMessage({
    content: preview ?? toText(event.content),
    tool_call_id: toolResultId(event),
  }));
}

function appendInterruptedToolResult(messages: BaseMessage[], toolCallId: string): void {
  messages.push(new ToolMessage({
    content: "Tool call result is unavailable because the previous execution was interrupted. Retry the task if needed.",
    tool_call_id: toolCallId,
  }));
}

export class DeepAgentsHistoryAdapter {
  static toMessages(
    events: SessionEvent[],
    options?: { excludeUserMessageIds?: string[]; previewResult?: (event: ToolResultEvent) => string | undefined },
  ): BaseMessage[] {
    const compacted = selectCompactedHistory(projectToolHistory(omitHistoricalReadImages(events)));
    const contextEvents = compacted.events;
    const messages: BaseMessage[] = compacted.summary
      ? [new HumanMessage(serializeCompactionSummary(compacted.summary))]
      : [];
    const excludedIds = new Set(options?.excludeUserMessageIds ?? []);
    let queuedToolUses: ToolUseEvent[] = [];
    let awaitingResults = new Set<string>();

    // OpenAI-compatible providers require a single assistant message holding
    // all parallel tool calls, followed immediately by one tool message per
    // call. OMA persists tool use/result as individual event rows, so rebuild
    // that provider-level transaction here instead of forwarding rows 1:1.
    const flushQueuedToolUses = () => {
      if (queuedToolUses.length === 0) return;
      appendToolUses(messages, queuedToolUses);
      awaitingResults = new Set(queuedToolUses.map((event) => event.id));
      queuedToolUses = [];
    };
    const resolveInterruptedToolUses = () => {
      flushQueuedToolUses();
      for (const toolCallId of awaitingResults) {
        appendInterruptedToolResult(messages, toolCallId);
      }
      awaitingResults.clear();
    };

    for (const event of contextEvents) {
      switch (event.type) {
        case "user.message":
          resolveInterruptedToolUses();
          if (!event.id || !excludedIds.has(event.id)) appendUserMessage(messages, event);
          break;
        case "agent.message":
          if (awaitingResults.size > 0) resolveInterruptedToolUses();
          appendAssistantMessage(messages, event);
          break;
        case "agent.tool_use":
        case "agent.custom_tool_use":
        case "agent.mcp_tool_use":
          // A new assistant tool-call frame cannot appear before all results
          // for the prior frame. Preserve a corrupt historical trajectory as
          // a recoverable error result rather than sending an invalid request
          // to the model provider.
          if (awaitingResults.size > 0) resolveInterruptedToolUses();
          queuedToolUses.push(event);
          break;
        case "agent.tool_result":
        case "agent.mcp_tool_result":
          flushQueuedToolUses();
          // Ignore result-only rows. A ToolMessage without its immediately
          // preceding AIMessage is also invalid for OpenAI-compatible APIs.
          if (!awaitingResults.has(toolResultId(event))) break;
          appendToolResult(messages, event, options?.previewResult?.(event));
          awaitingResults.delete(toolResultId(event));
          break;
        default:
          // Spans and lifecycle events are observability-only. They may be
          // interleaved with tool rows and must not split a provider tool
          // transaction.
          break;
      }
    }

    resolveInterruptedToolUses();

    return messages;
  }

  static toInvokeMessages(event: UserMessageEvent): BaseMessage[] {
    return [new HumanMessage(toText(event.content))];
  }
}

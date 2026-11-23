import { projectToolHistory } from "../../runtime/model-step-events";
import { omitHistoricalReadImages } from "../shared/read-images";
import {
  Message,
  TextBlock,
  ToolResultBlock,
  ToolUseBlock,
  type ContentBlock as StrandsContentBlock,
} from "@strands-agents/sdk";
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
import { selectCompactedHistory, serializeCompactionSummary } from "../../runtime/history";

function toTextOnlyBlocks(content: string | ContentBlock[]): StrandsContentBlock[] {
  if (typeof content === "string") return [new TextBlock(content)];
  return content
    .filter((block) => block.type === "text")
    .map((block) => new TextBlock(block.text));
}

function toUserBlocks(content: ContentBlock[]): StrandsContentBlock[] {
  return content.flatMap((block) => {
    if (block.type === "text") return [new TextBlock(block.text)];
    const source = block.source;
    const reference = source.type === "file" && source.file_id
      ? `file ${source.file_id}`
      : "inline attachment";
    const title = block.type === "document" && block.title ? ` (${block.title})` : "";
    return [new TextBlock(`[${block.type} attachment: ${reference}${title}]`)];
  });
}

function ensureAssistantMessage(messages: Message[]): Message {
  const last = messages[messages.length - 1];
  if (last && last.role === "assistant") return last;
  const created = new Message({ role: "assistant", content: [] });
  messages.push(created);
  return created;
}

function ensureToolResultUserMessage(messages: Message[]): Message {
  const last = messages[messages.length - 1];
  const lastBlock = last?.content[last.content.length - 1];
  if (last && last.role === "user" && lastBlock?.type === "toolResultBlock") return last;
  const created = new Message({ role: "user", content: [] });
  messages.push(created);
  return created;
}

function appendUserMessage(messages: Message[], event: UserMessageEvent, pinned: boolean): void {
  messages.push(
    new Message({
      role: "user",
      content: toUserBlocks(event.content),
      ...(pinned ? { metadata: { custom: { pinned: true } } } : {}),
    }),
  );
}

function appendAssistantMessage(messages: Message[], event: AgentMessageEvent): void {
  const last = messages.at(-1);
  if (last?.role === "assistant" && last.content.some((part) => part.type === "toolUseBlock")) {
    last.content.push(...toTextOnlyBlocks(event.content));
    return;
  }
  messages.push(new Message({ role: "assistant", content: toTextOnlyBlocks(event.content) }));
}

function appendToolUse(
  messages: Message[],
  event: AgentToolUseEvent | AgentCustomToolUseEvent | AgentMcpToolUseEvent,
): void {
  const msg = ensureAssistantMessage(messages);
  msg.content.push(
    new ToolUseBlock({
      name: event.name,
      toolUseId: event.id,
      input: event.input as never,
    }),
  );
}

function appendToolResult(
  messages: Message[],
  event: AgentToolResultEvent | AgentMcpToolResultEvent,
): void {
  const msg = ensureToolResultUserMessage(messages);
  msg.content.push(
    new ToolResultBlock({
      toolUseId: "mcp_tool_use_id" in event ? event.mcp_tool_use_id : event.tool_use_id,
      status: "is_error" in event && event.is_error === true ? "error" : "success",
      content: toTextOnlyBlocks(event.content) as never,
    }),
  );
}

export class StrandsHistoryAdapter {
  static toMessages(
    events: SessionEvent[],
    options?: { excludeUserMessageIds?: string[]; pinLatestUserMessage?: boolean },
  ): Message[] {
    const compacted = selectCompactedHistory(projectToolHistory(omitHistoricalReadImages(events)));
    const contextEvents = compacted.events;
    const messages: Message[] = compacted.summary
      ? [new Message({
          role: "user",
          content: [new TextBlock(serializeCompactionSummary(compacted.summary))],
        })]
      : [];
    const excludedIds = new Set(options?.excludeUserMessageIds ?? []);
    const activeUserMessage = options?.pinLatestUserMessage
      ? contextEvents.findLast((event) => event.type === "user.message" && event.content.length > 0
        && (!event.id || !excludedIds.has(event.id)))
      : undefined;
    for (const event of contextEvents) {
      switch (event.type) {
        case "user.message":
          if (!event.id || !excludedIds.has(event.id)) appendUserMessage(messages, event, event === activeUserMessage);
          break;
        case "agent.message":
          appendAssistantMessage(messages, event);
          break;
        case "agent.tool_use":
        case "agent.custom_tool_use":
        case "agent.mcp_tool_use":
          appendToolUse(messages, event);
          break;
        case "agent.tool_result":
        case "agent.mcp_tool_result":
          appendToolResult(messages, event);
          break;
        default:
          break;
      }
    }

    return messages;
  }

  static toInvokeArgs(event: UserMessageEvent): StrandsContentBlock[] {
    return toUserBlocks(event.content);
  }
}

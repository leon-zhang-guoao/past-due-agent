import type { ContentPart } from "ai";
import type { ContentBlock, AgentToolUseEvent, SessionEvent } from "@open-managed-agents/shared";
import type { HarnessRuntime } from "../interface";
import { ALL_TOOLS, decisionBinding, actionRendererForTool, isCustomToolBinding } from "../tools";

// Single source of truth lives in ../tools.ts (ALL_TOOLS). Keeping the
// classifier in a shared helper avoids drift between harness implementations.
const BUILTIN_TOOLS = new Set(ALL_TOOLS);
const isMcpTool = (name: string) => name.startsWith("mcp__") || name.startsWith("mcp_");
const SANDBOX_EXECUTED_TOOLS = new Set([
  "bash",
  "read",
  "write",
  "edit",
  "glob",
  "grep",
  "web_fetch",
]);

// Exported so tests and non-default harnesses can share the same classification
// logic when deciding between tool_use and custom_tool_use.
export const isBuiltinTool = (name: string): boolean =>
  BUILTIN_TOOLS.has(name) || isMcpTool(name) || name.startsWith("call_agent_");

/**
 * Extract the MCP server name from a tool name like "mcp_github_call" or
 * "mcp_github_list_tools".
 */
export function extractMcpServerName(toolName: string): string {
  if (toolName.startsWith("mcp__")) {
    const parts = toolName.split("__");
    return parts[1] || toolName;
  }
  const withoutPrefix = toolName.slice(4);
  const lastUnderscore = withoutPrefix.lastIndexOf("_");
  if (withoutPrefix.endsWith("_list_tools")) {
    return withoutPrefix.slice(0, withoutPrefix.length - "_list_tools".length);
  }
  if (lastUnderscore > 0) {
    return withoutPrefix.slice(0, lastUnderscore);
  }
  return withoutPrefix;
}

/**
 * Deterministic id for the `agent.thread_message_sent` event paired with a
 * given call_agent_* tool invocation.
 */
export function threadSentEventId(toolCallId: string): string {
  return `sevt-thread-sent-${toolCallId}`;
}

/**
 * Map a tool-call ContentPart to the right wire event family (mcp /
 * built-in / custom). Also emits agent.thread_message_sent for call_agent_*
 * sub-agent invocations.
 */
export function emitToolCallEvent(
  runtime: HarnessRuntime,
  tools: Record<string, any>,
  part: ContentPart<any> & { type: "tool-call" },
  options?: { evaluatedPermission?: "ask"; internalTool?: boolean },
): void {
  const callInput = (part.input ?? {}) as Record<string, unknown>;
  const toolName = part.toolName;
  const toolCallId = part.toolCallId;
  const executionContext = getSandboxExecutionContext(runtime, toolName);

  if (toolName.startsWith("call_agent_")) {
    runtime.broadcast({
      type: "agent.thread_message_sent",
      to_thread_id: toolCallId,
      content: [{ type: "text", text: String(callInput.message || "") }],
      id: threadSentEventId(toolCallId),
    } as SessionEvent);
  }

  if (isMcpTool(toolName)) {
    runtime.broadcast({
      type: "agent.mcp_tool_use",
      id: toolCallId,
      mcp_server_name: extractMcpServerName(toolName),
      name: toolName,
      input: callInput,
    } as SessionEvent);
  } else if ((options?.internalTool || isBuiltinTool(toolName)) && !((toolName === "declare_artifact" || toolName === "decide") && isCustomToolBinding(tools[toolName]))) {
    const binding = decisionBinding(tools[toolName]);
    const event: AgentToolUseEvent = {
      type: "agent.tool_use",
      id: toolCallId,
      name: toolName,
      input: callInput,
      ...(binding ? { metadata: { decisions_connection: binding } } : {}),
      ...(executionContext ? { execution_context: executionContext } : {}),
    };
    if (!tools[toolName]?.execute || options?.evaluatedPermission === "ask") {
      event.evaluated_permission = "ask";
    }
    runtime.broadcast(event);
  } else {
    const renderer = actionRendererForTool(tools[toolName]);
    runtime.broadcast({
      type: "agent.custom_tool_use",
      id: toolCallId,
      name: toolName,
      input: callInput,
      ...(renderer ? { renderer } : {}),
    } as SessionEvent);
  }
}

/**
 * AI SDK ToolResultOutput union -> wire `string | ContentBlock[]`.
 * Pure function; same input -> same output bytes.
 */
export function normalizeToolOutputForWire(raw: unknown): string | ContentBlock[] {
  if (typeof raw === "string") return raw;
  if (raw == null) return "";

  if (typeof raw === "object" && "type" in raw) {
    const r = raw as { type: string };
    if (r.type === "text" && "text" in raw) return [raw as ContentBlock];
    if (r.type === "image" && "source" in raw) return [raw as ContentBlock];
    if (r.type === "document" && "source" in raw) return [raw as ContentBlock];

    if (r.type === "text" && "value" in raw) return String((raw as unknown as { value: unknown }).value);
    if (r.type === "json") return JSON.stringify((raw as unknown as { value: unknown }).value);
    if (r.type === "error-text" || r.type === "error-json") {
      const v = (raw as unknown as { value: unknown }).value;
      return typeof v === "string" ? v : JSON.stringify(v);
    }
    if (r.type === "execution-denied") {
      return JSON.stringify({ denied: true, reason: (raw as { reason?: string }).reason });
    }
    if (r.type === "content" && Array.isArray((raw as unknown as { value: unknown[] }).value)) {
      const parts = (raw as unknown as {
        value: Array<{ type: string; text?: string; data?: string; mediaType?: string; url?: string }>;
      }).value;
      return parts.map((p): ContentBlock => {
        if (p.type === "text") return { type: "text", text: p.text ?? "" };
        if (p.type === "image-data" || p.type === "media") {
          return {
            type: "image",
            source: { type: "base64", media_type: p.mediaType, data: p.data },
          };
        }
        if (p.type === "image-url") {
          return { type: "image", source: { type: "url", url: p.url, media_type: p.mediaType } };
        }
        if (p.type === "file-data") {
          return {
            type: "document",
            source: { type: "base64", media_type: p.mediaType, data: p.data },
          };
        }
        if (p.type === "file-url") {
          return { type: "document", source: { type: "url", url: p.url, media_type: p.mediaType } };
        }
        return { type: "text", text: JSON.stringify(p) };
      });
    }
  }

  if (Array.isArray(raw) && raw.every((b) => b && typeof b === "object" && "type" in b)) {
    return raw as ContentBlock[];
  }

  return JSON.stringify(raw);
}

/**
 * Map a tool-result (or tool-error) ContentPart to a wire event, normalizing
 * the AI SDK's ToolResultOutput union into the wire representation. Also emits
 * agent.thread_message_received for call_agent_*.
 */
export function emitToolResultEvent(
  runtime: HarnessRuntime,
  part: ContentPart<any> & { type: "tool-result" | "tool-error" },
): void {
  const toolCallId = part.toolCallId;
  const toolName = part.toolName;
  const executionContext = getSandboxExecutionContext(runtime, toolName);
  const raw =
    part.type === "tool-error"
      ? { type: "error-text", value: String((part as any).error ?? "") }
      : ((part as any).output ?? (part as any).result);

  const content = normalizeToolOutputForWire(raw);

  if (isMcpTool(toolName)) {
    runtime.broadcast({
      type: "agent.mcp_tool_result",
      mcp_tool_use_id: toolCallId,
      content: typeof content === "string" ? content : JSON.stringify(content),
      parent_event_id: toolCallId,
    } as SessionEvent);
  } else {
    runtime.broadcast({
      type: "agent.tool_result",
      tool_use_id: toolCallId,
      content,
      parent_event_id: toolCallId,
      ...(executionContext ? { execution_context: executionContext } : {}),
    } as SessionEvent);
  }

  if (toolName.startsWith("call_agent_")) {
    const text = typeof content === "string"
      ? content
      : content.map((b) => (b.type === "text" ? b.text : "")).join("");
    runtime.broadcast({
      type: "agent.thread_message_received",
      from_thread_id: toolCallId,
      content: [{ type: "text", text }],
      parent_event_id: threadSentEventId(toolCallId),
    } as SessionEvent);
  }
}

function getSandboxExecutionContext(
  runtime: HarnessRuntime,
  toolName: string,
): ReturnType<NonNullable<HarnessRuntime["sandbox"]["getExecutionContext"]>> | undefined {
  if (!SANDBOX_EXECUTED_TOOLS.has(toolName)) return undefined;
  return runtime.sandbox.getExecutionContext?.();
}

import { AsyncLocalStorage } from "node:async_hooks";
import { AIMessage, createMiddleware, ToolMessage } from "langchain";
import { isCommand } from "@langchain/langgraph";
import { subagentThreadIdFromToolCall, type DeepAgentsEventBridge } from "./event-bridge";
import { isDeepAgentsContextPath, toOmaToolName } from "./tool-adapter";
import type { createToolResultProjection } from "../tool-result-projection";

export function durableDeepAgentsTools(
  rootBridge: DeepAgentsEventBridge,
  projection: ReturnType<typeof createToolResultProjection>,
  tools: Record<string, unknown>,
) {
  const delegateBridge = new AsyncLocalStorage<DeepAgentsEventBridge>();
  return createMiddleware({
    name: "OMADurableToolResults",
    async wrapModelCall(request, handler) {
      const result = await handler(request);
      // Stream v3 can report a bare LangGraph interrupt without message state.
      // Capture the last actual model frame before HITL consumes it.
      if (AIMessage.isInstance(result)) {
        const bridge = delegateBridge.getStore() ?? rootBridge;
        bridge.captureModelToolCalls(result.tool_calls ?? []);
      }
      return result;
    },
    async wrapToolCall(request, handler) {
      const bridge = delegateBridge.getStore() ?? rootBridge;
      const { toolCall } = request;
      const modelFrame = request.state.messages.findLast(AIMessage.isInstance);
      bridge.recordToolCalls(modelFrame?.tool_calls ?? [toolCall]);

      const project = async (message: ToolMessage) => {
        if (message.tool_call_id !== toolCall.id) return message;
        const event = await bridge.persistToolResult(message, toOmaToolName(toolCall.name));
        const preview = event && projection.previewEvent(event);
        return preview ? new ToolMessage({ ...message, content: preview }) : message;
      };
      // The public tool stream can see SDK callbacks before the wrapper has
      // returned. Reserve this result so only the durable path can publish it.
      return bridge.ownToolResult(toolCall.id, async () => {
        if (isDeepAgentsContextPath(toolCall.args.file_path)) {
          const writing = toolCall.name === "write_file" || toolCall.name === "edit_file";
          const readDisabled = toolCall.name === "read_file" && !Object.hasOwn(tools, "read");
          if (writing || readDisabled) {
            return project(new ToolMessage({
              content: writing ? "DeepAgents history is managed by the Session." : 'OMA tool "read" is not enabled for this agent.',
              name: toolCall.name,
              tool_call_id: toolCall.id ?? "",
              status: "error",
            }));
          }
        }

        const result = toolCall.name === "task" && toolCall.id
          ? await delegateBridge.run(rootBridge.forThread(subagentThreadIdFromToolCall(toolCall.id)), () => handler(request))
          : await handler(request);
        if (ToolMessage.isInstance(result)) return project(result);
        if (!isCommand(result) || !result.update || typeof result.update !== "object" || !("messages" in result.update)
          || !Array.isArray(result.update.messages)) return result;
        result.update.messages = await Promise.all(result.update.messages.map((message: unknown) =>
          ToolMessage.isInstance(message) ? project(message) : message));
        return result;
      });
    },
  });
}

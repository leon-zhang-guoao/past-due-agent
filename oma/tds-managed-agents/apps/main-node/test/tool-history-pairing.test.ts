import { SummarizeCompactionStrategy } from "../../agent/src/harness/compaction";
import { expect, it } from "vitest";
import { generateText, tool } from "ai";
import { z } from "zod";
import { MockLanguageModelV3 } from "ai/test";
import type { SessionEvent } from "@open-managed-agents/shared";
import { eventsToMessages, eventsToMessagesAsync } from "@open-managed-agents/agent/runtime/history";
import { DeepAgentsHistoryAdapter } from "../../agent/src/harness/deepagents/history-adapter";
import { StrandsHistoryAdapter } from "../../agent/src/harness/strands/history-adapter";
import { retainCompleteAiToolCallPairs } from "../../agent/src/harness/strands/model-adapter";

const user = (text: string): SessionEvent => ({ type: "user.message", content: [{ type: "text", text }] });
const call = (id: string): SessionEvent => ({ type: "agent.tool_use", id, name: "bash", input: {} });
const result = (id: string): SessionEvent => ({ type: "agent.tool_result", tool_use_id: id, content: `real-${id}` });

it("replays both results before a follow-up received while a parallel batch was running", async () => {
  const events = [user("start"), call("A"), call("B"), result("B"), user("follow up"), result("A")];
  const raw = JSON.stringify(events);
  const messages = eventsToMessages(events);
  expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "user"]);
  expect(await eventsToMessagesAsync(events, async () => null)).toEqual(messages);
  expect(JSON.stringify(messages)).toContain("real-A");
  const model = new MockLanguageModelV3({ doGenerate: async () => { throw new Error("provider reached"); } });
  await expect(generateText({ model, messages, maxRetries: 0 })).rejects.toThrow("provider reached");
  expect(StrandsHistoryAdapter.toMessages(events).map((m) => m.content.map((part) => part.type))).toEqual([
    ["textBlock"], ["toolUseBlock", "toolUseBlock"], ["toolResultBlock", "toolResultBlock"], ["textBlock"],
  ]);
  expect(DeepAgentsHistoryAdapter.toMessages(events).map((m) => m.content))
    .toEqual(["start", "", "real-B", "real-A", "follow up"]);
  expect(JSON.stringify(events)).toBe(raw);
});

it("does not send orphan results from Strands' live provider adapter", () => {
  expect(retainCompleteAiToolCallPairs([
    { role: "user", content: "hi" },
    { role: "tool", content: [{ type: "tool-result", toolName: "bash", toolCallId: "orphan", output: { type: "text", value: "orphan" } }] },
  ])).toEqual([{ role: "user", content: "hi" }]);
});

it("uses the same batch ordering for the compaction request", async () => {
  const events = [user("start"), call("A"), user("follow up"), result("A")];
  const model = new MockLanguageModelV3({ doGenerate: async ({ prompt, toolChoice }) => {
    expect(prompt.map((message) => message.role)).toEqual(["system", "user", "assistant", "tool", "user", "user"]);
    expect(JSON.stringify(prompt[3])).toContain("real-A");
    expect(toolChoice).toEqual({ type: "none" });
    throw new Error("valid compaction prompt");
  } });
  await expect(new SummarizeCompactionStrategy().compact(events, {
    model, contextWindowTokens: 100, systemPrompt: "Summarize.", tools: { lookup: tool({ description: "lookup", inputSchema: z.object({ query: z.string() }), execute: async () => "result" }) },
    applyCacheStrategy: (system, tools, messages) => ({ system, tools, messages }),
  })).rejects.toThrow("valid compaction prompt");
});

it("does not pair results across threads or past an interrupt", () => {
  const events: SessionEvent[] = [
    user("start"), call("A"),
    { ...result("A"), session_thread_id: "sthr_other" } as SessionEvent,
    { type: "user.interrupt" },
    user("follow up"), result("A"),
  ];
  const messages = eventsToMessages(events);
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user"]);
  expect(JSON.stringify(messages[2])).toContain("Execution outcome is unknown");
  expect(JSON.stringify(messages)).not.toContain("real-A");
});

it("keeps unapproved calls and result-only rows out of model history", () => {
  const events = [user("start"), call("pending"), result("orphan")];
  expect(eventsToMessages(events).map((message) => message.role)).toEqual(["user"]);
  expect(StrandsHistoryAdapter.toMessages(events)).toHaveLength(1);
  expect(DeepAgentsHistoryAdapter.toMessages(events)).toHaveLength(1);
});

it("replays a completed approval batch with its original results", () => {
  const events: SessionEvent[] = [
    user("start"), call("A"), call("B"),
    { type: "session.status_idle", stop_reason: { type: "requires_action", action_type: "tool_confirmation", event_ids: ["A", "B"] } },
    { type: "user.tool_confirmation", tool_use_id: "B", result: "allow" },
    result("B"),
    { type: "user.tool_confirmation", tool_use_id: "A", result: "allow" },
    result("A"), user("next"),
  ];
  const messages = eventsToMessages(events);
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user"]);
  expect(DeepAgentsHistoryAdapter.toMessages(events).map((message) => message.content))
    .toEqual(["start", "", "real-B", "real-A", "next"]);
});

it("preserves legacy Strands MCP output when a follow-up precedes a sibling call", () => {
  const events: SessionEvent[] = [
    user("start"), { type: "span.model_request_start", model: "mock" },
    { type: "agent.mcp_tool_use", id: "A", name: "mcp__test__lookup", mcp_server_name: "test", input: {} },
    user("follow up"),
    { type: "agent.thread_message_sent", to_thread_id: "child", content: [{ type: "text", text: "delegate" }] },
    call("B"), result("B"), result("A"),
  ];
  const messages = eventsToMessages(events);
  expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "tool", "user"]);
  expect(DeepAgentsHistoryAdapter.toMessages(events).map((message) => message.content))
    .toEqual(["start", "", "real-B", "real-A", "follow up"]);
});

import { describe, expect, it } from "vitest";
import { DeepAgentsHistoryAdapter } from "../../apps/agent/src/harness/deepagents/history-adapter";

describe("DeepAgentsHistoryAdapter", () => {
  it("maps canonical user and assistant messages", () => {
    const messages = DeepAgentsHistoryAdapter.toMessages([
      { type: "user.message", id: "u1", content: [{ type: "text", text: "hello" }] } as any,
      { type: "agent.message", content: [{ type: "text", text: "hi" }] } as any,
    ]);

    expect(messages.map((message) => message._getType())).toEqual(["human", "ai"]);
    expect(messages.map((message) => message.content)).toEqual(["hello", "hi"]);
  });

  it("maps OMA tool names into deepagents tool names", () => {
    const messages = DeepAgentsHistoryAdapter.toMessages([
      { type: "agent.tool_use", id: "tc1", name: "bash", input: { command: "pwd" } } as any,
      { type: "agent.tool_result", tool_use_id: "tc1", content: "ok" } as any,
    ]);

    expect(messages).toHaveLength(2);
    expect((messages[0] as any).tool_calls).toEqual([
      { id: "tc1", name: "execute", args: { command: "pwd" } },
    ]);
    expect((messages[1] as any).tool_call_id).toBe("tc1");
    expect(messages[1].content).toBe("ok");
  });

  it("groups parallel tool calls into one assistant message before their results", () => {
    const messages = DeepAgentsHistoryAdapter.toMessages([
      { type: "agent.tool_use", id: "tc1", name: "bash", input: { command: "pwd" } } as any,
      { type: "agent.tool_use", id: "tc2", name: "read", input: { file_path: "a.txt" } } as any,
      { type: "agent.tool_result", tool_use_id: "tc2", content: "file" } as any,
      { type: "agent.tool_result", tool_use_id: "tc1", content: "dir" } as any,
    ]);

    expect(messages.map((message) => message._getType())).toEqual(["ai", "tool", "tool"]);
    expect((messages[0] as any).tool_calls).toEqual([
      { id: "tc1", name: "execute", args: { command: "pwd" } },
      { id: "tc2", name: "read_file", args: { file_path: "a.txt" } },
    ]);
    expect((messages[1] as any).tool_call_id).toBe("tc2");
    expect((messages[2] as any).tool_call_id).toBe("tc1");
  });

  it("repairs an unpaired historical tool use for provider-safe replay", () => {
    const messages = DeepAgentsHistoryAdapter.toMessages([
      { type: "agent.tool_use", id: "orphan", name: "bash", input: { command: "pwd" } } as any,
      { type: "user.message", id: "next", content: [{ type: "text", text: "continue" }] } as any,
    ]);

    expect(messages.map((message) => message._getType())).toEqual(["ai", "tool", "human"]);
    expect((messages[1] as any).tool_call_id).toBe("orphan");
    expect(messages[1].content).toContain("previous execution was interrupted");
  });

  it("can exclude the current user message from seeded history", () => {
    const messages = DeepAgentsHistoryAdapter.toMessages([
      { type: "user.message", id: "old", content: [{ type: "text", text: "old" }] } as any,
      { type: "user.message", id: "current", content: [{ type: "text", text: "current" }] } as any,
    ], {
      excludeUserMessageIds: ["current"],
    });

    expect(messages.map((message) => message.content)).toEqual(["old"]);
  });

  it("uses a persisted compaction summary instead of replaying pre-boundary history", () => {
    const messages = DeepAgentsHistoryAdapter.toMessages([
      { type: "user.message", id: "old", content: [{ type: "text", text: "old context" }] } as any,
      {
        type: "agent.thread_context_compacted",
        summary: [{ type: "text", text: "important prior work" }],
      } as any,
      { type: "user.message", id: "new", content: [{ type: "text", text: "continue" }] } as any,
    ]);

    expect(messages.map((message) => message.content)).toEqual([
      "<conversation-summary>\nimportant prior work\n</conversation-summary>",
      "continue",
    ]);
  });
});

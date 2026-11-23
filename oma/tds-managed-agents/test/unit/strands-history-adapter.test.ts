// @ts-nocheck
import { describe, it, expect } from "vitest";
import { StrandsHistoryAdapter } from "../../apps/agent/src/harness/strands/history-adapter";

describe("StrandsHistoryAdapter", () => {
  it("maps canonical user and assistant messages", () => {
    const messages = StrandsHistoryAdapter.toMessages([
      { type: "user.message", id: "u1", content: [{ type: "text", text: "hello" }] } as any,
      { type: "agent.message", content: [{ type: "text", text: "hi" }] } as any,
    ]);

    expect(messages.map((m) => m.toJSON())).toEqual([
      { role: "user", content: [{ text: "hello" }] },
      { role: "assistant", content: [{ text: "hi" }] },
    ]);
  });

  it("attaches tool use blocks to the most recent assistant message", () => {
    const messages = StrandsHistoryAdapter.toMessages([
      { type: "agent.message", content: [{ type: "text", text: "Let me check" }] } as any,
      { type: "agent.tool_use", id: "tc1", name: "bash", input: { command: "pwd" } } as any,
      { type: "agent.tool_result", tool_use_id: "tc1", content: "done" } as any,
    ]);

    expect(messages).toHaveLength(2);
    expect(messages[0].toJSON()).toEqual({
      role: "assistant",
      content: [
        { text: "Let me check" },
        { toolUse: { toolUseId: "tc1", name: "bash", input: { command: "pwd" } } },
      ],
    });
    expect(messages[1].toJSON()).toEqual({
      role: "user",
      content: [{ toolResult: { toolUseId: "tc1", status: "success", content: [{ text: "done" }] } }],
    });
  });

  it("drops incomplete tool calls so strict OpenAI providers never receive them", () => {
    const messages = StrandsHistoryAdapter.toMessages([
      { type: "agent.tool_use", id: "tc1", name: "bash", input: { command: "pwd" } } as any,
    ]);

    expect(messages).toEqual([]);
  });

  it("drops orphaned tool results too", () => {
    const messages = StrandsHistoryAdapter.toMessages([
      { type: "agent.tool_result", tool_use_id: "tc1", content: "done" } as any,
    ]);

    expect(messages).toEqual([]);
  });

  it("can exclude the current user message from the seeded history", () => {
    const messages = StrandsHistoryAdapter.toMessages([
      { type: "user.message", id: "old", content: [{ type: "text", text: "old" }] } as any,
      { type: "user.message", id: "current", content: [{ type: "text", text: "current" }] } as any,
    ], {
      excludeUserMessageIds: ["current"],
    });

    expect(messages.map((m) => m.toJSON())).toEqual([
      { role: "user", content: [{ text: "old" }] },
    ]);
  });

  it("uses a persisted compaction summary instead of replaying pre-boundary history", () => {
    const messages = StrandsHistoryAdapter.toMessages([
      { type: "user.message", id: "old", content: [{ type: "text", text: "old context" }] } as any,
      {
        type: "agent.thread_context_compacted",
        summary: [{ type: "text", text: "important prior work" }],
      } as any,
      { type: "user.message", id: "new", content: [{ type: "text", text: "continue" }] } as any,
    ]);

    expect(messages.map((message) => message.toJSON())).toEqual([
      { role: "user", content: [{ text: "<conversation-summary>\nimportant prior work\n</conversation-summary>" }] },
      { role: "user", content: [{ text: "continue" }] },
    ]);
  });
});

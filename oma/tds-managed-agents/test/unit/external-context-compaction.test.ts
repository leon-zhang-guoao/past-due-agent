import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("ai", async (importOriginal) => {
  const original = await importOriginal<typeof import("ai")>();
  return { ...original, generateText: vi.fn() };
});

import { generateText } from "ai";
import { compactExternalHarnessHistory } from "../../apps/agent/src/harness/shared/external-context-compaction";

describe("compactExternalHarnessHistory", () => {
  beforeEach(() => vi.mocked(generateText).mockReset());

  it("writes one durable boundary for an eligible external-harness history", async () => {
    vi.mocked(generateText).mockResolvedValue({
      text: "summary of prior work",
      usage: { inputTokens: 12, outputTokens: 4 },
      finishReason: "stop",
    } as never);
    const emitted: unknown[] = [];
    const events = ["one", "two", "three", "four"].map((text, index) => ({
      type: index % 2 === 0 ? "user.message" : "agent.message",
      content: [{ type: "text", text }],
    })) as any;

    await compactExternalHarnessHistory({
      agent: { metadata: { compaction_trigger_fraction: 0.000001 } } as any,
      model: { modelId: "gpt-5.6-terra" } as any,
      systemPrompt: "system",
      tools: {},
      runtime: {
        history: { getEvents: () => events },
        broadcast: (event: unknown) => emitted.push(event),
      } as any,
    });

    expect(generateText).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: "agent.thread_context_compacted",
        summary: [{ type: "text", text: "summary of prior work" }],
        strategy: "summarize",
        source: "oma_external",
        duration_ms: expect.any(Number),
      }),
    ]));
  });

  it("does not write a boundary when summarization returns no content", async () => {
    vi.mocked(generateText).mockResolvedValue({ text: "", usage: {}, finishReason: "stop" } as never);
    const emitted: unknown[] = [];
    const events = ["one", "two", "three", "four"].map((text, index) => ({
      type: index % 2 === 0 ? "user.message" : "agent.message",
      content: [{ type: "text", text }],
    })) as any;

    await compactExternalHarnessHistory({
      agent: { metadata: { compaction_trigger_fraction: 0.000001 } } as any,
      model: { modelId: "gpt-5.6-terra" } as any,
      systemPrompt: "system",
      tools: {},
      runtime: { history: { getEvents: () => events }, broadcast: (event: unknown) => emitted.push(event) } as any,
    });

    expect(emitted.some((event: any) => event.type === "agent.thread_context_compacted")).toBe(false);
  });
});

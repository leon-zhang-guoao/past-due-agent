import { describe, expect, it, vi, beforeEach } from "vitest";
import { Message, TextBlock, ToolResultBlock, ToolUseBlock } from "@strands-agents/sdk";
import { retainCompleteAiToolCallPairs } from "../../apps/agent/src/harness/strands/model-adapter";

const { streamTextMock, stepCountIsMock, jsonSchemaMock } = vi.hoisted(() => ({
  streamTextMock: vi.fn(),
  stepCountIsMock: vi.fn(() => "stop-when"),
  jsonSchemaMock: vi.fn((schema: unknown) => ({
    _type: undefined,
    jsonSchema: schema,
    validate: undefined,
  })),
}));

vi.mock("ai", () => ({
  streamText: streamTextMock,
  stepCountIs: stepCountIsMock,
  jsonSchema: jsonSchemaMock,
}));

function makeFullStream(chunks: any[]) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

describe("StrandsModelAdapter", () => {
  beforeEach(() => {
    streamTextMock.mockReset();
    stepCountIsMock.mockClear();
    jsonSchemaMock.mockClear();
  });

  it("maps AI SDK chunks into a real Strands model stream", async () => {
    const reportUsage = vi.fn().mockResolvedValue(undefined);
    streamTextMock.mockImplementation(() => ({
      fullStream: makeFullStream([{ type: "text-delta", text: "hello" }]),
      steps: Promise.resolve([{ finishReason: "stop", usage: { inputTokens: 11, outputTokens: 7 } }]),
    }));
    const { StrandsModelAdapter } = await import("../../apps/agent/src/harness/strands/model-adapter");
    const { model } = StrandsModelAdapter.create({ omaModel: { modelId: "mock-model" } as any, systemPrompt: "system", reportUsage });
    const stream = model.streamAggregated([new Message({ role: "user", content: [new TextBlock("hello")] })], { systemPrompt: "system" });
    const seen: string[] = [];
    let final = await stream.next();
    while (!final.done) { seen.push(final.value.type); final = await stream.next(); }
    expect(seen).toEqual(["modelMessageStartEvent", "modelContentBlockStartEvent", "modelContentBlockDeltaEvent", "modelContentBlockStopEvent", "textBlock", "modelMetadataEvent", "modelMessageStopEvent"]);
    expect(final.value.stopReason).toBe("endTurn");
    expect(final.value.message.toJSON()).toEqual({ role: "assistant", content: [{ text: "hello" }], metadata: { usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 } } });
    expect(reportUsage).toHaveBeenCalledWith(11, 7);
  });

  it("reports model request spans for successful and failed provider streams", async () => {
    const observer = {
      start: vi.fn(),
      firstToken: vi.fn(),
      end: vi.fn(),
      error: vi.fn(),
      abort: vi.fn(),
    };
    streamTextMock.mockImplementation(() => ({
      fullStream: makeFullStream([{ type: "text-delta", text: "hello" }]),
      steps: Promise.resolve([{ finishReason: "stop", usage: { inputTokens: 2, outputTokens: 1 } }]),
    }));
    const { StrandsModelAdapter } = await import("../../apps/agent/src/harness/strands/model-adapter");
    const { model } = StrandsModelAdapter.create({ omaModel: {} as any, observer });
    const stream = model.stream([new Message({ role: "user", content: [new TextBlock("hello")] })]);
    for await (const _event of stream) { /* consume */ }

    expect(observer.start).toHaveBeenCalledTimes(1);
    expect(observer.firstToken).toHaveBeenCalledTimes(1);
    expect(observer.end).toHaveBeenCalledWith({ finishReason: "endTurn", inputTokens: 2, outputTokens: 1 });
    expect(observer.error).not.toHaveBeenCalled();
  });

  it("projects seeded tool use/result history back into AI SDK model messages", async () => {
    streamTextMock.mockImplementation(() => ({ fullStream: makeFullStream([]), steps: Promise.resolve([{ finishReason: "stop" }]) }));
    const { StrandsModelAdapter } = await import("../../apps/agent/src/harness/strands/model-adapter");
    const { model } = StrandsModelAdapter.create({ omaModel: {} as any });
    const stream = model.stream([
      new Message({ role: "assistant", content: [new ToolUseBlock({ toolUseId: "tc2", name: "read", input: { file_path: "/tmp/x" } })] }),
      new Message({ role: "user", content: [new ToolResultBlock({ toolUseId: "tc2", status: "success", content: [new TextBlock("content")] })] }),
    ]);
    const iter = stream[Symbol.asyncIterator]();
    await iter.next(); await iter.next();
    expect(streamTextMock.mock.calls[0][0].messages).toEqual([
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "tc2", toolName: "read", input: { file_path: "/tmp/x" } }] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "tc2", toolName: "read", output: { type: "text", value: "content" } }] },
    ]);
  });

  it("wraps Strands JSON tool schemas for the AI SDK", async () => {
    streamTextMock.mockImplementation(() => ({ fullStream: makeFullStream([]), steps: Promise.resolve([{ finishReason: "stop" }]) }));
    const { StrandsModelAdapter } = await import("../../apps/agent/src/harness/strands/model-adapter");
    const { model } = StrandsModelAdapter.create({ omaModel: {} as any });
    const inputSchema = { type: "object", properties: { path: { type: "string" } }, required: ["path"] };
    const stream = model.stream([new Message({ role: "user", content: [new TextBlock("read it")] })], { toolSpecs: [{ name: "read", description: "Read a file", inputSchema }] });
    const iter = stream[Symbol.asyncIterator](); await iter.next(); await iter.next();
    expect(jsonSchemaMock).toHaveBeenCalledWith(inputSchema);
    expect(streamTextMock.mock.calls[0][0].tools.read.inputSchema).toEqual({ _type: undefined, jsonSchema: inputSchema, validate: undefined });
  });

  it("defensively unwraps AI SDK schemas that reach the final Strands model boundary", async () => {
    streamTextMock.mockImplementation(() => ({ fullStream: makeFullStream([]), steps: Promise.resolve([{ finishReason: "stop" }]) }));
    const { StrandsModelAdapter } = await import("../../apps/agent/src/harness/strands/model-adapter");
    const { model } = StrandsModelAdapter.create({ omaModel: {} as any });
    const inputSchema = { type: "object", properties: { entity_type: { type: "string" } } };
    const stream = model.stream([new Message({ role: "user", content: [new TextBlock("list entities")] })], { toolSpecs: [{ name: "mcp__open-atlas__list_entities", description: "List entities", inputSchema: { _type: undefined, jsonSchema: inputSchema, validate: undefined } }] });
    const iter = stream[Symbol.asyncIterator](); await iter.next(); await iter.next();
    expect(jsonSchemaMock).toHaveBeenLastCalledWith(inputSchema);
    expect(streamTextMock.mock.calls[0][0].tools["mcp__open-atlas__list_entities"].inputSchema).toEqual({ _type: undefined, jsonSchema: inputSchema, validate: undefined });
  });

  it("normalizes repeated complete tool input snapshots before Strands parses them", async () => {
    streamTextMock.mockImplementation(() => ({
      fullStream: makeFullStream([
        { type: "tool-input-start", id: "tc1", toolName: "mcp__open-atlas__list_entities" },
        { type: "tool-input-delta", id: "tc1", delta: "{}" },
        { type: "tool-input-delta", id: "tc1", delta: "{\"entity_type\":\"table\"}" },
        { type: "tool-input-end", id: "tc1" },
      ]), steps: Promise.resolve([{ finishReason: "tool-calls" }]),
    }));
    const { StrandsModelAdapter } = await import("../../apps/agent/src/harness/strands/model-adapter");
    const { model } = StrandsModelAdapter.create({ omaModel: {} as any });
    const stream = model.streamAggregated([new Message({ role: "user", content: [new TextBlock("list tables")] })], { toolSpecs: [{ name: "mcp__open-atlas__list_entities", description: "List entities", inputSchema: { type: "object", properties: { entity_type: { type: "string" } } } }] });
    let final = await stream.next(); while (!final.done) final = await stream.next();
    expect(final.value.stopReason).toBe("toolUse");
    expect(final.value.message.toJSON()).toEqual({ role: "assistant", content: [{ toolUse: { toolUseId: "tc1", name: "mcp__open-atlas__list_entities", input: { entity_type: "table" } } }] });
  });

  it("preserves append-only fragmented tool input deltas", async () => {
    streamTextMock.mockImplementation(() => ({
      fullStream: makeFullStream([
        { type: "tool-input-start", id: "tc2", toolName: "bash" },
        { type: "tool-input-delta", id: "tc2", delta: "{\"command\":" },
        { type: "tool-input-delta", id: "tc2", delta: "\"pwd\"}" },
        { type: "tool-input-end", id: "tc2" },
      ]), steps: Promise.resolve([{ finishReason: "tool-calls" }]),
    }));
    const { StrandsModelAdapter } = await import("../../apps/agent/src/harness/strands/model-adapter");
    const { model } = StrandsModelAdapter.create({ omaModel: {} as any });
    const stream = model.streamAggregated([new Message({ role: "user", content: [new TextBlock("where am I?")] })], { toolSpecs: [{ name: "bash", description: "Run shell commands", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }] });
    let final = await stream.next(); while (!final.done) final = await stream.next();
    expect(final.value.message.toJSON()).toEqual({ role: "assistant", content: [{ toolUse: { toolUseId: "tc2", name: "bash", input: { command: "pwd" } } }] });
  });
});

describe("retainCompleteAiToolCallPairs", () => {
  it("removes incomplete calls before they reach an OpenAI-compatible provider", () => {
    const messages = retainCompleteAiToolCallPairs([
      { role: "assistant", content: [
        { type: "text", text: "I will inspect this." },
        { type: "tool-call", toolCallId: "complete", toolName: "bash", input: { command: "pwd" } },
        { type: "tool-call", toolCallId: "missing", toolName: "glob", input: { pattern: "**/*" } },
      ] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "complete", toolName: "bash", output: { type: "text", value: "ok" } }] },
    ] as never);
    expect(messages).toEqual([
      { role: "assistant", content: [
        { type: "text", text: "I will inspect this." },
        { type: "tool-call", toolCallId: "complete", toolName: "bash", input: { command: "pwd" } },
      ] },
      { role: "tool", content: [{ type: "tool-result", toolCallId: "complete", toolName: "bash", output: { type: "text", value: "ok" } }] },
    ]);
  });
});

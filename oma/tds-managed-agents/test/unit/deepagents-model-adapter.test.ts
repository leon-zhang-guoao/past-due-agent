import { beforeEach, describe, expect, it, vi } from "vitest";

const generateTextMock = vi.fn();
const jsonSchemaMock = vi.fn((schema: unknown) => ({
  _type: undefined,
  jsonSchema: schema,
  validate: undefined,
}));

vi.mock("ai", () => ({
  generateText: generateTextMock,
  jsonSchema: jsonSchemaMock,
}));

describe("DeepAgentsModelAdapter", () => {
  beforeEach(() => {
    generateTextMock.mockReset();
    jsonSchemaMock.mockClear();
  });

  it("passes native DeepAgents tools and tool choice to the OMA-resolved model", async () => {
    generateTextMock.mockResolvedValue({
      text: "",
      toolCalls: [{
        toolCallId: "call-1",
        toolName: "write_todos",
        input: { todos: [{ content: "Verify planning", status: "pending" }] },
      }],
      usage: { inputTokens: 12, outputTokens: 8 },
      finishReason: "tool-calls",
    });
    const reportUsage = vi.fn().mockResolvedValue(undefined);
    const { DeepAgentsModelAdapter } = await import(
      "../../apps/agent/src/harness/deepagents/model-adapter"
    );
    const omaModel = { modelId: "provider-neutral-test-model" } as any;
    const model = DeepAgentsModelAdapter.create({ omaModel, reportUsage });
    const bound = model.bindTools!([{
      name: "write_todos",
      description: "Update the task plan",
      schema: {
        type: "object",
        properties: { todos: { type: "array" } },
        required: ["todos"],
      },
    } as any], { tool_choice: "write_todos" });

    const response = await bound.invoke("Create exactly one todo");

    expect(generateTextMock).toHaveBeenCalledWith(expect.objectContaining({
      model: omaModel,
      messages: [{ role: "user", content: "Create exactly one todo" }],
      tools: {
        write_todos: expect.objectContaining({
          description: "Update the task plan",
        }),
      },
      toolChoice: { type: "tool", toolName: "write_todos" },
    }));
    expect(response.tool_calls).toEqual([expect.objectContaining({
      id: "call-1",
      name: "write_todos",
    })]);
    expect(reportUsage).toHaveBeenCalledWith(12, 8);
  });

  it("wraps raw JSON tool schemas before calling the AI SDK", async () => {
    generateTextMock.mockResolvedValue({
      text: "done",
      toolCalls: [],
      usage: { inputTokens: 1, outputTokens: 1 },
      finishReason: "stop",
    });
    const { DeepAgentsModelAdapter } = await import(
      "../../apps/agent/src/harness/deepagents/model-adapter"
    );
    const inputSchema = {
      type: "object",
      properties: { entity_type: { type: "string" } },
    };
    const model = DeepAgentsModelAdapter.create({ omaModel: {} as any });
    const bound = model.bindTools!([{
      name: "mcp__open-atlas__list_entities",
      description: "List entities",
      schema: inputSchema,
    } as any]);

    await bound.invoke("list vendors");

    expect(jsonSchemaMock).toHaveBeenCalledWith(inputSchema);
    expect(generateTextMock.mock.calls[0][0].tools["mcp__open-atlas__list_entities"].inputSchema)
      .toEqual({
        _type: undefined,
        jsonSchema: inputSchema,
        validate: undefined,
      });
  });

  it("reports completed provider requests through the observer", async () => {
    const observer = {
      start: vi.fn(),
      firstToken: vi.fn(),
      end: vi.fn(),
      error: vi.fn(),
      abort: vi.fn(),
    };
    generateTextMock.mockResolvedValue({
      text: "done",
      toolCalls: [],
      usage: { inputTokens: 5, outputTokens: 3 },
      finishReason: "stop",
      response: { id: "provider-response-1" },
    });
    const { DeepAgentsModelAdapter } = await import(
      "../../apps/agent/src/harness/deepagents/model-adapter"
    );
    const model = DeepAgentsModelAdapter.create({ omaModel: {} as any, observer });

    await model.invoke("analyze this");
    expect(observer.start).toHaveBeenCalledTimes(1);
    expect(observer.end).toHaveBeenCalledWith({
      finishReason: "stop",
      inputTokens: 5,
      outputTokens: 3,
      finalTextLength: 4,
      providerResponseId: "provider-response-1",
    });
    expect(observer.error).not.toHaveBeenCalled();
  });
});

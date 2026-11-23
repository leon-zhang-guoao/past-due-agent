import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessContext, HarnessRuntime } from "../../apps/agent/src/harness/interface";
import type { SessionEvent, UserMessageEvent } from "@open-managed-agents/shared";

const streamTextMock = vi.fn();

vi.mock("ai", () => ({
  Output: { object: vi.fn((value) => value) },
  jsonSchema: vi.fn((value) => value),
  streamText: streamTextMock,
  stepCountIs: vi.fn(() => "stop-when"),
  hasToolCall: vi.fn(() => "presentation-tool-called"),
  wrapLanguageModel: vi.fn(({ model }) => model),
}));

function streamResult(step: Record<string, unknown>, summary: {
  finishReason: string;
  text: string;
  toolCalls?: Array<Record<string, unknown>>;
  toolResults?: Array<Record<string, unknown>>;
}) {
  return {
    consumeStream: async () => {
      await streamTextMock.mock.calls.at(-1)?.[0].onStepFinish(step);
    },
    finishReason: Promise.resolve(summary.finishReason),
    text: Promise.resolve(summary.text),
    toolCalls: Promise.resolve(summary.toolCalls ?? []),
    toolResults: Promise.resolve(summary.toolResults ?? []),
    usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }),
  };
}

function makeContext(): { ctx: HarnessContext; emitted: SessionEvent[] } {
  const emitted: SessionEvent[] = [];
  const userMessage: UserMessageEvent = {
    type: "user.message",
    id: "user-1",
    content: [{ type: "text", text: "show api details" }],
  };
  const runtime: HarnessRuntime = {
    history: { getEvents: () => [userMessage], getMessages: () => [] } as any,
    sandbox: {} as any,
    broadcast: (event) => emitted.push(event),
    broadcastStreamStart: vi.fn(async () => {}),
    broadcastChunk: vi.fn(async () => {}),
    broadcastStreamEnd: vi.fn(async () => {}),
    broadcastThinkingStart: vi.fn(),
    broadcastThinkingChunk: vi.fn(),
    broadcastThinkingEnd: vi.fn(),
    broadcastToolInputStart: vi.fn(),
    broadcastToolInputChunk: vi.fn(),
    broadcastToolInputEnd: vi.fn(),
    reportUsage: vi.fn(async () => {}),
  };
  return {
    emitted,
    ctx: {
      agent: {
        id: "agent-open-atlas",
        name: "Open Atlas data analyst",
        model: "mock",
        system: "Use the Open Atlas MCP tools.",
        version: 1,
        created_at: new Date().toISOString(),
      } as any,
      userMessage,
      tools: {
        "mcp__open_atlas__list_entities": {
          description: "List Atlas entities",
          inputSchema: {},
          execute: vi.fn(async () => "vendors, products"),
        },
      },
      model: { modelId: "mock" } as any,
      systemPrompt: "Use the Open Atlas MCP tools.",
      env: {},
      runtime,
    },
  };
}

describe("DefaultHarness executable tool fallback", () => {
  beforeEach(() => streamTextMock.mockReset());

  it("returns promptly when a provider ignores the abort signal while consumeStream is pending", async () => {
    streamTextMock.mockImplementationOnce((options) => {
      options.experimental_onStepStart();
      return {
        consumeStream: () => new Promise<void>(() => {}),
        finishReason: new Promise<string>(() => {}),
        text: new Promise<string>(() => {}),
        toolCalls: new Promise<Array<Record<string, unknown>>>(() => {}),
        toolResults: new Promise<Array<Record<string, unknown>>>(() => {}),
        usage: new Promise(() => {}),
      };
    });

    const { DefaultHarness } = await import("../../apps/agent/src/harness/default-loop");
    const { ctx, emitted } = makeContext();
    const controller = new AbortController();
    ctx.runtime.abortSignal = controller.signal;

    const run = new DefaultHarness().run(ctx);
    await vi.waitFor(() => expect(streamTextMock).toHaveBeenCalledOnce());
    controller.abort("user.interrupt");

    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(emitted).toContainEqual(expect.objectContaining({
      type: "span.model_request_end",
      finish_reason: "aborted",
      is_error: false,
    }));
  });

  it("executes an MCP tool and continues when the SDK ends a tool-call step without a result", async () => {
    streamTextMock
      .mockImplementationOnce(() => streamResult(
        {
          content: [{
            type: "tool-call",
            toolCallId: "mcp-call-1",
            toolName: "mcp__open_atlas__list_entities",
            input: {},
          }],
          usage: { inputTokens: 1, outputTokens: 1 },
          finishReason: "tool-calls",
        },
        {
          finishReason: "tool-calls",
          text: "",
          toolCalls: [{
            toolCallId: "mcp-call-1",
            toolName: "mcp__open_atlas__list_entities",
            input: {},
          }],
        },
      ))
      .mockImplementationOnce(() => streamResult(
        {
          content: [{ type: "text", text: "The API exposes vendors and products." }],
          usage: { inputTokens: 1, outputTokens: 1 },
          finishReason: "stop",
        },
        { finishReason: "stop", text: "The API exposes vendors and products." },
      ));

    const { DefaultHarness } = await import("../../apps/agent/src/harness/default-loop");
    const { ctx, emitted } = makeContext();
    await new DefaultHarness().run(ctx);

    expect(ctx.tools["mcp__open_atlas__list_entities"].execute).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ toolCallId: "mcp-call-1" }),
    );
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(emitted).toContainEqual(expect.objectContaining({
      type: "agent.mcp_tool_result",
      mcp_tool_use_id: "mcp-call-1",
      content: "vendors, products",
    }));
    expect(emitted).toContainEqual(expect.objectContaining({
      type: "agent.message",
      content: [{ type: "text", text: "The API exposes vendors and products." }],
    }));
  });

  it("initializes the confirmation queue for a non-executable tool call", async () => {
    streamTextMock.mockImplementationOnce(() => streamResult(
      {
        content: [{
          type: "tool-call",
          toolCallId: "custom-call-1",
          toolName: "approval_required",
          input: { target: "production" },
        }],
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: "tool-calls",
      },
      {
        finishReason: "tool-calls",
        text: "",
        toolCalls: [{
          toolCallId: "custom-call-1",
          toolName: "approval_required",
          input: { target: "production" },
        }],
      },
    ));

    const { DefaultHarness } = await import("../../apps/agent/src/harness/default-loop");
    const { ctx } = makeContext();
    ctx.tools = { approval_required: { description: "needs approval", inputSchema: {} } } as any;
    await new DefaultHarness().run(ctx);

    expect(streamTextMock).toHaveBeenCalledTimes(1);
    expect(ctx.runtime.pendingConfirmations).toEqual(["custom-call-1"]);
  });

  it("keeps a visualization command recoverable when a provider returns two empty stops", async () => {
    streamTextMock
      .mockImplementationOnce(() => streamResult(
        { content: [], usage: { inputTokens: 1, outputTokens: 0 }, finishReason: "stop" },
        { finishReason: "stop", text: "" },
      ))
      .mockImplementationOnce(() => streamResult(
        { content: [], usage: { inputTokens: 1, outputTokens: 0 }, finishReason: "stop" },
        { finishReason: "stop", text: "" },
      ));

    const { DefaultHarness } = await import("../../apps/agent/src/harness/default-loop");
    const { ctx, emitted } = makeContext();
    ctx.userMessage = {
      ...ctx.userMessage,
      metadata: { presentation: { action: "render_latest_response" } },
    } as any;
    ctx.runtime.history = {
      getEvents: () => [
        { type: "agent.message", content: [{ type: "text", text: "| Country | Ratio |\n|---|---:|\n| US | 13.8% |" }] },
        ctx.userMessage,
      ],
      getMessages: () => [],
    } as any;
    ctx.tools = { present_response_blocks: { description: "Present response", inputSchema: {} } } as any;

    await expect(new DefaultHarness().run(ctx)).resolves.toBeUndefined();
    expect(streamTextMock).toHaveBeenCalledTimes(2);
    expect(emitted).toContainEqual(expect.objectContaining({
      type: "session.warning",
      source: "presentation_command",
    }));
  });
});

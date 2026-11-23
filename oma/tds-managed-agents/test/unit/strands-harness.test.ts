import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessContext, HarnessRuntime } from "../../apps/agent/src/harness/interface";
import type { SessionEvent, UserMessageEvent } from "@open-managed-agents/shared";

const streamTextMock = vi.fn();
const stepCountIsMock = vi.fn(() => "stop-when");
const jsonSchemaMock = vi.fn((schema: unknown) => ({
  _type: undefined,
  jsonSchema: schema,
  validate: undefined,
}));
const asSchemaMock = vi.fn((schema: unknown) => ({
  jsonSchema: schema,
}));

vi.mock("ai", () => ({
  streamText: streamTextMock,
  stepCountIs: stepCountIsMock,
  tool: vi.fn(),
  generateText: vi.fn(),
  jsonSchema: jsonSchemaMock,
  asSchema: asSchemaMock,
}));

function makeFullStream(chunks: any[]) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

function createRuntime(events: SessionEvent[]): { runtime: HarnessRuntime; emitted: SessionEvent[]; chunks: string[]; statuses: string[] } {
  const emitted: SessionEvent[] = [];
  const chunks: string[] = [];
  const statuses: string[] = [];

  const runtime: HarnessRuntime = {
    history: {
      getEvents: () => events,
      getMessages: () => [],
    } as any,
    sandbox: {} as any,
    broadcast: (event) => emitted.push(event),
    broadcastStreamStart: vi.fn(async () => {}),
    broadcastChunk: vi.fn(async (_id: string, delta: string) => {
      chunks.push(delta);
    }),
    broadcastStreamEnd: vi.fn(async (_id: string, status: "completed" | "aborted") => {
      statuses.push(status);
    }),
    broadcastThinkingStart: vi.fn(),
    broadcastThinkingChunk: vi.fn(),
    broadcastThinkingEnd: vi.fn(),
    broadcastToolInputStart: vi.fn(),
    broadcastToolInputChunk: vi.fn(),
    broadcastToolInputEnd: vi.fn(),
    reportUsage: vi.fn(async () => {}),
  };

  return { runtime, emitted, chunks, statuses };
}

describe("StrandsHarness", () => {
  beforeEach(() => {
    streamTextMock.mockReset();
    stepCountIsMock.mockClear();
  });

  it("runs the phase 2 loop through the real Strands Agent surface and emits canonical message events", async () => {
    streamTextMock.mockImplementation(() => ({
      fullStream: makeFullStream([
        { type: "text-delta", text: "hel" },
        { type: "text-delta", text: "lo" },
      ]),
      steps: Promise.resolve([
        {
          finishReason: "stop",
          usage: { inputTokens: 3, outputTokens: 2 },
        },
      ]),
    }));

    const { StrandsHarness } = await import("../../apps/agent/src/harness/strands-loop");

    const userMessage: UserMessageEvent = {
      type: "user.message",
      id: "u1",
      content: [{ type: "text", text: "hello" }],
    };
    const { runtime, emitted, chunks, statuses } = createRuntime([userMessage]);

    const ctx: HarnessContext = {
      agent: {
        id: "agent1",
        name: "Agent",
        model: "mock",
        system: "You are helpful",
        version: 1,
        created_at: new Date().toISOString(),
      } as any,
      userMessage,
      tools: {
        bash: { description: "bash", inputSchema: {}, execute: async () => "ok" },
      },
      model: { modelId: "mock-model" } as any,
      systemPrompt: "system",
      env: { ANTHROPIC_API_KEY: "test" },
      runtime,
    };

    await new StrandsHarness().run(ctx);

    expect(chunks).toEqual(["hel", "lo"]);
    expect(statuses).toEqual(["completed"]);
    expect(emitted).toEqual(expect.arrayContaining([
      {
        type: "span.model_request_start",
        id: expect.any(String),
        model: "mock",
      },
      {
        type: "span.model_first_token",
        model: "mock",
        model_request_start_id: expect.any(String),
      },
      {
        type: "span.model_request_end",
        model: "mock",
        model_request_start_id: expect.any(String),
        model_usage: { input_tokens: 3, output_tokens: 2 },
        finish_reason: "endTurn",
        final_text_length: 0,
        is_error: false,
      },
      {
        type: "agent.message",
        message_id: expect.any(String),
        content: [{ type: "text", text: "hello" }],
      },
    ]));
  });

  it("keeps the platform lease alive while consuming a Strands run", async () => {
    streamTextMock.mockImplementation(() => ({
      fullStream: makeFullStream([{ type: "text-delta", text: "ok" }]),
      steps: Promise.resolve([{ finishReason: "stop", usage: {} }]),
    }));
    const { StrandsHarness } = await import("../../apps/agent/src/harness/strands-loop");
    const userMessage: UserMessageEvent = {
      type: "user.message",
      id: "u-keepalive",
      content: [{ type: "text", text: "hello" }],
    };
    const { runtime } = createRuntime([userMessage]);
    const keepAliveWhile = vi.fn(async (run: () => Promise<void>) => run());
    runtime.keepAliveWhile = keepAliveWhile;

    await new StrandsHarness().run({
      agent: { id: "agent-keepalive", name: "Agent", model: "mock", system: "You are helpful" } as any,
      userMessage,
      tools: { bash: { description: "bash", inputSchema: {}, execute: async () => "ok" } },
      model: { modelId: "mock-model" } as any,
      systemPrompt: "system",
      env: { ANTHROPIC_API_KEY: "test" },
      runtime,
    });

    expect(keepAliveWhile).toHaveBeenCalledTimes(1);
  });

  it("fails fast when an enabled tool has no executable implementation", async () => {
    const { StrandsHarness } = await import("../../apps/agent/src/harness/strands-loop");

    const userMessage: UserMessageEvent = {
      type: "user.message",
      id: "u2",
      content: [{ type: "text", text: "search" }],
    };
    const { runtime } = createRuntime([userMessage]);

    const ctx: HarnessContext = {
      agent: {
        id: "agent2",
        name: "Agent",
        model: "mock",
        system: "You are helpful",
        version: 1,
        created_at: new Date().toISOString(),
      } as any,
      userMessage,
      tools: {
        manual_action: { description: "requires an external result", inputSchema: {} },
      },
      model: {} as any,
      systemPrompt: "system",
      env: { ANTHROPIC_API_KEY: "test" },
      runtime,
    };

    await expect(new StrandsHarness().run(ctx)).rejects.toThrow(
      /cannot adapt enabled tool "manual_action".*permission_policy as "always_allow"/,
    );
  });

  it("requires an executable tool implementation even when its policy is always_ask", async () => {
    const { StrandsHarness } = await import("../../apps/agent/src/harness/strands-loop");
    const userMessage: UserMessageEvent = {
      type: "user.message",
      id: "u3",
      content: [{ type: "text", text: "search" }],
    };
    const { runtime } = createRuntime([userMessage]);

    const ctx: HarnessContext = {
      agent: {
        id: "agent3",
        name: "Confirmation Agent",
        model: "mock",
        system: "You are helpful",
        version: 6,
        created_at: new Date().toISOString(),
        tools: [{
          type: "agent_toolset_20260401",
          default_config: { permission_policy: { type: "always_ask" } },
        }],
      } as any,
      userMessage,
      tools: { bash: { description: "bash", inputSchema: {} } },
      model: {} as any,
      systemPrompt: "system",
      env: { ANTHROPIC_API_KEY: "test" },
      runtime,
    };

    await expect(new StrandsHarness().run(ctx)).rejects.toThrow(
      /permission_policy as "always_ask"/i,
    );
  });
});

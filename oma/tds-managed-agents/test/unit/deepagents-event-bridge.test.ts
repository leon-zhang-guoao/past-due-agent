import { describe, expect, it, vi } from "vitest";
import { DeepAgentsEventBridge } from "../../apps/agent/src/harness/deepagents/event-bridge";
import type { HarnessRuntime } from "../../apps/agent/src/harness/interface";

const fakeLangChain = vi.hoisted(() => {
  class FakeAIMessage {
    constructor(readonly content: string) {}
    getType() {
      return "ai";
    }
    static isInstance(value: unknown) {
      return value instanceof FakeAIMessage;
    }
  }

  class FakeAIMessageChunk {
    static isInstance() {
      return false;
    }
  }

  class FakeToolMessage {
    constructor(readonly options: { content: string; tool_call_id: string; name: string }) {}
    get content() {
      return this.options.content;
    }
    get tool_call_id() {
      return this.options.tool_call_id;
    }
    get name() {
      return this.options.name;
    }
    static isInstance(value: unknown) {
      return value instanceof FakeToolMessage;
    }
  }

  return { FakeAIMessage, FakeAIMessageChunk, FakeToolMessage };
});

vi.mock("langchain", () => ({
  AIMessage: fakeLangChain.FakeAIMessage,
  AIMessageChunk: fakeLangChain.FakeAIMessageChunk,
  ToolMessage: fakeLangChain.FakeToolMessage,
}));

function createRuntime(historyEvents: any[] = []) {
  const events: any[] = [];
  const chunks: Array<{ id: string; text: string }> = [];
  const streamStarts: string[] = [];
  const streamEnds: Array<{ id: string; status: string }> = [];

  const runtime: HarnessRuntime = {
    history: { getEvents: () => historyEvents, getMessages: () => [] } as any,
    sandbox: {} as any,
    broadcast: (event) => events.push(event),
    broadcastStreamStart: vi.fn(async (messageId: string) => {
      streamStarts.push(messageId);
    }),
    broadcastChunk: vi.fn(async (messageId: string, text: string) => {
      chunks.push({ id: messageId, text });
    }),
    broadcastStreamEnd: vi.fn(async (messageId: string, status: "completed" | "aborted") => {
      streamEnds.push({ id: messageId, status });
    }),
    broadcastThinkingStart: vi.fn(),
    broadcastThinkingChunk: vi.fn(),
    broadcastThinkingEnd: vi.fn(),
    broadcastToolInputStart: vi.fn(),
    broadcastToolInputChunk: vi.fn(),
    broadcastToolInputEnd: vi.fn(),
  };

  return { runtime, events, chunks, streamStarts, streamEnds };
}

async function* iterable(items: unknown[]) {
  for (const item of items) yield item;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

describe("DeepAgentsEventBridge", () => {
  it("continues subtask ordinals from earlier session turns", async () => {
    const { runtime, events } = createRuntime([{
      type: "agent.tool_use",
      id: "task_previous",
      name: "task",
      input: { description: "[task-title: Data quality]\nReview the source records." },
    }]);
    const bridge = new DeepAgentsEventBridge({ runtime, tools: {}, parentThreadId: "sthr_primary" });

    await bridge.handleRun({
      toolCalls: iterable([{
        callId: "task_policy",
        name: "task",
        input: { description: "[task-title: Escalation policy]\nReview the escalation rules." },
        output: Promise.resolve("Policy report"),
      }]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: "session.thread_created",
      agent_name: "Subtask 2 — Escalation policy",
    }));
  });

  it("persists an ordinal subtask name from an explicit task title", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({ runtime, tools: {} });

    await bridge.handleRun({
      toolCalls: iterable([{
        callId: "task_quality",
        name: "task",
        input: {
          description: "[task-title: Data quality]\nReview the source records.",
          subagent_type: "general-purpose",
        },
        output: Promise.resolve("Quality report"),
      }]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: "session.thread_created",
      agent_name: "Subtask 1 — Data quality",
    }));
  });

  it("marks an identical delegated task as a retry", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({ runtime, tools: {} });
    const description = "[task-title: Data quality]\nReview the source records.";

    await bridge.handleRun({
      toolCalls: iterable([
        { callId: "task_quality", name: "task", input: { description }, output: Promise.resolve("First report") },
        { callId: "task_quality_retry", name: "task", input: { description }, output: Promise.resolve("Retry report") },
      ]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events.filter((event) => event.type === "session.thread_created").map((event) => event.agent_name)).toEqual([
      "Subtask 1 — Data quality",
      "Subtask 1 — Data quality (retry 1)",
    ]);
  });

  it("bridges streamed messages into canonical agent.message events", async () => {
    const { runtime, events, chunks, streamStarts, streamEnds } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: {},
    });

    await bridge.handleRun({
      messages: iterable([new fakeLangChain.FakeAIMessage("hello   ")]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(streamStarts).toHaveLength(1);
    expect(chunks).toEqual([{ id: streamStarts[0], text: "hello" }]);
    expect(streamEnds).toEqual([{ id: streamStarts[0], status: "completed" }]);
    expect(events).toEqual([
      {
        type: "agent.message",
        message_id: streamStarts[0],
        content: [{ type: "text", text: "hello" }],
      },
    ]);
  });

  it("maps deepagents tool calls and results into OMA tool events", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: { bash: { execute: async () => "ok" } },
    });

    await bridge.handleRun({
      toolCalls: iterable([
        {
          callId: "tc1",
          name: "execute",
          input: { command: "pwd" },
          output: Promise.resolve("ok"),
        },
      ]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events).toEqual([
      {
        type: "agent.tool_use",
        id: "tc1",
        name: "bash",
        input: { command: "pwd" },
      },
      {
        type: "agent.tool_result",
        tool_use_id: "tc1",
        content: "ok",
        parent_event_id: "tc1",
      },
    ]);
  });

  it("marks an always_ask call pending before its canonical OMA result", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: { bash: { execute: async () => "ok" } },
      requiresConfirmation: (toolName) => toolName === "bash",
    });

    await bridge.handleRun({
      toolCalls: iterable([{
        callId: "approval1",
        name: "execute",
        input: { command: "pwd" },
        output: Promise.resolve("ok"),
      }]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(runtime.pendingConfirmations).toEqual(["approval1"]);
    expect(events[0]).toEqual(expect.objectContaining({
      type: "agent.tool_use",
      id: "approval1",
      name: "bash",
      evaluated_permission: "ask",
    }));
    expect(events).not.toContainEqual(expect.objectContaining({
      type: "agent.tool_result",
      tool_use_id: "approval1",
    }));
  });

  it("maps DeepAgents planning and task tools as built-in OMA events", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: {},
    });

    await bridge.handleRun({
      toolCalls: iterable([
        {
          callId: "todo1",
          name: "write_todos",
          input: { todos: [{ content: "Inspect code", status: "in_progress" }] },
          output: Promise.resolve("Updated todo list"),
        },
        {
          callId: "task1",
          name: "task",
          input: { description: "Inspect tests strictly for DATA QUALITY.", subagent_type: "general-purpose" },
          output: Promise.resolve("Tests inspected"),
        },
      ]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events.map((event) => event.type)).toEqual([
      "agent.tool_use",
      "agent.tool_result",
      "agent.tool_use",
      "session.thread_created",
      "agent.tool_result",
      "agent.message",
      "session.thread_idle",
      "agent.message",
    ]);
    expect(events[0]).toEqual(expect.objectContaining({
      id: "todo1",
      name: "write_todos",
    }));
    expect(events[2]).toEqual(expect.objectContaining({
      id: "task1",
      name: "task",
    }));
    expect(events[3]).toEqual(expect.objectContaining({
      type: "session.thread_created",
      session_thread_id: "sthr_da_task1",
      agent_id: "deepagents:general-purpose",
      agent_name: "Subtask 1",
    }));
    expect(events[5]).toEqual(expect.objectContaining({
      type: "agent.message",
      session_thread_id: "sthr_da_task1",
      content: [{ type: "text", text: "Tests inspected" }],
    }));
    expect(events[6]).toEqual({
      type: "session.thread_idle",
      session_thread_id: "sthr_da_task1",
    });
  });

  it("announces every delegated reviewer thread before any parallel task finishes", async () => {
    const { runtime, events } = createRuntime();
    const first = deferred<string>();
    const second = deferred<string>();
    const bridge = new DeepAgentsEventBridge({ runtime, tools: {} });

    const running = bridge.handleRun({
      toolCalls: iterable([
        {
          callId: "task_quality",
          name: "task",
          input: { description: "Review strictly for DATA QUALITY." },
          output: first.promise,
        },
        {
          callId: "task_policy",
          name: "task",
          input: { description: "Review strictly for ESCALATION POLICY." },
          output: second.promise,
        },
      ]),
      output: Promise.resolve({ messages: [] }),
    });

    await vi.waitFor(() => {
      expect(events.filter((event) => event.type === "session.thread_created").map((event) => event.agent_name)).toEqual([
        "Subtask 1",
        "Subtask 2",
      ]);
    });

    first.resolve("Quality report");
    second.resolve("Policy report");
    await running;
  });

  it("uses an ordinal subtask name when a legacy task has no title", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({ runtime, tools: {} });

    await bridge.handleRun({
      toolCalls: iterable([{
        callId: "task_risk",
        name: "task",
        input: { description: "Review the document exclusively for OPERATIONAL RISK." },
        output: Promise.resolve("Risk report"),
      }]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: "session.thread_created",
      agent_name: "Subtask 1",
    }));
  });

  it("uses an ordinal subtask name for a normal legacy task", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({ runtime, tools: {} });

    await bridge.handleRun({
      toolCalls: iterable([{
        callId: "task_policy",
        name: "task",
        input: {
          description: "Review the supplied document for ESCALATION POLICY. Return findings.",
          subagent_type: "general-purpose",
        },
        output: Promise.resolve("Policy reviewed"),
      }]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events).toContainEqual(expect.objectContaining({
      type: "session.thread_created",
      agent_name: "Subtask 1",
    }));
  });

  it("never turns a HumanMessage from run output into the coordinator response", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({ runtime, tools: {} });

    await bridge.handleRun({
      output: Promise.resolve({
        messages: [{
          content: "Analyze this attachment and delegate three reviews.",
          getType: () => "human",
        }],
      }),
    });

    expect(events).toEqual([]);
  });

  it("projects collapsed DeepAgents task Command output into an OMA subagent thread", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: {},
      parentThreadId: "sthr_primary",
    });

    await bridge.handleRun({
      toolCalls: iterable([
        {
          callId: "call_task",
          name: "task",
          input: {
            description: "Inspect files strictly for ESCALATION POLICY.",
            subagent_type: "general-purpose",
          },
          output: Promise.resolve(JSON.stringify({
            lg_name: "Command",
            update: {
              files: {},
              messages: [{
                lc: 1,
                type: "constructor",
                id: ["langchain_core", "messages", "ToolMessage"],
                kwargs: {
                  content: "Subagent found /sandbox and five entries.",
                  tool_call_id: "call_task",
                  name: "task",
                },
              }],
            },
            goto: [],
          })),
        },
      ]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events).toContainEqual({
      type: "session.thread_created",
      session_thread_id: "sthr_da_call_task",
      agent_id: "deepagents:general-purpose",
      agent_name: "Subtask 1",
      parent_thread_id: "sthr_primary",
    });
    expect(events).toContainEqual(expect.objectContaining({
      type: "agent.message",
      session_thread_id: "sthr_da_call_task",
      content: [{ type: "text", text: "Subagent found /sandbox and five entries." }],
    }));
    expect(events).toContainEqual({
      type: "session.thread_idle",
      session_thread_id: "sthr_da_call_task",
    });
  });

  it("emits a concise final message when a DeepAgents planning run only produced tool output", async () => {
    const { runtime, events, chunks, streamStarts, streamEnds } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: {},
    });

    await bridge.handleRun({
      toolCalls: iterable([
        {
          callId: "todo1",
          name: "write_todos",
          input: { todos: [{ content: "Inspect code", status: "pending" }] },
          output: Promise.resolve("Updated todo list"),
        },
      ]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events.map((event) => event.type)).toEqual([
      "agent.tool_use",
      "agent.tool_result",
      "agent.message",
    ]);
    expect(chunks).toEqual([{ id: streamStarts[0], text: "Updated the DeepAgents todo list." }]);
    expect(streamEnds).toEqual([{ id: streamStarts[0], status: "completed" }]);
    expect(events.at(-1)).toEqual(expect.objectContaining({
      type: "agent.message",
      content: [{ type: "text", text: "Updated the DeepAgents todo list." }],
    }));
  });

  it("uses final DeepAgents output when the message stream did not include it", async () => {
    const { runtime, events, chunks, streamStarts } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: {},
    });

    await bridge.handleRun({
      messages: iterable([]),
      output: Promise.resolve({
        messages: [
          new fakeLangChain.FakeAIMessage("The todo list has been created."),
        ],
      }),
    });

    expect(chunks).toEqual([{ id: streamStarts[0], text: "The todo list has been created." }]);
    expect(events).toEqual([
      {
        type: "agent.message",
        message_id: streamStarts[0],
        content: [{ type: "text", text: "The todo list has been created." }],
      },
    ]);
  });

  it("maps tool messages into OMA tool-result events", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: { read: { execute: async () => "ok" } },
    });

    await bridge.handleRun({
      messages: iterable([
        new fakeLangChain.FakeToolMessage({
          content: "file",
          tool_call_id: "tc_read",
          name: "read_file",
        }),
      ]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events).toEqual([
      {
        type: "agent.tool_result",
        tool_use_id: "tc_read",
        content: "file",
        parent_event_id: "tc_read",
      },
    ]);
  });

  it("projects native subagents into OMA session threads", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: { bash: { execute: async () => "ok" } },
      parentThreadId: "sthr_primary",
    });

    await bridge.handleRun({
      subagents: iterable([
        {
          name: "general-purpose",
          cause: { type: "toolCall", tool_call_id: "task_research" },
          messages: iterable([new fakeLangChain.FakeAIMessage("research complete")]),
          toolCalls: iterable([
            {
              callId: "sub_tc1",
              name: "execute",
              input: { command: "rg TODO" },
              output: Promise.resolve("ok"),
            },
          ]),
          output: Promise.resolve({ messages: [] }),
        },
      ]),
      output: Promise.resolve({ messages: [] }),
    });

    expect(events[0]).toEqual({
      type: "session.thread_created",
      session_thread_id: "sthr_da_task_research",
      agent_id: "deepagents:general-purpose",
      agent_name: "general-purpose",
      parent_thread_id: "sthr_primary",
    });
    expect(events.at(-1)).toEqual({
      type: "session.thread_idle",
      session_thread_id: "sthr_da_task_research",
    });
    expect(events).toContainEqual(expect.objectContaining({
      type: "agent.message",
      session_thread_id: "sthr_da_task_research",
      content: [{ type: "text", text: "research complete" }],
    }));
    expect(events).toContainEqual({
      type: "agent.tool_use",
      id: "sub_tc1",
      name: "bash",
      input: { command: "rg TODO" },
      session_thread_id: "sthr_da_task_research",
    });
    expect(events).toContainEqual({
      type: "agent.tool_result",
      tool_use_id: "sub_tc1",
      content: "ok",
      parent_event_id: "sub_tc1",
      session_thread_id: "sthr_da_task_research",
    });
  });

  it("closes a failed subagent thread and propagates the failure", async () => {
    const { runtime, events } = createRuntime();
    const bridge = new DeepAgentsEventBridge({
      runtime,
      tools: {},
      parentThreadId: "sthr_primary",
    });
    const failure = new Error("subagent failed");
    const failedOutput = new Promise<never>((_, reject) => {
      setTimeout(() => reject(failure), 0);
    });

    await expect(bridge.handleRun({
      subagents: iterable([
        {
          name: "general-purpose",
          cause: { type: "toolCall", tool_call_id: "task_failed" },
          output: failedOutput,
        },
      ]),
      output: Promise.resolve({ messages: [] }),
    })).rejects.toBe(failure);

    expect(events).toContainEqual({
      type: "session.thread_idle",
      session_thread_id: "sthr_da_task_failed",
    });
  });
});

import { describe, expect, it, vi } from "vitest";
import type { AgentConfig, SessionEvent } from "@open-managed-agents/shared";
import type { HarnessContext, HarnessRuntime } from "@open-managed-agents/agent/harness/interface";
import { InMemoryHistory } from "@open-managed-agents/agent/runtime/history";
import { buildTools } from "@open-managed-agents/agent/harness/tools";
import { resolveModel } from "@open-managed-agents/agent/harness/provider";
import { StrandsHarness } from "@open-managed-agents/agent/harness/strands-loop";
import { NodeThreadExecutor } from "../src/lib/node-thread-executor.js";

describe("NodeThreadExecutor", () => {
  it("numbers general child tabs with task titles", async () => {
    const events: SessionEvent[] = [];
    const parentRuntime = fakeRuntime(events);
    const executor = new NodeThreadExecutor({
      tenantId: "tenant-1", sessionId: "session-1",
      parentAgent: agent("parent", "Planner"), sandbox: parentRuntime.sandbox, parentRuntime,
      resolveAgent: async () => null,
      buildTools: async () => ({}), buildModel: async () => ({}) as never,
      buildHarness: () => ({ run: async () => {} }),
      buildContext: async ({ agent, userMessage, tools, model, runtime }) => ({
        agent, userMessage, tools, model, runtime, systemPrompt: agent.system, env: { ANTHROPIC_API_KEY: "test" },
      } as HarnessContext),
    });
    await Promise.all([
      executor.delegate("general", "[task-title: First file] Analyze input A"),
      executor.delegate("general", "[task-title: Second file] Analyze input B"),
    ]);
    expect(events.filter((event) => event.type === "session.thread_created").map((event) => event.agent_name)).toEqual([
      "Subtask 1 — First file", "Subtask 2 — Second file",
    ]);
  });

  it("runs a callable agent in a tagged child thread and returns its response", async () => {
    const events: SessionEvent[] = [];
    const parentRuntime = fakeRuntime(events);
    const researcher = agent("agent-researcher", "Standards researcher");
    const executor = new NodeThreadExecutor({
      tenantId: "tenant-1",
      sessionId: "session-1",
      parentAgent: agent("agent-parent", "Planner"),
      sandbox: parentRuntime.sandbox,
      parentRuntime,
      resolveAgent: async (agentId) => agentId === researcher.id ? researcher : null,
      buildTools: async (_agent, delegateToAgent) => ({
        hasDelegate: Boolean(delegateToAgent),
      }),
      buildModel: async () => ({}) as never,
      buildHarness: () => ({
        run: async (ctx: HarnessContext) => {
          ctx.runtime.broadcast({
            type: "agent.message",
            content: [{ type: "text", text: "Grade 7 standards found." }],
          } as SessionEvent);
        },
      }),
      buildContext: async ({ agent, userMessage, tools, model, runtime, delegateToAgent }) => ({
        agent,
        userMessage,
        tools,
        model,
        systemPrompt: agent.system,
        env: { ANTHROPIC_API_KEY: "test", delegateToAgent },
        runtime,
      } as HarnessContext),
    });

    await expect(executor.delegate(researcher.id, "Research water-cycle standards"))
      .resolves.toBe("Grade 7 standards found.");

    const created = events.find((event) => event.type === "session.thread_created") as any;
    expect(created).toMatchObject({
      agent_id: researcher.id,
      agent_name: researcher.name,
      parent_thread_id: "sthr_primary",
    });
    const childMessage = events.find((event) => event.type === "agent.message") as any;
    expect(childMessage.session_thread_id).toBe(created.session_thread_id);
    expect(events.at(-1)).toMatchObject({
      type: "session.thread_idle",
      session_thread_id: created.session_thread_id,
    });
  });

  it.each([false, true])("resolves callable versions with explicit Builder pin %s", async (pinned) => {
    const events: SessionEvent[] = [];
    const parentRuntime = fakeRuntime(events);
    const v1 = { ...agent("reviewer", "Reviewer"), system: "Original reviewer instructions." };
    const v2 = { ...v1, version: 2, system: "Changed reviewer instructions." };
    const parent = {
      ...agent("coordinator", "Coordinator"),
      callable_agents: [{ type: "agent" as const, id: v1.id, version: 1 }],
      ...(pinned ? { metadata: { agent_package: { callable_agent_versions: [{ agent_id: v1.id, version: 1 }] } } } : {}),
    };
    const executor = new NodeThreadExecutor({
      tenantId: "tenant", sessionId: "session", parentAgent: parent, sandbox: parentRuntime.sandbox, parentRuntime,
      resolveAgent: async (_id, version) => version === 1 ? v1 : v2,
      buildTools: async () => ({}),
      buildModel: async () => ({}) as never,
      buildHarness: () => ({
        async run({ runtime, agent }: HarnessContext) {
          runtime.broadcast({ type: "agent.message", content: [{ type: "text", text: agent.system }] });
        },
      }),
      buildContext: async ({ agent, userMessage, tools, model, runtime }) => ({
        agent, userMessage, tools, model, runtime, systemPrompt: agent.system, env: { ANTHROPIC_API_KEY: "test" },
      } as HarnessContext),
    });
    const tools = await buildTools(parent, parentRuntime.sandbox, {
      ANTHROPIC_API_KEY: "test", delegateToAgent: executor.delegate.bind(executor),
    });
    await expect(tools.call_agent_reviewer!.execute!({ message: "Check the estimate" }, { toolCallId: "check", messages: [] }))
      .resolves.toBe(pinned ? "Original reviewer instructions." : "Changed reviewer instructions.");
    expect(events).toContainEqual(expect.objectContaining({
      type: "session.thread_created", agent_id: "reviewer", agent_version: pinned ? 1 : 2, parent_thread_id: "sthr_primary",
    }));
  });

  it.each([
    { status: 200, partialText: false },
    { status: 200, partialText: true },
    { status: 429, partialText: false },
  ])("returns provider rate limits from a second delegation ($status, partial text: $partialText)", async ({ status, partialText }) => {
    const events: SessionEvent[] = [];
    const parentRuntime = fakeRuntime(events);
    const streamEnd = vi.spyOn(parentRuntime, "broadcastStreamEnd");
    const first = agent("first", "First");
    const second = agent("second", "Second");
    const parent = { ...agent("parent", "Parent"), callable_agents: [
      { type: "agent" as const, id: first.id },
      { type: "agent" as const, id: second.id },
    ] };
    const completed = vi.fn();
    const executor = new NodeThreadExecutor({
      tenantId: "tenant", sessionId: "session",
      parentAgent: parent, sandbox: parentRuntime.sandbox, parentRuntime,
      resolveAgent: async (id) => id === first.id ? first : second,
      buildTools: async () => ({}),
      buildModel: async () => resolveModel("fixture", "test", "https://test.invalid/v1", "oai-responses-compatible"),
      buildHarness: (child) => child.id === second.id ? new StrandsHarness() : {
        async run({ runtime }: HarnessContext) {
          completed();
          runtime.broadcast({ type: "agent.message", content: [{ type: "text", text: "First child completed." }] });
        },
      },
      buildContext: async ({ agent, userMessage, tools, model, runtime }) => ({
        agent, userMessage, tools, model, runtime, systemPrompt: agent.system, env: { ANTHROPIC_API_KEY: "test" },
      } as HarnessContext),
    });
    const tools = await buildTools(parent, parentRuntime.sandbox, {
      ANTHROPIC_API_KEY: "test", delegateToAgent: executor.delegate.bind(executor),
    });
    const invoke = (name: string) => tools[name]!.execute!({ message: "Run" }, { toolCallId: name, messages: [] });
    const error = { type: "too_many_requests", code: "rate_limit_exceeded", message: "Token budget for this minute exhausted.", param: null };
    const frames: unknown[] = [];
    if (partialText) {
      frames.push(
        { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "partial" } },
        { type: "response.output_text.delta", item_id: "partial", delta: "Partial draft." },
      );
    }
    frames.push({ type: "error", sequence_number: 2, error });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => status === 429
      ? Response.json({ error }, { status })
      : new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream", "apim-request-id": "fixture-request" },
      }),
    );
    if (status === 429) vi.useFakeTimers();
    try {
      await expect(invoke("call_agent_first")).resolves.toBe("First child completed.");
      const result = invoke("call_agent_second");
      if (status === 429) await vi.runAllTimersAsync();
      await expect(result).resolves.toMatch(/^Sub-agent error \[rate_limited\]:.*Token budget for this minute exhausted\./);
      expect(completed).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(status === 429 ? 3 : 1);
      expect(events.filter((event) => event.type === "span.model_request_end")).toEqual([
        expect.objectContaining({
          is_error: true,
          error_message: expect.stringContaining(status === 200 ? "apim-request-id=fixture-request" : error.message),
        }),
      ]);
      expect(events.filter((event) => event.type === "session.thread_idle")).toHaveLength(2);
      if (partialText) expect(streamEnd).toHaveBeenCalledWith(expect.any(String), "aborted", "model_error");
    } finally {
      fetch.mockRestore();
      vi.useRealTimers();
    }
  });

});

function agent(id: string, name: string): AgentConfig {
  return {
    id,
    name,
    model: "test-model",
    system: "You are a focused researcher.",
    tools: [],
    version: 1,
    created_at: new Date(0).toISOString(),
  } as AgentConfig;
}

function fakeRuntime(events: SessionEvent[]): HarnessRuntime {
  const history = new InMemoryHistory();
  const noop = async () => {};
  return {
    history,
    sandbox: {} as HarnessRuntime["sandbox"],
    broadcast: (event) => {
      history.append(event);
      events.push(event);
    },
    broadcastStreamStart: noop,
    broadcastChunk: async () => {},
    broadcastStreamEnd: noop,
    broadcastThinkingStart: noop,
    broadcastThinkingChunk: async () => {},
    broadcastThinkingEnd: noop,
    broadcastToolInputStart: noop,
    broadcastToolInputChunk: async () => {},
    broadcastToolInputEnd: noop,
  };
}

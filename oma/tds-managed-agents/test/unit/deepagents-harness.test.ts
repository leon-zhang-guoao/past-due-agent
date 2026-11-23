import { describe, expect, it, vi } from "vitest";
import type { HarnessContext, HarnessRuntime } from "../../apps/agent/src/harness/interface";
import {
  buildDeepAgentsHarnessConfiguredEvent,
  buildDeepAgentsAgentOptions,
  buildDeepAgentsInvokeInput,
  deriveDeepAgentsTodos,
  resolveDeepAgentsHarnessFeatures,
} from "../../apps/agent/src/harness/deepagents-loop";

describe("DeepAgentsHarness", () => {
  it("resolves per-agent native capability selections", () => {
    const features = resolveDeepAgentsHarnessFeatures({
      harness_config: {
        deepagents: {
          tools: {
            write_todos: false,
            task: true,
            native_skills: false,
          },
        },
      },
    } as any);

    expect(features).toEqual({
      planning: false,
      delegation: true,
      nativeSkills: false,
    });
  });

  it("reports the effective advanced-beta feature handshake", () => {
    expect(buildDeepAgentsHarnessConfiguredEvent({
      harness_config: {
        deepagents: {
          tools: {
            task: false,
          },
        },
      },
    } as any)).toEqual({
      type: "session.harness_configured",
      harness: "deepagents",
      version: "advanced-beta",
      tools: {
        write_todos: true,
        task: false,
        native_skills: true,
      },
    });
  });

  it("uses native skill sources while preserving OMA skill metadata", () => {
    const runtime: HarnessRuntime = {
      history: {
        getEvents: () => [],
        getMessages: () => [],
      } as any,
      sandbox: {
        getHomeDir: () => "/sandbox",
      } as any,
      broadcast: vi.fn(),
      broadcastStreamStart: vi.fn(),
      broadcastChunk: vi.fn(),
      broadcastStreamEnd: vi.fn(),
      broadcastThinkingStart: vi.fn(),
      broadcastThinkingChunk: vi.fn(),
      broadcastThinkingEnd: vi.fn(),
      broadcastToolInputStart: vi.fn(),
      broadcastToolInputChunk: vi.fn(),
      broadcastToolInputEnd: vi.fn(),
    };
    const ctx: HarnessContext = {
      agent: {
        id: "agent1",
        name: "Deep reviewer",
        model: "claude-sonnet-4-6",
        system: "Review carefully.",
        skills: [{ skill_id: "skill_review", type: "custom" }],
        version: 1,
        created_at: new Date().toISOString(),
      } as any,
      userMessage: {
        type: "user.message",
        content: [{ type: "text", text: "review this change" }],
      },
      tools: {},
      model: {} as any,
      rawSystemPrompt: "Review carefully.",
      systemPrompt: "precomposed prompt containing OMA SKILL ROUTING",
      platformReminders: [
        { source: "skill:skill_review", text: "OMA SKILL ROUTING" },
        { source: "skill_files:review", text: "OMA SKILL FILE ROUTING" },
        { source: "memory:project", text: "PROJECT MEMORY" },
      ],
      env: { ANTHROPIC_API_KEY: "test" },
      runtime,
    };
    const supplementalTool = { name: "materialize_skill_assets" };
    const presentationTool = { name: "present_response_blocks" };

    const options = buildDeepAgentsAgentOptions(ctx, {
      model: "model",
      backend: "backend",
      tools: [supplementalTool, presentationTool],
    });

    expect(options).toEqual(expect.objectContaining({
      name: "Deep reviewer",
      model: "model",
      backend: "backend",
      skills: ["/sandbox/.skills/"],
      tools: [supplementalTool, presentationTool],
      systemPrompt: expect.stringContaining("PROJECT MEMORY"),
    }));
    expect(options.systemPrompt).toContain("OMA SKILL ROUTING");
    expect(options.systemPrompt).not.toContain("OMA SKILL FILE ROUTING");
    expect(options.systemPrompt).toContain("call `write_todos` directly");
    expect(options.systemPrompt).toContain("Do not invoke `write_todos` by calling `write`");
    expect(options.systemPrompt).toContain("[task-title: <short label>]");
    expect(options.middleware.map((entry: { name: string }) => entry.name)).not.toContain("todoListMiddleware");
    expect(options.middleware.map((entry: { name: string }) => entry.name)).toContain("OMADeepAgentsToolVisibility");
    expect(options.middleware.map((entry: { name: string }) => entry.name)).not.toContain("OMADeepAgentsDirectWriteTodos");
    expect(options.subagents).toEqual([
      expect.objectContaining({
        name: "general-purpose",
        skills: ["/sandbox/.skills/"],
        tools: [supplementalTool],
      }),
    ]);
  });

  it("preserves the precomposed prompt when structured reminders are unavailable", () => {
    const ctx = {
      agent: { name: "Legacy", skills: [] },
      systemPrompt: "legacy prompt",
      runtime: { sandbox: {} },
    } as HarnessContext;

    const options = buildDeepAgentsAgentOptions(ctx, {
      model: "model",
      backend: "backend",
      tools: [],
    });

    expect(options.systemPrompt).toContain("legacy prompt");
    expect(options.systemPrompt).toContain("call `write_todos` directly");
    expect(options.skills).toBeUndefined();
  });

  it("omits planning guidance when native planning is disabled", () => {
    const ctx = {
      agent: {
        name: "No planning",
        harness_config: {
          deepagents: {
            tools: { write_todos: false },
          },
        },
      },
      rawSystemPrompt: "Use direct answers.",
      systemPrompt: "precomposed prompt",
      platformReminders: [],
      runtime: { sandbox: {} },
    } as HarnessContext;

    const options = buildDeepAgentsAgentOptions(ctx, {
      model: "model",
      backend: "backend",
      tools: [],
    });

    expect(options.systemPrompt).toContain("Use direct answers.");
    expect(options.systemPrompt).not.toContain("write_todos");
    expect(options.middleware.map((entry: { name: string }) => entry.name)).not.toContain("todoListMiddleware");
  });

  it("reports visible native tools before the model call", async () => {
    const runtime: HarnessRuntime = {
      history: {
        getEvents: () => [],
        getMessages: () => [],
      } as any,
      sandbox: {} as any,
      broadcast: vi.fn(),
      broadcastStreamStart: vi.fn(),
      broadcastChunk: vi.fn(),
      broadcastStreamEnd: vi.fn(),
      broadcastThinkingStart: vi.fn(),
      broadcastThinkingChunk: vi.fn(),
      broadcastThinkingEnd: vi.fn(),
      broadcastToolInputStart: vi.fn(),
      broadcastToolInputChunk: vi.fn(),
      broadcastToolInputEnd: vi.fn(),
    };
    const ctx = {
      agent: {
        name: "Visible tools",
      },
      systemPrompt: "prompt",
      runtime,
    } as HarnessContext;

    const options = buildDeepAgentsAgentOptions(ctx, {
      model: "model",
      backend: "backend",
      tools: [],
    });
    const visibility = options.middleware.find(
      (entry: { name: string }) => entry.name === "OMADeepAgentsToolVisibility",
    ) as { wrapModelCall: (request: any, handler: (request: any) => unknown) => unknown };

    await visibility.wrapModelCall(
      { tools: [{ name: "write_todos" }, { name: "task" }, { name: "write_file" }] },
      async (request) => request,
    );

    expect(runtime.broadcast).toHaveBeenCalledWith(expect.objectContaining({
      type: "session.harness_tools_visible",
      harness: "deepagents",
      tools: ["write_todos", "task", "write_file"],
      expected_tools: ["write_todos", "task"],
      missing_expected_tools: [],
    }));
    expect(runtime.broadcast).not.toHaveBeenCalledWith(expect.objectContaining({
      type: "session.warning",
      source: "deepagents_tools",
    }));
  });

  it("warns when expected DeepAgents native tools are missing", async () => {
    const runtime: HarnessRuntime = {
      history: {
        getEvents: () => [],
        getMessages: () => [],
      } as any,
      sandbox: {} as any,
      broadcast: vi.fn(),
      broadcastStreamStart: vi.fn(),
      broadcastChunk: vi.fn(),
      broadcastStreamEnd: vi.fn(),
      broadcastThinkingStart: vi.fn(),
      broadcastThinkingChunk: vi.fn(),
      broadcastThinkingEnd: vi.fn(),
      broadcastToolInputStart: vi.fn(),
      broadcastToolInputChunk: vi.fn(),
      broadcastToolInputEnd: vi.fn(),
    };
    const ctx = {
      agent: {
        name: "Missing tools",
      },
      systemPrompt: "prompt",
      runtime,
    } as HarnessContext;

    const options = buildDeepAgentsAgentOptions(ctx, {
      model: "model",
      backend: "backend",
      tools: [],
    });
    const visibility = options.middleware.find(
      (entry: { name: string }) => entry.name === "OMADeepAgentsToolVisibility",
    ) as { wrapModelCall: (request: any, handler: (request: any) => unknown) => unknown };

    await visibility.wrapModelCall(
      { tools: [{ name: "write_file" }, { name: "execute" }] },
      async (request) => request,
    );

    expect(runtime.broadcast).toHaveBeenCalledWith(expect.objectContaining({
      type: "session.harness_tools_visible",
      tools: ["write_file", "execute"],
      missing_expected_tools: ["write_todos", "task"],
    }));
    expect(runtime.broadcast).toHaveBeenCalledWith(expect.objectContaining({
      type: "session.warning",
      source: "deepagents_tools",
      message: "DeepAgents native tools missing from model request: write_todos, task",
    }));
  });

  it("does not enable native skills when no skill entrypoint was mounted", () => {
    const ctx = {
      agent: {
        name: "Skill-only agent",
        skills: [{ skill_id: "review", type: "custom" }],
      },
      rawSystemPrompt: "",
      systemPrompt: "precomposed OMA SKILL ROUTING",
      platformReminders: [
        { source: "skill:review", text: "OMA SKILL ROUTING" },
      ],
      runtime: {
        sandbox: { getHomeDir: () => "/sandbox" },
      },
    } as HarnessContext;

    const options = buildDeepAgentsAgentOptions(ctx, {
      model: "model",
      backend: "backend",
      tools: [],
    });

    expect(options.systemPrompt).toContain("OMA SKILL ROUTING");
    expect(options.skills).toBeUndefined();
  });

  it("rebuilds todos from the most recent completed primary-thread write_todos event", () => {
    const firstPlan = [{ content: "Inspect code", status: "in_progress" }];
    const latestPlan = [{ content: "Run tests", status: "completed" }];
    const events = [
      { type: "agent.tool_use", id: "todo_first", name: "write_todos", input: { todos: firstPlan } },
      { type: "agent.tool_result", tool_use_id: "todo_first", content: "updated" },
      { type: "agent.tool_use", id: "todo_child", name: "write_todos", session_thread_id: "sthr_child", input: { todos: [{ content: "Ignore child", status: "pending" }] } },
      { type: "agent.tool_result", tool_use_id: "todo_child", content: "updated" },
      { type: "agent.tool_use", id: "todo_latest", name: "write_todos", input: { todos: latestPlan } },
      { type: "agent.tool_result", tool_use_id: "todo_latest", content: "updated" },
      { type: "agent.tool_use", id: "todo_interrupted", name: "write_todos", input: { todos: [{ content: "Do not restore", status: "pending" }] } },
    ] as any;

    expect(deriveDeepAgentsTodos(events)).toEqual(latestPlan);
    expect(buildDeepAgentsInvokeInput(events, ["prior"], ["next"])).toEqual({
      messages: ["prior", "next"],
      todos: latestPlan,
    });
  });

  it("uses an ephemeral native interrupt only for OMA always_ask tools", () => {
    const ctx = {
      agent: {
        name: "Approval required",
        tools: [{
          type: "agent_toolset_20260401",
          configs: [{
            name: "bash",
            enabled: true,
            permission_policy: { type: "always_ask" },
          }],
        }],
      },
      systemPrompt: "prompt",
      runtime: { sandbox: {} },
      tools: { bash: {} },
    } as HarnessContext;

    const options = buildDeepAgentsAgentOptions(ctx, {
      model: "model",
      backend: "backend",
      tools: [],
    });

    expect(options).toEqual(expect.objectContaining({
      interruptOn: { execute: true },
    }));
    expect(options.checkpointer).not.toBe(true);
    expect(options.subagents).toEqual([expect.objectContaining({
      interruptOn: { execute: true },
    })]);
  });
});

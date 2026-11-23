import { MockLanguageModelV3 } from "ai/test";
import { expect, it, vi } from "vitest";
import type { HarnessContext } from "@open-managed-agents/agent/harness/interface";
import type { SessionEvent } from "@open-managed-agents/shared";
import { buildTools } from "@open-managed-agents/agent/harness/tools";
import { buildNodeHarness } from "../src/lib/node-harness-factory";

it.each(["file", "bundle"] as const)("executes a DeepAgents %s declaration through the configured tool", async (kind) => {
  const path = "outputs/dashboard.zip";
  const bundle = { name: "dashboard.zip", directory: "outputs/dashboard", entry_path: "index.html" };
  const declareBundle = vi.fn(async (value: { name: string }) => ({ status: "declared" as const, path: value.name }));
  const declareArtifact = vi.fn(async (path: string) => ({ status: "declared" as const, path }));
  const agent: HarnessContext["agent"] = {
    id: "agent_test", name: "Dashboard agent", version: 1, created_at: "2026-01-01T00:00:00Z",
    model: "mock", system: "Deliver the dashboard.", harness: "deepagents",
    harness_config: { deepagents: { tools: { write_todos: true, task: true, native_skills: true } } },
    tools: [{
      type: "agent_toolset_20260401", default_config: { enabled: false },
      configs: [{ name: "declare_artifact", enabled: true }],
    }],
  };
  const sandbox = {} as HarnessContext["runtime"]["sandbox"];
  const tools = await buildTools(agent, sandbox, { declareArtifact, ...(kind === "bundle" ? { declareBundle } : {}) });
  const broadcast = vi.fn();
  const appendToolResult = vi.fn(async (_event: SessionEvent) => 1);
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  let requested = false;
  const model = new MockLanguageModelV3({
    doGenerate: async (options) => {
      const first = !requested;
      requested = true;
      if (first) {
        const names = options.tools?.filter((tool) => tool.type === "function").map((tool) => tool.name);
        expect(names).toEqual(expect.arrayContaining(["declare_artifact", "read_tool_result", "write_todos", "task"]));
      }
      return {
        content: first
          ? [{ type: "tool-call", toolName: "declare_artifact", toolCallId: "declare", input: JSON.stringify(kind === "bundle" ? { bundle } : { path }) }]
          : [{ type: "text", text: "Dashboard ready." }],
        finishReason: { unified: first ? "tool-calls" : "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  await buildNodeHarness(agent).run({
    agent, model, tools, systemPrompt: agent.system, env: {},
    userMessage: { id: "message_test", type: "user.message", content: [{ type: "text", text: "Deliver the dashboard." }] },
    runtime: {
      history: { getEvents: () => [], getMessages: () => [] } as unknown as HarnessContext["runtime"]["history"],
      sandbox, broadcast,
      toolResultLog: { sessionId: "session_test", read: async () => [], append: appendToolResult },
      broadcastStreamStart: vi.fn(), broadcastChunk: vi.fn(), broadcastStreamEnd: vi.fn(),
      broadcastThinkingStart: vi.fn(), broadcastThinkingChunk: vi.fn(), broadcastThinkingEnd: vi.fn(),
      broadcastToolInputStart: vi.fn(), broadcastToolInputChunk: vi.fn(), broadcastToolInputEnd: vi.fn(),
    },
  });
  if (kind === "bundle") {
    expect(declareBundle).toHaveBeenCalledExactlyOnceWith(bundle);
    expect(declareArtifact).not.toHaveBeenCalled();
  } else {
    expect(declareArtifact).toHaveBeenCalledExactlyOnceWith(path);
  }
  expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ type: "agent.tool_use", name: "declare_artifact" }));
  expect(appendToolResult).toHaveBeenCalledWith(expect.objectContaining({
    type: "agent.tool_result",
    tool_use_id: "declare",
    content: expect.stringContaining('"status":"declared"'),
  }));
});

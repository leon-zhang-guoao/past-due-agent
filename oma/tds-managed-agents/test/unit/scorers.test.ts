// @ts-nocheck
import { describe, it, expect } from "vitest";
import {
  includes,
  regex,
  toolUsed,
  toolNotUsed,
  toolOutcome,
  mcpToolOutcomeContains,
  allowedMcpCallsHealthy,
  mcpToolsSucceeded,
  bashExit,
  bashSuccess,
  bashOutputMarker,
  fileWritten,
  idleNoError,
  agentMessageContains,
  threadCreated,
  childThreadsReachIdle,
  todosRehydrated,
  toolConfirmationHandled,
  all,
  any,
  weighted,
} from "@open-managed-agents/shared";
import type { Trajectory } from "@open-managed-agents/shared";

function ev(seq: number, type: string, data: object = {}) {
  return { seq, type, data: JSON.stringify({ type, ...data }), ts: "2026-04-17T10:00:00Z" };
}

function trajectory(events: any[]): Trajectory {
  return {
    schema_version: "oma.trajectory.v1",
    trajectory_id: "tr-test",
    session_id: "sess-test",
    agent_config: {} as any,
    environment_config: {} as any,
    model: { id: "test", provider: "" },
    started_at: "2026-04-17T10:00:00Z",
    outcome: "success",
    events,
    summary: {} as any,
  };
}

// ---------- includes ----------

describe("includes scorer", () => {
  it("matches case-insensitive by default (T3.1 fix)", async () => {
    const t = trajectory([
      ev(1, "agent.message", { content: [{ type: "text", text: "Total Revenue: $6870" }] }),
    ]);
    const score = await includes("revenue")(t);
    expect(score.pass).toBe(true);
  });

  it("respects caseInsensitive: false", async () => {
    const t = trajectory([
      ev(1, "agent.message", { content: [{ type: "text", text: "Total Revenue: $6870" }] }),
    ]);
    const score = await includes("revenue", { caseInsensitive: false })(t);
    expect(score.pass).toBe(false);
  });

  it("searches both agent messages and tool results", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "bash", input: { command: "ls" } }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "ALL_TESTS_PASSED" }),
    ]);
    const score = await includes("ALL_TESTS_PASSED")(t);
    expect(score.pass).toBe(true);
  });

  it("fails cleanly when target absent", async () => {
    const t = trajectory([
      ev(1, "agent.message", { content: [{ type: "text", text: "different output" }] }),
    ]);
    const score = await includes("missing")(t);
    expect(score.pass).toBe(false);
    expect(score.value).toBe(0);
  });
});

// ---------- regex ----------

describe("regex scorer", () => {
  it("matches a regex over collected text", async () => {
    const t = trajectory([
      ev(1, "agent.message", { content: [{ type: "text", text: "Order #1234 confirmed" }] }),
    ]);
    expect((await regex(/Order #\d+/)(t)).pass).toBe(true);
  });

  it("fails when no match", async () => {
    const t = trajectory([ev(1, "agent.message", { content: [{ type: "text", text: "no order" }] })]);
    expect((await regex(/Order #\d+/)(t)).pass).toBe(false);
  });
});

// ---------- toolUsed / toolNotUsed ----------

describe("toolUsed / toolNotUsed", () => {
  it("toolUsed passes when tool present", async () => {
    const t = trajectory([ev(1, "agent.tool_use", { name: "bash" })]);
    expect((await toolUsed("bash")(t)).pass).toBe(true);
  });

  it("toolUsed fails when tool absent", async () => {
    const t = trajectory([ev(1, "agent.tool_use", { name: "write" })]);
    expect((await toolUsed("bash")(t)).pass).toBe(false);
  });

  it("toolNotUsed passes when tool absent", async () => {
    const t = trajectory([ev(1, "agent.tool_use", { name: "write" })]);
    expect((await toolNotUsed("bash")(t)).pass).toBe(true);
  });

  it("toolNotUsed fails when tool present", async () => {
    const t = trajectory([ev(1, "agent.tool_use", { name: "bash" })]);
    expect((await toolNotUsed("bash")(t)).pass).toBe(false);
  });
});

describe("DeepAgents event-log scorers", () => {
  it("requires every observed child thread to reach idle", async () => {
    const good = trajectory([
      ev(1, "session.thread_created", { session_thread_id: "sthr_a" }),
      ev(2, "session.thread_idle", { session_thread_id: "sthr_a" }),
    ]);
    expect((await childThreadsReachIdle()(good)).pass).toBe(true);
    expect((await childThreadsReachIdle()(trajectory([
      ev(1, "session.thread_created", { session_thread_id: "sthr_a" }),
    ]))).pass).toBe(false);
  });

  it("recognizes a completed Todo snapshot after a follow-up user turn", async () => {
    const t = trajectory([
      ev(1, "user.message"),
      ev(2, "agent.tool_use", { id: "todo_1", name: "write_todos", input: { todos: [{ content: "Continue controlled state", status: "in_progress" }] } }),
      ev(3, "agent.tool_result", { tool_use_id: "todo_1", content: "updated" }),
      ev(4, "user.message"),
      ev(5, "agent.tool_use", { id: "todo_2", name: "write_todos", input: { todos: [{ content: "Continue controlled state", status: "completed" }] } }),
      ev(6, "agent.tool_result", { tool_use_id: "todo_2", content: "updated" }),
    ]);
    expect((await todosRehydrated({ content: "Continue controlled state", status: "completed" })(t)).pass).toBe(true);
  });

  it("requires confirmation before the matching canonical tool result", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "bash_1", name: "bash", evaluated_permission: "ask", input: { command: "printf ok" } }),
      ev(2, "session.requires_action", { action_type: "tool_confirmation", tool_use_id: "bash_1", tool_name: "bash" }),
      ev(3, "user.tool_confirmation", { tool_use_id: "bash_1", result: "allow" }),
      ev(4, "agent.tool_result", { tool_use_id: "bash_1", content: "ok" }),
    ]);
    expect((await toolConfirmationHandled("bash", "allow")(t)).pass).toBe(true);
  });
});

describe("mcpToolOutcomeContains scorer", () => {
  it("requires the selected MCP server, tool, and a matching successful result", async () => {
    const t = trajectory([
      ev(1, "agent.mcp_tool_use", { id: "mcp-1", mcp_server_name: "catalog", name: "mcp__catalog__lookup_item", input: { id: "SKU-1" } }),
      ev(2, "agent.mcp_tool_result", { mcp_tool_use_id: "mcp-1", content: "{\"status\":\"available\"}" }),
    ]);
    expect((await mcpToolOutcomeContains("catalog", "lookup_item", "available")(t)).pass).toBe(true);
    expect((await mcpToolOutcomeContains("catalog", "lookup_item", "missing")(t)).pass).toBe(false);
    expect((await mcpToolOutcomeContains("billing", "lookup_item", "available")(t)).pass).toBe(false);
  });
});

describe("mcpToolsSucceeded scorer", () => {
  it("requires every tool in an approved multi-tool scenario to complete successfully", async () => {
    const t = trajectory([
      ev(1, "agent.mcp_tool_use", { id: "mcp-1", mcp_server_name: "catalog", name: "mcp__catalog__lookup_item", input: { id: "SKU-1" } }),
      ev(2, "agent.mcp_tool_result", { mcp_tool_use_id: "mcp-1", content: "item found" }),
      ev(3, "agent.mcp_tool_use", { id: "mcp-2", mcp_server_name: "profiles", name: "mcp__profiles__get_owner", input: { id: "owner-1" } }),
      ev(4, "agent.mcp_tool_result", { mcp_tool_use_id: "mcp-2", content: "Ada" }),
    ]);
    const scorer = mcpToolsSucceeded([
      { serverName: "catalog", toolName: "lookup_item" },
      { serverName: "profiles", toolName: "get_owner" },
    ]);
    expect((await scorer(t)).pass).toBe(true);
    const missing = await mcpToolsSucceeded([{ serverName: "catalog", toolName: "missing" }])(t);
    expect(missing.pass).toBe(false);
    expect(missing.reason).toContain("not called");
    expect(missing.metadata?.mcp_tools).toEqual([
      { server_name: "catalog", tool_name: "missing", status: "not_called" },
    ]);
  });

  it("explains whether a selected MCP tool has no result or an error result", async () => {
    const t = trajectory([
      ev(1, "agent.mcp_tool_use", { id: "waiting", mcp_server_name: "catalog", name: "mcp__catalog__waiting", input: {} }),
      ev(2, "agent.mcp_tool_use", { id: "broken", mcp_server_name: "catalog", name: "mcp__catalog__broken", input: {} }),
      ev(3, "agent.mcp_tool_result", { mcp_tool_use_id: "broken", content: "upstream error", is_error: true }),
    ]);
    const score = await mcpToolsSucceeded([
      { serverName: "catalog", toolName: "waiting" },
      { serverName: "catalog", toolName: "broken" },
    ])(t);
    expect(score.metadata?.mcp_tools).toEqual([
      { server_name: "catalog", tool_name: "waiting", status: "no_result" },
      { server_name: "catalog", tool_name: "broken", status: "error_result" },
    ]);
  });

  it("recognizes a successful legacy MCP call wrapper by its selected tool_name", async () => {
    const t = trajectory([
      ev(1, "agent.mcp_tool_use", {
        id: "mcp-1",
        mcp_server_name: "catalog",
        name: "mcp_catalog_call",
        input: { tool_name: "get_api_details", arguments: { api: "Schneider Electric Part Catalog API" } },
      }),
      ev(2, "agent.tool_result", { tool_use_id: "mcp-1", content: "API details" }),
    ]);

    expect((await mcpToolsSucceeded([
      { serverName: "catalog", toolName: "get_api_details" },
    ])(t)).pass).toBe(true);
  });
});

describe("allowedMcpCallsHealthy scorer", () => {
  it("passes when any allowed MCP tool succeeds without requiring every allowed tool", async () => {
    const t = trajectory([
      ev(1, "agent.mcp_tool_use", { id: "mcp-1", mcp_server_name: "catalog", name: "mcp__catalog__lookup_item", input: { id: "SKU-1" } }),
      ev(2, "agent.mcp_tool_result", { mcp_tool_use_id: "mcp-1", content: "item found" }),
    ]);
    const score = await allowedMcpCallsHealthy([
      { serverName: "catalog", toolName: "lookup_item" },
      { serverName: "catalog", toolName: "list_attributes" },
    ])(t);
    expect(score.pass).toBe(true);
  });

  it("fails when no allowed MCP tool was called", async () => {
    const score = await allowedMcpCallsHealthy([
      { serverName: "catalog", toolName: "lookup_item" },
    ])(trajectory([]));
    expect(score.pass).toBe(false);
    expect(score.reason).toContain("No allowed MCP tool was called");
  });
});

// ---------- toolOutcome ----------

describe("toolOutcome", () => {
  it("invokes predicate on tool result content", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "bash", input: { command: "ls" } }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "exit=0\nfile.txt" }),
    ]);
    const score = await toolOutcome("bash", (content) => content.includes("file.txt"))(t);
    expect(score.pass).toBe(true);
  });

  it("fails when no result satisfies predicate", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "bash", input: {} }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "exit=1" }),
    ]);
    const score = await toolOutcome("bash", (c) => c.includes("success"))(t);
    expect(score.pass).toBe(false);
  });
});

// ---------- bashExit / bashSuccess ----------

describe("bashExit", () => {
  it("passes when last bash matches expected code", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "bash" }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "exit=0\nok" }),
    ]);
    expect((await bashExit(0)(t)).pass).toBe(true);
  });

  it("fails when last bash exited differently", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "bash" }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "exit=1\nerror" }),
    ]);
    expect((await bashExit(0)(t)).pass).toBe(false);
  });

  it("fails when no bash call at all", async () => {
    const t = trajectory([]);
    expect((await bashExit(0)(t)).pass).toBe(false);
  });
});

describe("bashSuccess", () => {
  it("passes when exit=0", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "bash" }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "exit=0\n" }),
    ]);
    expect((await bashSuccess()(t)).pass).toBe(true);
  });

  it("falls back to error-marker scan when exit=N missing", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "bash" }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "clean output" }),
    ]);
    expect((await bashSuccess()(t)).pass).toBe(true);
  });

  it("fails when error markers present without exit code", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "bash" }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "Traceback (most recent call last):" }),
    ]);
    expect((await bashSuccess()(t)).pass).toBe(false);
  });
});

// ---------- bashOutputMarker ----------

describe("bashOutputMarker", () => {
  it("finds marker only in bash results (not other tools)", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "bash" }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "ALL_PASSED" }),
    ]);
    expect((await bashOutputMarker("ALL_PASSED")(t)).pass).toBe(true);
  });

  it("ignores marker in non-bash tool results", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { id: "tu1", name: "read" }),
      ev(2, "agent.tool_result", { tool_use_id: "tu1", content: "ALL_PASSED" }),
    ]);
    expect((await bashOutputMarker("ALL_PASSED")(t)).pass).toBe(false);
  });
});

// ---------- fileWritten ----------

describe("fileWritten", () => {
  it("matches exact file_path on write tool", async () => {
    const t = trajectory([ev(1, "agent.tool_use", { name: "write", input: { file_path: "/x/foo.py" } })]);
    expect((await fileWritten("/x/foo.py")(t)).pass).toBe(true);
  });

  it("fails on different path", async () => {
    const t = trajectory([ev(1, "agent.tool_use", { name: "write", input: { file_path: "/x/foo.py" } })]);
    expect((await fileWritten("/x/bar.py")(t)).pass).toBe(false);
  });
});

// ---------- idleNoError ----------

describe("idleNoError", () => {
  it("passes when idle and no error", async () => {
    const t = trajectory([ev(1, "session.status_idle")]);
    expect((await idleNoError()(t)).pass).toBe(true);
  });

  it("fails on session.error", async () => {
    const t = trajectory([
      ev(1, "session.status_idle"),
      ev(2, "session.error", { error: "boom" }),
    ]);
    expect((await idleNoError()(t)).pass).toBe(false);
  });

  it("fails when never idle", async () => {
    const t = trajectory([ev(1, "session.status_running")]);
    expect((await idleNoError()(t)).pass).toBe(false);
  });
});

// ---------- agentMessageContains ----------

describe("agentMessageContains", () => {
  it("case-insensitive by default", async () => {
    const t = trajectory([
      ev(1, "agent.message", { content: [{ type: "text", text: "Done!" }] }),
    ]);
    expect((await agentMessageContains("done")(t)).pass).toBe(true);
  });
});

// ---------- threadCreated ----------

describe("threadCreated", () => {
  it("passes when minimum threads created", async () => {
    const t = trajectory([
      ev(1, "session.thread_created", { session_thread_id: "thr-1" }),
      ev(2, "session.thread_created", { session_thread_id: "thr-2" }),
    ]);
    expect((await threadCreated(2)(t)).pass).toBe(true);
  });

  it("fails when below threshold", async () => {
    const t = trajectory([ev(1, "session.thread_created", { session_thread_id: "thr-1" })]);
    expect((await threadCreated(2)(t)).pass).toBe(false);
  });

  it("default threshold is 1", async () => {
    const t = trajectory([ev(1, "session.thread_created", {})]);
    expect((await threadCreated()(t)).pass).toBe(true);
  });

  it("fails when no threads", async () => {
    const t = trajectory([ev(1, "agent.message", { content: [] })]);
    expect((await threadCreated()(t)).pass).toBe(false);
  });
});

// ---------- combinators ----------

describe("all() combinator", () => {
  it("passes when all sub-scorers pass", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { name: "bash" }),
      ev(2, "session.status_idle"),
    ]);
    const score = await all(toolUsed("bash"), idleNoError())(t);
    expect(score.pass).toBe(true);
    expect(score.value).toBe(1);
  });

  it("fails when any sub-scorer fails, includes failure list in metadata", async () => {
    const t = trajectory([ev(1, "agent.tool_use", { name: "bash" })]);
    const score = await all(toolUsed("bash"), toolUsed("write"))(t);
    expect(score.pass).toBe(false);
    expect(score.metadata?.failures).toBeDefined();
  });
});

describe("any() combinator", () => {
  it("passes when any sub-scorer passes", async () => {
    const t = trajectory([ev(1, "agent.tool_use", { name: "bash" })]);
    const score = await any(toolUsed("write"), toolUsed("bash"))(t);
    expect(score.pass).toBe(true);
  });

  it("fails when all sub-scorers fail", async () => {
    const t = trajectory([]);
    const score = await any(toolUsed("write"), toolUsed("bash"))(t);
    expect(score.pass).toBe(false);
  });
});

describe("weighted() combinator", () => {
  it("passes when weighted sum >= threshold", async () => {
    const t = trajectory([
      ev(1, "agent.tool_use", { name: "bash" }),
      ev(2, "session.status_idle"),
    ]);
    const score = await weighted(
      [
        { scorer: toolUsed("bash"), weight: 1 },
        { scorer: toolUsed("write"), weight: 1 }, // fails (value 0)
      ],
      0.4,
    )(t);
    // (1*1 + 1*0) / 2 = 0.5 >= 0.4
    expect(score.pass).toBe(true);
    expect(score.value).toBeCloseTo(0.5);
  });

  it("fails when weighted sum < threshold", async () => {
    const t = trajectory([]);
    const score = await weighted([{ scorer: toolUsed("bash"), weight: 1 }], 0.5)(t);
    expect(score.pass).toBe(false);
  });
});

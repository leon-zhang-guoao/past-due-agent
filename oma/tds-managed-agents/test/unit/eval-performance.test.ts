import { describe, expect, it } from "vitest";
import { projectTrialPerformance } from "../../packages/evals-runner/src/index";

describe("projectTrialPerformance", () => {
  it("aggregates only paired model, sandbox, and MCP event spans", () => {
    expect(projectTrialPerformance([
      { type: "span.model_request_start", ts: 0, data: { id: "m" } }, { type: "span.model_request_end", ts: 10, data: { id: "m" } },
      { type: "agent.tool_use", ts: 20, data: { id: "s", name: "bash" } }, { type: "agent.tool_result", ts: 50, data: { id: "s" } },
      { type: "agent.mcp_tool_use", ts: 60, data: { id: "x" } }, { type: "agent.mcp_tool_result", ts: 100, data: { id: "x" } },
    ])).toEqual({ model_ms: 10, model_requests: 1, sandbox_ms: 30, sandbox_operations: 1, mcp_ms: 40, mcp_calls: 1 });
  });

  it("accepts serialized session event timestamps and data", () => {
    expect(projectTrialPerformance([
      { type: "agent.mcp_tool_use", ts: "60", data: JSON.stringify({ id: "x" }) },
      { type: "agent.mcp_tool_result", ts: "100", data: JSON.stringify({ mcp_tool_use_id: "x" }) },
    ] as never)).toMatchObject({ mcp_ms: 40, mcp_calls: 1 });
  });
});

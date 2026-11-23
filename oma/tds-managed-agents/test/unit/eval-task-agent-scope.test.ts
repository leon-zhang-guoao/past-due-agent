import { describe, expect, it } from "vitest";
import { scopeAgentSnapshotForTask } from "@open-managed-agents/evals-runner";

describe("scopeAgentSnapshotForTask", () => {
  it("exposes only the Live MCP scenario's selected server and tools", () => {
    const scoped = scopeAgentSnapshotForTask({
      id: "agent-1", name: "Agent", mcp_servers: [
        { name: "catalog", type: "http", allowed_tools: ["lookup_item", "delete_item"] },
        { name: "billing", type: "http", allowed_tools: ["get_invoice"] },
      ],
    }, [{ server_name: "catalog", tool_name: "lookup_item" }]);
    expect(scoped.mcp_servers).toEqual([
      { name: "catalog", type: "http", allowed_tools: ["lookup_item"], denied_tools: undefined },
    ]);
  });

  it("removes a built-in tool only from the controlled Trial snapshot", () => {
    const scoped = scopeAgentSnapshotForTask({
      id: "agent-1", name: "Agent", tools: [{
        type: "agent_toolset_20260401",
        default_config: { enabled: true },
        configs: [{ name: "read", enabled: true }],
      }],
    }, undefined, ["bash"]);

    expect(scoped.tools?.[0]).toMatchObject({
      configs: expect.arrayContaining([{ name: "bash", enabled: false }, { name: "read", enabled: true }]),
    });
  });
});

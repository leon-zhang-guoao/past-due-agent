import { describe, expect, it } from "vitest";

import { selectMcpRemoteTools } from "../../apps/agent/src/harness/mcp-tool-policy";

describe("MCP remote tool policy", () => {
  it("keeps every discovered tool when no policy is configured", () => {
    const tools = {
      list_entities: { description: "List entities" },
      execute_eql: { description: "Run EQL" },
      execute_mutation: { description: "Mutate data" },
    };

    expect(selectMcpRemoteTools({}, tools)).toEqual(tools);
  });

  it("registers only explicitly allowed remote tools", () => {
    const tools = {
      list_entities: { description: "List entities" },
      execute_eql: { description: "Run EQL" },
      execute_mutation: { description: "Mutate data" },
    };

    expect(selectMcpRemoteTools({
      allowed_tools: ["list_entities", "execute_eql"],
    }, tools)).toEqual({
      list_entities: tools.list_entities,
      execute_eql: tools.execute_eql,
    });
  });

  it("lets deny rules override allow rules", () => {
    const tools = {
      execute_eql: { description: "Run EQL" },
      execute_mutation: { description: "Mutate data" },
    };

    expect(selectMcpRemoteTools({
      allowed_tools: ["execute_eql", "execute_mutation"],
      denied_tools: ["execute_mutation"],
    }, tools)).toEqual({
      execute_eql: tools.execute_eql,
    });
  });
});

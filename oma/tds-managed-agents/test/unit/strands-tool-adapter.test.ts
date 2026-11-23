// @ts-nocheck
import { describe, it, expect } from "vitest";
import { jsonSchema } from "ai";
import { buildTools } from "../../apps/agent/src/harness/tools";
import { TestSandbox } from "../../apps/agent/src/runtime/sandbox";
import { StrandsToolAdapter } from "../../apps/agent/src/harness/strands/tool-adapter";

function makeAgentConfig(toolNames: string[]) {
  return {
    id: "agent_strands_tool_test",
    name: "Strands Tool Test",
    model: "claude-sonnet-4-6",
    system: "test",
    tools: [{
      type: "agent_toolset_20260401",
      default_config: { enabled: false },
      configs: toolNames.map((name) => ({ name, enabled: true })),
    }],
    version: 1,
    created_at: new Date().toISOString(),
  };
}

describe("StrandsToolAdapter", () => {
  it("adapts the Phase 1 whitelist tool surface", async () => {
    const sandbox = new TestSandbox();
    const tools = await buildTools(makeAgentConfig(["bash", "read", "write", "edit", "glob", "grep"]), sandbox);

    const adapted = StrandsToolAdapter.adaptAll({ tools });
    expect(adapted.map((t) => t.name).sort()).toEqual(["bash", "edit", "glob", "grep", "read", "write"]);
    for (const tool of adapted) {
      expect(tool.toolSpec.name).toBe(tool.name);
      expect(tool.toolSpec.inputSchema).toBeDefined();
    }
  });

  it("wraps tool execution and returns a real Strands ToolResultBlock", async () => {
    const sandbox = new TestSandbox();
    const tools = await buildTools(makeAgentConfig(["write"]), sandbox);
    const [writeTool] = StrandsToolAdapter.adaptAll({ tools });

    const gen = writeTool.stream({
      toolUse: {
        name: "write",
        toolUseId: "tc_write",
        input: { file_path: "/workspace/demo.txt", content: "hello" },
      },
      invocationState: {},
      agent: {} as any,
    });
    const result = await gen.next();

    expect(result.done).toBe(true);
    expect(result.value.toJSON()).toEqual({
      toolResult: {
        toolUseId: "tc_write",
        status: "success",
        content: [{ text: "ok" }],
      },
    });
  });

  it("adapts executable platform tools beyond the original Phase 1 whitelist", async () => {
    const sandbox = new TestSandbox();
    const tools = await buildTools(makeAgentConfig(["bash", "web_fetch"]), sandbox, {
      toMarkdown: async () => ({ format: "markdown", data: "ok" }),
    } as any);

    const adapted = StrandsToolAdapter.adaptAll({ tools });
    expect(adapted.map((tool) => tool.name).sort()).toEqual(["bash", "web_fetch"]);
  });

  it("unwraps AI SDK MCP schemas before handing them to Strands", () => {
    const inputSchema = {
      type: "object",
      properties: {
        entity_type: { type: "string" },
      },
      required: ["entity_type"],
      additionalProperties: false,
    };
    const [adapted] = StrandsToolAdapter.adaptAll({
      tools: {
        mcp__open_atlas__list_entities: {
          description: "List Open Atlas entities",
          inputSchema: jsonSchema(inputSchema),
          execute: async () => ({ entities: [] }),
        },
      },
    });

    expect(adapted.toolSpec.inputSchema).toEqual(inputSchema);
    expect(adapted.toolSpec.inputSchema.type).toBe("object");
  });

  it("adapts a client custom tool without inventing an execute implementation", async () => {
    const tools = await buildTools({
      ...makeAgentConfig([]),
      tools: [{
        type: "custom",
        name: "request_credit_hold_approval",
        description: "Request an operator decision",
        input_schema: {
          type: "object",
          properties: { customer_id: { type: "string" } },
          required: ["customer_id"],
        },
      }],
    } as any, new TestSandbox());

    const adapted = StrandsToolAdapter.adaptAll({
      tools,
      customToolNames: new Set(["request_credit_hold_approval"]),
    });
    const custom = adapted.find((tool) => tool.name === "request_credit_hold_approval");
    expect(custom).toBeDefined();
    expect(custom?.toolSpec.inputSchema).toMatchObject({ type: "object" });
  });
});

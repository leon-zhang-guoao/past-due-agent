import { describe, expect, it } from "vitest";
import { toMcpModelToolName } from "./mcp-tool-policy.js";

describe("toMcpModelToolName", () => {
  it("turns user-controlled MCP names into Gemini-safe function names", () => {
    const name = toMcpModelToolName("Pathom Dev", "query/data (preview)");
    expect(name).toBe("mcp__Pathom_Dev__query_data_preview");
    expect(name).toMatch(/^[a-zA-Z_][a-zA-Z0-9_.:-]{0,127}$/);
  });

  it("keeps long and non-ASCII names within Gemini's 128-character limit", () => {
    const name = toMcpModelToolName("中文服务", "x".repeat(200));
    expect(name).toBe("mcp__tool__" + "x".repeat(56));
    expect(name.length).toBeLessThanOrEqual(128);
  });
});

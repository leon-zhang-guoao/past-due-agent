import { describe, expect, it } from "vitest";

import {
  getMcpToolAccessMode,
  getMcpToolNames,
  setMcpAllowedToolSelected,
  setMcpToolAccessMode,
  setMcpToolSelected,
} from "./mcp-tool-access";

const server = { name: "atlas", type: "http", url: "http://atlas/mcp" };

describe("MCP tool access policy", () => {
  it("maps the three UI modes to the Agent API wire format", () => {
    expect(getMcpToolAccessMode(server)).toBe("all");
    expect(setMcpToolAccessMode(server, "allow")).toEqual({
      ...server,
      allowed_tools: [],
    });
    expect(setMcpToolAccessMode(server, "deny")).toEqual({
      ...server,
      denied_tools: [],
    });
  });

  it("starts with an empty selection when switching between opposite policies", () => {
    expect(
      setMcpToolAccessMode(
        { ...server, denied_tools: ["execute_mutation"] },
        "allow",
      ),
    ).toEqual({ ...server, allowed_tools: [] });

    expect(
      setMcpToolAccessMode(
        { ...server, allowed_tools: ["execute_eql"] },
        "deny",
      ),
    ).toEqual({ ...server, denied_tools: [] });
  });

  it("shows effective allowlist names when deny overrides an allowed name", () => {
    const configured = {
      ...server,
      allowed_tools: ["execute_eql", "execute_mutation"],
      denied_tools: ["execute_mutation"],
    };

    expect(getMcpToolAccessMode(configured)).toBe("allow");
    expect(getMcpToolNames(configured)).toEqual(["execute_eql"]);
  });

  it("updates selected tools without discarding a deny override", () => {
    const allowed = setMcpToolSelected(
      { ...server, denied_tools: ["execute_mutation"] },
      "allow",
      "execute_eql",
      true,
    );
    expect(allowed).toEqual({
      ...server,
      allowed_tools: ["execute_eql"],
      denied_tools: ["execute_mutation"],
    });

    expect(setMcpToolSelected(allowed, "allow", "execute_eql", false)).toEqual({
      ...server,
      allowed_tools: [],
      denied_tools: ["execute_mutation"],
    });
  });

  it("only removes a deny override when the user explicitly allows that tool", () => {
    const configured = {
      ...server,
      allowed_tools: ["execute_eql", "execute_mutation"],
      denied_tools: ["execute_mutation"],
    };

    expect(setMcpAllowedToolSelected(configured, "execute_mutation", true)).toEqual({
      ...server,
      allowed_tools: ["execute_eql", "execute_mutation"],
      denied_tools: [],
    });
  });
});

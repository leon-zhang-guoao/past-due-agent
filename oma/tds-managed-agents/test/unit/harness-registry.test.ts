import { describe, expect, it } from "vitest";
import {
  findHarnessManifest,
  validateHarnessAgentConfiguration,
} from "../../packages/shared/src/harness-registry";

describe("harness registry", () => {
  it("publishes the DeepAgents advanced beta tool contract", () => {
    const manifest = findHarnessManifest("deepagents");

    expect(manifest).toEqual(expect.objectContaining({
      id: "deepagents",
      version: "advanced-beta",
      status: "beta",
    }));
    expect(manifest?.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "write_todos", configurable: true, default_enabled: true }),
      expect.objectContaining({ key: "task", configurable: true, default_enabled: true }),
      expect.objectContaining({ key: "native_skills", configurable: true, default_enabled: true }),
    ]));
    expect(manifest?.tools).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "materialize_skill_assets" }),
    ]));
    expect(manifest?.compatibility?.conflicts).not.toContain("OMA callable agents");
    expect(manifest?.capabilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "supplemental_tools", support: "full" }),
    ]));
  });

  it("accepts executable OMA tool configurations for DeepAgents advanced beta", () => {
    expect(validateHarnessAgentConfiguration({
      harness: "deepagents",
      mcp_servers: [{
        name: "metabase",
        type: "http",
        url: "https://example.com/mcp",
      }],
      tools: [{
        type: "agent_toolset_20260401",
        default_config: { enabled: false },
        configs: [
          { name: "bash", enabled: true },
          { name: "read", enabled: true },
          { name: "web_search", enabled: false },
        ],
      }],
    })).toBeUndefined();

    expect(validateHarnessAgentConfiguration({
      harness: "deepagents",
      tools: [{
        type: "agent_toolset_20260401",
        default_config: { enabled: true },
      }],
    })).toBeUndefined();

    expect(validateHarnessAgentConfiguration({
      harness: "deepagents",
      tools: [{
        type: "agent_toolset_20260401",
        default_config: { enabled: false },
        configs: [{ name: "web_search", enabled: true }],
      }],
    })).toBeUndefined();
  });

  it("accepts deepagents MCP toolset entries", () => {
    expect(validateHarnessAgentConfiguration({
      harness: "deepagents",
      tools: [{
        type: "mcp_toolset",
        mcp_server_name: "metabase",
        default_config: { permission_policy: { type: "always_allow" } },
      }],
    })).toBeUndefined();
  });

  it("publishes and enforces confirmation compatibility before a session starts", () => {
    expect(findHarnessManifest("deepagents")?.compatibility?.conflicts).not.toContain("MCP tools");
    expect(findHarnessManifest("strands")?.capabilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "tool_confirmation", support: "full" }),
    ]));
    expect(findHarnessManifest("deepagents")?.capabilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "tool_confirmation", support: "full" }),
    ]));

    const alwaysAskBuiltin = [{
      type: "agent_toolset_20260401",
      default_config: { enabled: false },
      configs: [{
        name: "bash",
        enabled: true,
        permission_policy: { type: "always_ask" },
      }],
    }];

    expect(validateHarnessAgentConfiguration({
      harness: "strands",
      tools: alwaysAskBuiltin,
    })).toBeUndefined();
    expect(validateHarnessAgentConfiguration({
      harness: "deepagents",
      tools: alwaysAskBuiltin,
    })).toBeUndefined();
    expect(validateHarnessAgentConfiguration({
      harness: "default",
      tools: alwaysAskBuiltin,
    })).toBeUndefined();
  });

  it("accepts callable agents alongside the native task tool", () => {
    expect(validateHarnessAgentConfiguration({
      harness: "deepagents",
      callable_agents: [{ type: "agent", id: "agent_child" }],
    })).toBeUndefined();
    expect(validateHarnessAgentConfiguration({
      harness: "deepagents",
      enable_general_subagent: true,
    })).toContain("general_subagent");
  });
});

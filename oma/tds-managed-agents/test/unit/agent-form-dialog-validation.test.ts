// @ts-nocheck
import { describe, expect, it } from "vitest";
import { validateAgentSubmission } from "../../apps/console/src/pages/agents/agent-form-utils";

describe("validateAgentSubmission", () => {
  it("allows deepagents agents with MCP servers", () => {
    const error = validateAgentSubmission({
      harness: "deepagents",
      runtimeId: "",
      callableAgents: [],
    });

    expect(error).toBeNull();
  });

  it("still blocks deepagents callable agents", () => {
    const error = validateAgentSubmission({
      harness: "deepagents",
      runtimeId: "",
      callableAgents: [{ type: "agent", id: "agent-1", version: 1 }],
    });

    expect(error).toMatch(/does not support OMA callable agents yet/);
  });

  it("still blocks acp-proxy without a runtime", () => {
    const error = validateAgentSubmission({
      harness: "acp-proxy",
      runtimeId: "",
      callableAgents: [],
    });

    expect(error).toMatch(/need a local runtime/);
  });
});

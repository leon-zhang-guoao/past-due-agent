import { describe, expect, it } from "vitest";
import { builtinScenarioTemplateForCases } from "@open-managed-agents/evals-runner";

describe("DeepAgents Delegation E2E scenario template", () => {
  it("selects the cross-scenario v3 template without dropping the legacy template", () => {
    expect(builtinScenarioTemplateForCases([
      { id: "deepagents-delegation-supplier-cutover" },
      { id: "deepagents-delegation-incident-remediation" },
      { id: "deepagents-delegation-parallel-review" },
      { id: "deepagents-delegation-retry-after-controlled-timeout" },
      { id: "deepagents-delegation-multiturn-continuation" },
    ])).toMatchObject({
      id: "builtin.deepagents-delegation-e2e",
      version: 3,
      agent: { harness: "deepagents" },
      fixtures: [
        { id: "builtin.deepagents-supplier-cutover-brief", ownership: "scenario_owned" },
        { id: "builtin.deepagents-fulfillment-incident-pack", ownership: "scenario_owned" },
      ],
    });

    expect(builtinScenarioTemplateForCases([
      { id: "deepagents-delegation-data-quality" },
      { id: "deepagents-delegation-policy" },
      { id: "deepagents-delegation-risk" },
    ])).toMatchObject({ version: 1 });
  });

  it("selects the event-sourced Todo and HITL template with an always_ask bash policy", () => {
    expect(builtinScenarioTemplateForCases([
      { id: "deepagents-todos-cross-turn" },
      { id: "deepagents-hitl-allow" },
      { id: "deepagents-hitl-deny" },
      { id: "deepagents-todos-through-hitl" },
    ])).toMatchObject({
      id: "builtin.deepagents-event-sourced-state-e2e",
      version: 3,
      agent: {
        harness: "deepagents",
        tools: [expect.objectContaining({
          configs: [expect.objectContaining({
            name: "bash",
            permission_policy: { type: "always_ask" },
          })],
        })],
      },
    });
  });
});

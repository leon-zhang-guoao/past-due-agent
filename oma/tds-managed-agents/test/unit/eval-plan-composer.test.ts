import { describe, expect, it } from "vitest";
import { composeEvaluationPlan } from "../../packages/evals-runner/src/index";

describe("composeEvaluationPlan", () => {
  it("adds target-aware skills and controlled MCP coverage, while reporting missing business fixtures", () => {
    const plan = composeEvaluationPlan({ intent: "regression", skills: 1, mcpServers: 1 });
    expect(plan.cases.map((item) => item.id)).toEqual(expect.arrayContaining(["lifecycle-response", "tool-chain-proof", "skill-runtime-discovery", "mcp-policy-controlled", "mcp-recovery"]));
    expect(plan.coverage).toEqual(expect.arrayContaining([
      expect.objectContaining({ capability: "skills", status: "missing_test_fixture" }),
      expect.objectContaining({ capability: "mcp_business_workflow", status: "missing_test_fixture" }),
    ]));
    expect(plan.cases.some((item) => item.difficulty === "moderate")).toBe(true);
    expect(plan.cases.some((item) => item.difficulty === "complex" && item.fixture === "none")).toBe(true);
  });
});

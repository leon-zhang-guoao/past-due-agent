import { describe, expect, it } from "vitest";
import { experimentalFeatureForPath } from "../src/lib/experimental-features.js";

describe("experimentalFeatureForPath", () => {
  it.each([
    ["/v1/workflow-runs/catalog", "workflow_catalog"],
    ["/workflow-runs/catalog", "workflow_catalog"],
    ["/v1/workflow-runs", "workflow_runs"],
    ["/v1/workflow-runs/run_123", "workflow_runs"],
    ["/v1/evaluation-plans", "evaluation_plans"],
    ["/v1/evaluation-plans/plan_123/revisions", "evaluation_plans"],
    ["/v1/evals", "eval_runs"],
    ["/v1/evals/eval_123", "eval_runs"],
  ])("requires %s for %s", (path, feature) => {
    expect(experimentalFeatureForPath(path)).toBe(feature);
  });

  it("does not gate ordinary resources", () => {
    expect(experimentalFeatureForPath("/v1/agents")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import {
  ASK_OMA_READ_CAPABILITY,
  planAskOmaReadExecution,
  resolveAskOmaReadIntent,
} from "../src/lib/ask-oma-read-policy.js";

describe("Ask OMA read policy", () => {
  it("keeps explain, diagnose, evaluate, compare, and inspect within the built-in read capability", () => {
    expect(ASK_OMA_READ_CAPABILITY.id).toBe("ask_oma.read");
    expect(resolveAskOmaReadIntent("diagnose")).toMatchObject({
      id: "diagnose",
      capability: "ask_oma.read",
    });
    expect(resolveAskOmaReadIntent("unknown")).toBeNull();
  });

  it("keeps a single-resource diagnostic on the direct Ask OMA path", () => {
    expect(planAskOmaReadExecution({
      intent: "diagnose",
      resourceCount: 1,
      attachmentCount: 0,
      requiresFileExtraction: false,
      mayWaitForUser: false,
      allowsParallelWork: false,
      estimatedToolCalls: 3,
    })).toEqual({ mode: "direct_session" });
  });

  it("routes multi-run comparisons and file extraction through Temporal", () => {
    expect(planAskOmaReadExecution({
      intent: "compare",
      resourceCount: 2,
      attachmentCount: 0,
      requiresFileExtraction: false,
      mayWaitForUser: false,
      allowsParallelWork: true,
      estimatedToolCalls: 6,
    })).toEqual({
      mode: "temporal_workflow",
      workflowType: "askOmaReadWorkflowV1",
    });

    expect(planAskOmaReadExecution({
      intent: "inspect",
      resourceCount: 1,
      attachmentCount: 1,
      requiresFileExtraction: true,
      mayWaitForUser: false,
      allowsParallelWork: false,
      estimatedToolCalls: 2,
    })).toEqual({
      mode: "temporal_workflow",
      workflowType: "askOmaReadWorkflowV1",
    });
  });
});

import { describe, expect, it } from "vitest";
import { preserveAlwaysAskExecuteForHarness } from "../../apps/main-node/src/lib/harness-tool-policy";

describe("preserveAlwaysAskExecuteForHarness", () => {
  it("keeps executable always_ask tools for DeepAgents native interrupts", () => {
    expect(preserveAlwaysAskExecuteForHarness("deepagents")).toBe(true);
  });
});

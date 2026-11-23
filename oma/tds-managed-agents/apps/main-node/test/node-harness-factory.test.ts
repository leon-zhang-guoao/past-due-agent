import { describe, expect, it } from "vitest";
import { DefaultHarness } from "@open-managed-agents/agent/harness/default-loop";
import { DeepAgentsHarness } from "@open-managed-agents/agent/harness/deepagents-loop";
import { StrandsHarness } from "@open-managed-agents/agent/harness/strands-loop";
import { buildNodeHarness } from "../src/lib/node-harness-factory";

describe("buildNodeHarness", () => {
  it.each([
    [undefined, DefaultHarness],
    ["default", DefaultHarness],
    ["deepagents", DeepAgentsHarness],
    ["strands", StrandsHarness],
  ])("builds the %s harness in the main-node execution plane", (name, expected) => {
    const harness = buildNodeHarness({ harness: name } as never);
    expect(harness).toBeInstanceOf(expected);
  });

  it("rejects harnesses that require another runtime", () => {
    expect(() => buildNodeHarness({ harness: "acp-proxy" } as never)).toThrow(
      'Harness "acp-proxy" is not supported by main-node.',
    );
  });
});

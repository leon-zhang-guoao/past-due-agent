import type { AgentConfig } from "@open-managed-agents/shared";
import type { HarnessInterface } from "@open-managed-agents/agent/harness/interface";
import { DefaultHarness } from "@open-managed-agents/agent/harness/default-loop";
import { DeepAgentsHarness } from "@open-managed-agents/agent/harness/deepagents-loop";
import { StrandsHarness } from "@open-managed-agents/agent/harness/strands-loop";

export function buildNodeHarness(agent: Pick<AgentConfig, "harness">): HarnessInterface {
  const harnessName = agent.harness || "default";
  switch (harnessName) {
    case "default":
      return new DefaultHarness({ budgetModelRequests: true });
    case "deepagents":
      return new DeepAgentsHarness();
    case "strands": {
      const firstOutputMs = Number(process.env.OMA_STRANDS_FIRST_OUTPUT_TIMEOUT_MS);
      return new StrandsHarness({
        // Reserve about a minute for backoff and retry at the largest threshold.
        firstModelOutputTimeoutMs: Number.isInteger(firstOutputMs) && firstOutputMs >= 30_000 && firstOutputMs <= 240_000
          ? firstOutputMs
          : undefined,
      });
    }
    default:
      throw new Error(`Harness "${harnessName}" is not supported by main-node.`);
  }
}

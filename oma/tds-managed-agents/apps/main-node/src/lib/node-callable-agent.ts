import type { AgentConfig } from "@open-managed-agents/shared";
import type { CallableAgentHandoff } from "@open-managed-agents/agent-packages";

type AgentLookupInput = { tenantId: string; agentId: string };
export type CallableAgentLookup = {
  get(input: AgentLookupInput): Promise<AgentConfig | null>;
  getVersion?(input: AgentLookupInput & { version: number }): Promise<{ snapshot: AgentConfig } | null>;
};

export async function resolveNodeCallableAgent(
  agents: CallableAgentLookup,
  tenantId: string,
  agentId: string,
  version?: number,
): Promise<AgentConfig | null> {
  const current = await agents.get({ tenantId, agentId });
  if (!current || (version !== undefined && current.archived_at)) return null;
  if (version === undefined || current.version === version) return current;
  return (await agents.getVersion?.({ tenantId, agentId, version }))?.snapshot ?? null;
}

/** Harnesses using the Node delegation tool without native nested delegation. */
export function supportsBuilderHandoff(agent: Pick<AgentConfig, "harness" | "runtime_binding">): boolean {
  return !agent.runtime_binding && [undefined, "default", "strands"].includes(agent.harness);
}

export function builderHandoffs(agent: AgentConfig): CallableAgentHandoff[] {
  const packageMetadata = agent.metadata?.agent_package as { callable_agent_versions?: CallableAgentHandoff[] } | undefined;
  const handoffs = packageMetadata?.callable_agent_versions;
  if (!Array.isArray(handoffs)) return [];
  return handoffs.filter((handoff) => handoff && agent.callable_agents?.some((binding) =>
    binding.id === handoff.agent_id && binding.version === handoff.version,
  ));
}

export function nodeCallableAgentVersion(agent: AgentConfig, agentId: string): number | undefined {
  return builderHandoffs(agent).find((handoff) => handoff.agent_id === agentId)?.version;
}

export function builderHandoffInstructions(agent: AgentConfig): Array<{ source: string; text: string }> {
  return builderHandoffs(agent).map((handoff) => ({ source: "callable_agent_handoff", text: [
    `Callable Agent v${handoff.version} via call_agent_${handoff.agent_id.replace(/[^a-zA-Z0-9_]/g, "_")}.`,
    `Role: ${handoff.role}`,
    `Call when: ${handoff.trigger}`,
    `Send only this input: ${handoff.input}`,
    `Expected output: ${handoff.expected_output}`,
    `On failure: ${handoff.on_failure}`,
    "When you respond, summarize the callable Agent's contribution and identify any incomplete or failed handoffs.",
  ].join("\n") }));
}

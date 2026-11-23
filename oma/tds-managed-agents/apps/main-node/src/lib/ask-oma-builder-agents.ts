import type { AskOmaBuilderAgentRecommendation } from "@open-managed-agents/api-types";
import type { AgentRow, AgentService } from "@open-managed-agents/agents-store";
import type { AuthActor } from "@open-managed-agents/auth";
import type { NodeResourceAccess } from "./resource-access.js";
import { supportsBuilderHandoff } from "./node-callable-agent.js";
import { paperlessMcpConnectionId } from "./paperless-mcp.js";

type AvailableAgent = Pick<AskOmaBuilderAgentRecommendation, "agent_id" | "name" | "version" | "prerequisites"> & {
  description: string;
  eligible_as_callable: boolean;
};

export async function listAskOmaBuilderAvailableAgents(input: {
  tenantId: string;
  actor: Pick<AuthActor, "type" | "id">;
  agents: Pick<AgentService, "list">;
  access: NodeResourceAccess;
}): Promise<AgentRow[]> {
  const { tenantId, actor, agents, access } = input;
  const permittedIds = await access.permittedIds(tenantId, actor, "use", "agent");
  const active = await agents.list({ tenantId, includeArchived: false, permittedIds });
  return active.filter((agent) => !agent.metadata?.internal && !agent.metadata?.restricted_package_test);
}

const MAX_CATALOG_AGENTS = 80;
const words = new Intl.Segmenter(undefined, { granularity: "word" });

export function builderAgentCatalog(agents: AgentRow[], message: string): AvailableAgent[] {
  const terms = new Set([...words.segment(message.toLowerCase())]
    .filter((word) => word.isWordLike && word.segment.length > 1)
    .map((word) => word.segment));
  return agents.map((agent) => {
    const catalogEntry: AvailableAgent = {
      agent_id: agent.id,
      name: agent.name,
      version: agent.version,
      description: agent.description?.slice(0, 500) ?? "",
      eligible_as_callable: supportsBuilderHandoff(agent) && !agent.callable_agents?.length && !agent.enable_general_subagent,
      prerequisites: [agent.runtime_binding
        ? "Use the configured local runtime."
        : "Select an eligible Environment in New Session."],
    };
    if (agent.mcp_servers?.some((server) => server.url && !server.authorization_token && !paperlessMcpConnectionId(server.url))) {
      catalogEntry.prerequisites.push("Review credential Vault coverage for the Agent's connections.");
    }
    const metadata = `${catalogEntry.name} ${catalogEntry.description}`.toLowerCase();
    const score = [...terms].filter((term) => metadata.includes(term)).length;
    return { catalogEntry, score };
  }).sort((left, right) => right.score - left.score)
    .slice(0, MAX_CATALOG_AGENTS)
    .map(({ catalogEntry }) => catalogEntry);
}

function recommendationNotes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.flatMap((note) => typeof note === "string" && note.trim()
    ? [note.trim().slice(0, 300)] : []))].slice(0, 5);
}

function normalizeHandoff(value: unknown): AskOmaBuilderAgentRecommendation["handoff"] {
  if (!value || typeof value !== "object") return undefined;
  const fields = value as Record<string, unknown>;
  const role = boundedHandoffField(fields.role);
  const trigger = boundedHandoffField(fields.trigger);
  const input = boundedHandoffField(fields.input);
  const expected_output = boundedHandoffField(fields.expected_output);
  const on_failure = boundedHandoffField(fields.on_failure);
  if (role && trigger && input && expected_output && on_failure) {
    return { role, trigger, input, expected_output, on_failure };
  }
  return undefined;
}

function boundedHandoffField(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 2000) : "";
}

/** Only the current turn's catalog can supply Agent identity and prerequisites. */
export function normalizeAgentRecommendations(value: unknown, availableAgents: AvailableAgent[]): AskOmaBuilderAgentRecommendation[] {
  if (!Array.isArray(value)) return [];
  const catalog = new Map(availableAgents.map((agent) => [agent.agent_id, agent]));
  const recommendations: AskOmaBuilderAgentRecommendation[] = [];
  for (const suggestion of value) {
    if (!suggestion || typeof suggestion !== "object" || Array.isArray(suggestion)) continue;
    const { agent_id, reason, gaps, conditions_to_confirm, handoff } = suggestion as Record<string, unknown>;
    if (typeof agent_id !== "string" || typeof reason !== "string" || !reason.trim()) continue;
    const candidate = catalog.get(agent_id);
    if (!candidate) continue;
    catalog.delete(agent_id);
    const { name, version, prerequisites } = candidate;
    const proposal = candidate.eligible_as_callable ? normalizeHandoff(handoff) : undefined;
    recommendations.push({
      agent_id, name, version, prerequisites,
      reason: reason.trim().slice(0, 500),
      gaps: recommendationNotes(gaps),
      conditions_to_confirm: recommendationNotes(conditions_to_confirm),
      ...(proposal ? { handoff: proposal } : {}),
    });
    if (recommendations.length === 6) break;
  }
  return recommendations;
}

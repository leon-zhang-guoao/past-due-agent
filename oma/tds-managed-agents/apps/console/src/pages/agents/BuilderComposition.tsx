import type { AskOmaBuilderAgentRecommendation } from "@open-managed-agents/api-types";
import { Button } from "@/components/ui/button";
import { useApiQuery } from "../../lib/useApiQuery";
import type { AgentRecord } from "../../types/agent";

type HandoffDetails = NonNullable<AskOmaBuilderAgentRecommendation["handoff"]>;
export type CallableHandoff = HandoffDetails & { agent_id: string; version: number };

const handoffFields: Array<{ key: keyof HandoffDetails; label: string }> = [
  { key: "role", label: "Role" },
  { key: "trigger", label: "When to delegate" },
  { key: "input", label: "Input to share" },
  { key: "expected_output", label: "Expected output" },
  { key: "on_failure", label: "If the handoff fails" },
];

export function publishedHandoffs(agent: AgentRecord): CallableHandoff[] | undefined {
  const metadata = agent.metadata?.agent_package as { callable_agent_versions?: CallableHandoff[] } | undefined;
  const handoffs = metadata?.callable_agent_versions;
  if (!Array.isArray(handoffs)) return undefined;
  const roster = agent.callable_agents ?? agent.multiagent?.agents ?? [];
  const matching = handoffs.filter((handoff) => handoff && roster.some((binding) =>
    binding.id === handoff.agent_id && binding.version === handoff.version,
  ));
  // An advanced edit may replace the roster. Only reopen the handoff editor
  // with a plan that still describes the complete published roster.
  return matching.length === roster.length ? matching : undefined;
}

export function BuilderComposition({
  coordinatorName, coordinatorId, agents, suggestions, value, existingRoster, onChange, inputClass,
}: {
  coordinatorName: string;
  coordinatorId?: string | null;
  agents: AgentRecord[];
  suggestions: AskOmaBuilderAgentRecommendation[];
  value: CallableHandoff[];
  existingRoster?: ReadonlyArray<{ id: string }>;
  onChange: (value: CallableHandoff[]) => void;
  inputClass: string;
}) {
  const usedIds = new Set(value.map((handoff) => handoff.agent_id));
  const eligible = agents.filter((agent) => agent.id !== coordinatorId && !agent.archived_at && !agent.metadata?.internal && !agent.metadata?.restricted_package_test);
  const proposals = suggestions.filter((agent) => agent.handoff && agent.agent_id !== coordinatorId && !usedIds.has(agent.agent_id));

  if (existingRoster?.length) return <details open className="rounded-xl border border-border bg-bg p-4">
    <summary className="cursor-pointer font-semibold text-fg">Callable Agents</summary>
    <p className="mt-2 text-sm text-fg-muted">This Agent has existing callable bindings that are preserved when you save other changes.</p>
    <ul className="mt-2 list-inside list-disc text-sm text-fg">
      {existingRoster.map(({ id }) => <li key={id}>{agents.find((agent) => agent.id === id)?.name ?? id}</li>)}
    </ul>
    <p className="mt-2 text-sm text-fg-muted">To replace these bindings, confirm below and select the published versions for the new handoffs. Saving with no handoffs removes the existing bindings.</p>
    <Button className="mt-3" type="button" size="sm" variant="outline" onClick={() => onChange([])}>Replace existing callable Agents</Button>
  </details>;

  return <details open={value.length > 0 || proposals.length > 0 || undefined} className="rounded-xl border border-border bg-bg p-4">
    <summary className="cursor-pointer font-semibold text-fg">Callable Agents</summary>
    <p className="mt-2 text-sm text-fg-muted">{coordinatorName.trim() || "The coordinator"} decides when to delegate and summarizes the results. Each handoff uses one published Agent version.</p>
    {proposals.map((agent) => agent.handoff && <div key={agent.agent_id} className="mt-3 rounded-lg border border-border p-3 text-sm">
      <p className="font-medium text-fg">{agent.name} · v{agent.version}</p>
      <dl className="mt-2 grid gap-1 text-xs text-fg-muted">
        {handoffFields.map(({ key, label }) => <div key={key}><dt className="inline font-medium text-fg">{label} </dt><dd className="inline">{agent.handoff?.[key]}</dd></div>)}
      </dl>
      <Button className="mt-3" size="sm" variant="outline" type="button" onClick={() => {
        if (agent.handoff) onChange([...value, { ...agent.handoff, agent_id: agent.agent_id, version: agent.version }]);
      }}>Use handoff to {agent.name}</Button>
    </div>)}
    {value.map((handoff, index) => {
      const agent = eligible.find((item) => item.id === handoff.agent_id);
      const name = agent?.name ?? suggestions.find((item) => item.agent_id === handoff.agent_id)?.name ?? handoff.agent_id;
      return <fieldset key={handoff.agent_id} className="mt-3 min-w-0 space-y-2 rounded-lg border border-border p-3">
        <legend className="px-1 text-sm font-medium text-fg">{name} · v{handoff.version}</legend>
        <HandoffVersion
          agentId={handoff.agent_id} currentVersion={agent?.version} selectedVersion={handoff.version}
          inputClass={inputClass}
          onChange={(version) => onChange(value.map((item, i) => i === index ? { ...item, version } : item))}
        />
        {handoffFields.map(({ key, label }) => <label key={key} className="block text-xs font-medium text-fg-muted">{label}
          <textarea rows={2} value={handoff[key]} maxLength={2000} className={`${inputClass} mt-1 resize-y`}
            onChange={(event) => onChange(value.map((item, i) => i === index ? { ...item, [key]: event.target.value } : item))} />
        </label>)}
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange(value.filter((_, i) => i !== index))}>Remove {name}</Button>
      </fieldset>;
    })}
    {eligible.some((agent) => !usedIds.has(agent.id)) && <label className="mt-3 block text-xs font-medium text-fg-muted">Add callable Agent
      <select value="" className={`${inputClass} mt-1`} onChange={(event) => {
        const agent = eligible.find((item) => item.id === event.target.value);
        if (agent) onChange([...value, {
          agent_id: agent.id, version: agent.version, role: "", trigger: "", input: "", expected_output: "", on_failure: "",
        }]);
      }}>
        <option value="">Select a published Agent</option>
        {eligible.filter((agent) => !usedIds.has(agent.id)).map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
      </select>
    </label>}
  </details>;
}

function HandoffVersion({ agentId, currentVersion, selectedVersion, inputClass, onChange }: {
  agentId: string; currentVersion?: number; selectedVersion: number; inputClass: string; onChange: (version: number) => void;
}) {
  const path = `/v1/agents/${encodeURIComponent(agentId)}`;
  const { data: current } = useApiQuery<Pick<AgentRecord, "version">>(path, undefined, { enabled: currentVersion === undefined });
  const { data: history } = useApiQuery<{ data: Array<Pick<AgentRecord, "version">> }>(`${path}/versions`);
  const versions = [...new Set([selectedVersion, currentVersion ?? current?.version, ...(history?.data ?? []).map((agent) => agent.version)])]
    .filter((version): version is number => version !== undefined)
    .sort((a, b) => b - a);
  return <label className="block text-xs font-medium text-fg-muted">Callable Agent version
    <select value={selectedVersion} className={`${inputClass} mt-1`} onChange={(event) => onChange(Number(event.target.value))}>
      {versions.map((version) => <option value={version} key={version}>v{version}</option>)}
    </select>
  </label>;
}

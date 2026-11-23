import { useEffect, useRef } from "react";
import { useApiQuery } from "../../lib/useApiQuery";

export interface VersionedAgent {
  id: string;
  name: string;
  version: number;
  created_at?: string;
  skills?: Array<{ skill_id: string; version?: string }>;
  runtime_binding?: { runtime_id: string; acp_agent_id: string };
  _oma?: { harness?: string; runtime_binding?: { runtime_id: string; acp_agent_id: string } };
}

export function AgentVersionSelector({ agentId, version, locked, onSelect }: {
  agentId: string;
  version?: number;
  locked?: boolean;
  onSelect: (agent: VersionedAgent) => void;
}) {
  const { data: current } = useApiQuery<VersionedAgent>(`/v1/agents/${encodeURIComponent(agentId)}`);
  const { data: history } = useApiQuery<{ data: VersionedAgent[] }>(`/v1/agents/${encodeURIComponent(agentId)}/versions`);
  const knownVersions = useRef(new Map<number, VersionedAgent>());
  const byVersion = knownVersions.current;
  for (const agent of history?.data ?? []) byVersion.set(agent.version, agent);
  if (current) byVersion.set(current.version, current);
  const selected = version === undefined ? current : byVersion.get(version);
  useEffect(() => {
    if (selected) onSelect(selected);
  }, [selected, onSelect]);
  return <div className="space-y-1">
    <label className="block text-sm text-fg-muted">Agent version
      <select aria-label="Agent version" className="input mt-1 w-full" value={version ?? current?.version ?? ""} disabled={!current || locked} onChange={(event) => {
        const agent = byVersion.get(Number(event.target.value));
        if (agent) onSelect(agent);
      }}>
        {!current && <option value="">Loading versions…</option>}
        {[...byVersion.values()].sort((a, b) => b.version - a.version).map((agent) => <option key={agent.version} value={agent.version}>v{agent.version}{agent.version === current?.version ? " (latest)" : ""}</option>)}
      </select>
    </label>
    {selected?.skills?.length ? <p className="text-xs text-fg-muted">Skills: {selected.skills.map((skill) => `${skill.skill_id} · ${skill.version ?? "unversioned"}`).join(", ")}</p> : null}
    {selected?.skills?.some((skill) => !skill.version || skill.version === "latest") && <p className="text-xs text-fg-muted">This legacy Agent version has unpinned skills. Publish concrete Skill bindings before creating a session.</p>}
    <p className="text-xs text-fg-muted">This configuration is fixed for the new session.</p>
  </div>;
}

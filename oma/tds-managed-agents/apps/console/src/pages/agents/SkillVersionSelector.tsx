import { useApiQuery } from "../../lib/useApiQuery";
import { useEffect } from "react";

export function SkillVersionSelector({ skillId, skillName, version, onChange }: {
  skillId: string;
  skillName?: string;
  version?: string;
  onChange: (version: string) => void;
}) {
  const { data: meta } = useApiQuery<{ latest_version: string }>(`/v1/skills/${encodeURIComponent(skillId)}`);
  const { data: versions } = useApiQuery<{ data: Array<{ version: string; created_at: string }> }>(`/v1/skills/${encodeURIComponent(skillId)}/versions`);
  const concrete = version && version !== "latest" ? version : "";
  const latest = meta?.latest_version;
  useEffect(() => {
    if (version === undefined && latest) onChange(latest);
  }, [version, latest, onChange]);
  return <div className="space-y-1 rounded-md border border-border p-3">
    <label className="block text-xs text-fg-muted">
      Version for {skillName ?? skillId}
      <select aria-label={`Version for ${skillId}`} className="mt-1 h-10 w-full rounded-md border border-border-strong bg-bg-surface px-3 text-sm text-fg shadow-sm outline-none transition-colors hover:border-brand/60 focus:border-brand focus:ring-2 focus:ring-brand/20" value={concrete} onChange={(event) => onChange(event.target.value)}>
        {!concrete && <option value="">Choose a concrete version</option>}
        {concrete && !versions?.data.some((item) => item.version === concrete) && <option value={concrete}>{concrete}</option>}
        {versions?.data.map((item) => <option key={item.version} value={item.version}>{item.version}{item.version === latest ? " (latest)" : ""}</option>)}
      </select>
    </label>
    {!concrete && <p className="text-xs text-fg-muted">{version === "latest" ? "This legacy binding has no fixed version. " : ""}Choose a version before publishing. Existing sessions keep their configuration.</p>}
    {latest && concrete !== latest && <p className="text-xs text-fg-muted">
      {concrete ? `Bound version ${concrete}; latest version ${latest}. ` : `Latest version ${latest}. `}
      <button type="button" className="text-brand hover:underline" onClick={() => onChange(latest)}>Use {latest}</button>
    </p>}
  </div>;
}

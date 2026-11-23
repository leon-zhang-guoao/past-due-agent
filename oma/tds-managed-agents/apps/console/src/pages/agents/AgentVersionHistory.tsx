import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Modal } from "../../components/Modal";
import type { AgentRecord } from "../../types/agent";
import { diffAgentVersions } from "./agent-version-diff";

function modelLabel(model: AgentRecord["model"]): string {
  return typeof model === "string" ? model : `${model.id}${model.speed ? ` (${model.speed})` : ""}`;
}

function names(items: unknown[] | undefined, key: string): string {
  return (items ?? []).map((item, index) => {
    if (!item || typeof item !== "object") return `${key} ${index + 1}`;
    const record = item as Record<string, unknown>;
    return String(record.name ?? record.skill_id ?? record.id ?? record.type ?? `${key} ${index + 1}`);
  }).join(", ") || "None";
}

export function AgentVersionHistory({ versions, linkedVersion }: { versions: AgentRecord[]; linkedVersion?: number }) {
  const ordered = useMemo(() => [...versions].sort((a, b) => b.version - a.version), [versions]);
  const [viewed, setViewed] = useState<AgentRecord | null>(null);
  const [newerVersion, setNewerVersion] = useState<number | undefined>();
  const [olderVersion, setOlderVersion] = useState<number | undefined>();

  useEffect(() => {
    setNewerVersion(ordered[0]?.version);
    setOlderVersion(ordered[1]?.version);
  }, [ordered]);

  const linked = linkedVersion === undefined ? undefined : ordered.find((version) => version.version === linkedVersion);
  useEffect(() => {
    if (linked) setViewed(linked);
  }, [linked]);

  const selectedVersions = [
    ordered.find((version) => version.version === newerVersion),
    ordered.find((version) => version.version === olderVersion),
  ].filter((version): version is AgentRecord => !!version).sort((a, b) => a.version - b.version);
  const [older, newer] = selectedVersions;
  const comparison = newer && older && newer.version !== older.version
    ? diffAgentVersions(older, newer)
    : null;

  if (ordered.length === 0) return null;

  return (
    <section className="mt-8 w-full">
      <h2 className="font-display text-base font-semibold mb-2">Version History</h2>
      <div className="border border-border rounded-lg overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-bg-surface/60 text-fg-muted text-xs uppercase tracking-wider">
              <th className="text-left px-4 py-2">Version</th>
              <th className="text-left px-4 py-2">Created</th>
              <th className="text-left px-4 py-2">Model</th>
              <th className="text-left px-4 py-2">Business instructions</th>
              <th className="px-4 py-2" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {ordered.map((version) => (
              <tr key={version.version} className="border-t border-border">
                <td className="px-4 py-2 font-medium">v{version.version}{version.version === ordered[0]?.version && <span className="ml-2 text-xs text-success">Current</span>}</td>
                <td className="px-4 py-2 text-xs text-fg-muted whitespace-nowrap">{new Date(version.updated_at ?? version.created_at).toLocaleString()}</td>
                <td className="px-4 py-2 text-fg-muted">{modelLabel(version.model)}</td>
                <td className="px-4 py-2 text-fg-muted max-w-xs truncate">{version.system || "—"}</td>
                <td className="px-4 py-2 text-right"><Button variant="ghost" size="sm" onClick={() => setViewed(version)}>View</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {ordered.length > 1 && (
        <div className="mt-4 rounded-lg border border-border bg-bg px-4 py-4">
          <div className="flex flex-wrap items-end gap-3">
            <div><label className="block text-xs text-fg-muted mb-1" htmlFor="agent-version-newer">Version</label><select id="agent-version-newer" className="rounded-md border border-border bg-bg px-2 py-1.5 text-sm" value={newerVersion} onChange={(event) => setNewerVersion(Number(event.target.value))}>{ordered.map((version) => <option key={version.version} value={version.version}>v{version.version}</option>)}</select></div>
            <div><label className="block text-xs text-fg-muted mb-1" htmlFor="agent-version-older">Compare with</label><select id="agent-version-older" className="rounded-md border border-border bg-bg px-2 py-1.5 text-sm" value={olderVersion} onChange={(event) => setOlderVersion(Number(event.target.value))}>{ordered.map((version) => <option key={version.version} value={version.version}>v{version.version}</option>)}</select></div>
          </div>
          {comparison ? <div className="mt-4">
            <h3 className="text-sm font-semibold text-fg">What changed from v{older.version} to v{newer.version}</h3>
            {comparison.changes.length > 0 ? <ul className="mt-2 space-y-1 text-sm text-fg-muted">{comparison.changes.map((change) => <li key={change.label}><span className="font-medium text-fg">{change.label}:</span> {change.summary}</li>)}</ul> : <p className="mt-2 text-sm text-fg-muted">No configuration changes were detected.</p>}
            {comparison.jsonChanges.length > 0 && <details className="mt-3"><summary className="cursor-pointer text-sm text-fg">Advanced JSON diff</summary><pre className="mt-2 max-h-80 overflow-auto rounded-md border border-border bg-bg-surface p-3 text-xs text-fg-muted">{JSON.stringify(comparison.jsonChanges, null, 2)}</pre></details>}
          </div> : <p className="mt-4 text-sm text-fg-muted">Choose two different versions to compare.</p>}
        </div>
      )}

      <Modal open={!!viewed} onClose={() => setViewed(null)} title={viewed ? `Agent configuration · v${viewed.version}` : "Agent configuration"} maxWidth="max-w-4xl" footer={<Button variant="ghost" onClick={() => setViewed(null)}>Close</Button>}>
        {viewed && <div className="space-y-5 text-sm">
          <p className="text-fg-muted">Read-only historical configuration. This does not change the Agent or existing Sessions.</p>
          <div className="grid gap-3 sm:grid-cols-2"><ReadOnlyItem label="Model" value={modelLabel(viewed.model)} /><ReadOnlyItem label="Skills" value={names(viewed.skills, "Skill")} /><ReadOnlyItem label="Connected systems" value={names(viewed.mcp_servers, "System")} /><ReadOnlyItem label="Actions" value={names(viewed.tools, "Action")} /><ReadOnlyItem label="Harness" value={viewed._oma?.harness ?? "Default"} /><ReadOnlyItem label="Runtime" value={viewed._oma?.runtime_binding?.runtime_id ?? "Not bound"} /></div>
          <div><h3 className="font-semibold text-fg">Business instructions</h3><pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-bg-surface p-3 text-xs text-fg-muted">{viewed.system || "No business instructions"}</pre></div>
          <details><summary className="cursor-pointer text-sm font-medium text-fg">Advanced JSON</summary><pre className="mt-2 max-h-80 overflow-auto rounded-md border border-border bg-bg-surface p-3 text-xs text-fg-muted">{JSON.stringify(viewed, null, 2)}</pre></details>
        </div>}
      </Modal>
    </section>
  );
}

function ReadOnlyItem({ label, value }: { label: string; value: string }) {
  return <div className="rounded-md border border-border bg-bg-surface/40 px-3 py-2"><div className="text-xs text-fg-muted">{label}</div><div className="mt-1 text-fg break-words">{value}</div></div>;
}

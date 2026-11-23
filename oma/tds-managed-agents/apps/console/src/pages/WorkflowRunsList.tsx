import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { TemporalStatusCard, type TemporalStatus } from "../components/TemporalStatusCard";
import { TemporalPoweredBy } from "../components/TemporalPoweredBy";
import { useApi } from "../lib/api";

interface WorkflowRun { id: string; workflow_type: string; status: string; current_step: string | null; updated_at: string; }

/** Console is an OMA client, like FlowX: it starts catalogued runs through main-node only. */
export function WorkflowRunsList() {
  const { api } = useApi();
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [status, setStatus] = useState<TemporalStatus["temporal"] | null>(null); const [error, setError] = useState<string | null>(null);
  const refresh = async () => { try { const [runResponse, statusResponse] = await Promise.all([api<{ data?: WorkflowRun[] }>("/v1/workflow-runs"), api<TemporalStatus>("/v1/workflow-runs/status")]); setRuns(runResponse.data ?? []); setStatus(statusResponse.temporal); setError(null); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } };
  useEffect(() => { void refresh(); }, [api]);
  function toggle(id: string, checked: boolean) { setSelected((current) => { const next = new Set(current); checked ? next.add(id) : next.delete(id); return next; }); }
  async function deleteRuns(ids: string[]) {
    if (!ids.length || deleting) return;
    const label = ids.length === 1 ? "this Workflow Run" : `${ids.length} Workflow Runs`;
    if (!window.confirm(`Delete ${label}? This permanently removes related sessions, their generated files, and any Eval Run resources owned by the workflow.`)) return;
    setDeleting(true);
    try {
      const results = await Promise.allSettled(ids.map((id) => api(`/v1/workflow-runs/${id}`, { method: "DELETE" })));
      const failures = results.flatMap((result, index) => result.status === "rejected" ? [`${ids[index]}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`] : []);
      setSelected(new Set());
      await refresh();
      if (failures.length) setError(`Could not delete ${failures.length} Workflow Run${failures.length === 1 ? "" : "s"}: ${failures.join("; ")}`);
    }
    finally { setDeleting(false); }
  }
  return <Page header={<PageHeader title="Workflow Runs" subtitle="Durable multi-session workflows orchestrated by Temporal." actions={<div className="flex gap-2">{selected.size ? <Button variant="destructive" disabled={deleting} onClick={() => void deleteRuns([...selected])}>Delete selected ({selected.size})</Button> : null}<Button asChild><Link to="/workflow-catalog">Browse workflow catalog</Link></Button></div>} />} className="pt-4">
    <TemporalStatusCard status={status} />
    <TemporalPoweredBy />
    {error ? <p className="mb-3 text-sm text-destructive">{error}</p> : null}
    <section><div className="mb-2 flex items-center justify-between"><h2 className="font-medium">Runs</h2><span className="text-sm text-fg-muted">{runs.length}</span></div><div className="rounded-md border divide-y">{runs.length === 0 ? <p className="p-4 text-sm text-fg-muted">No workflow runs yet.</p> : runs.map((run) => <div className="flex items-center gap-3 p-4 hover:bg-muted/50" key={run.id}><input aria-label={`Select ${run.id}`} type="checkbox" checked={selected.has(run.id)} onChange={(event) => toggle(run.id, event.target.checked)} /><Link className="min-w-0 flex-1" to={`/workflow-runs/${run.id}`}><div className="flex justify-between gap-4"><span className="font-mono text-sm">{run.id}</span><span className="text-sm">{run.status}</span></div><p className="mt-1 text-sm text-fg-muted">{run.workflow_type} · {run.current_step ?? "—"}</p></Link><Button variant="ghost" className="text-destructive hover:text-destructive" disabled={deleting} onClick={() => void deleteRuns([run.id])}>Delete</Button></div>)}</div></section>
  </Page>;
}

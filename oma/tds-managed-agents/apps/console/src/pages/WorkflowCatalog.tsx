import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Modal } from "../components/Modal";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { TemporalStatusCard, type TemporalStatus } from "../components/TemporalStatusCard";
import { TemporalPoweredBy } from "../components/TemporalPoweredBy";
import { useApi } from "../lib/api";

interface WorkflowDefinition { type: string; displayName: string; description: string; bestFor: string[]; logicalSteps: Array<{ role: string; description: string }>; agentBinding: { description: string }; requiredEnvironment: { description: string }; requiresHumanApproval: boolean; defaultApprovalTimeoutSeconds?: number; launchMode?: "generic" | "evaluation_plan"; }

/** Definition/deployment surface. Runs remain operational records on Workflow Runs. */
export function WorkflowCatalog() {
  const { api } = useApi(); const navigate = useNavigate();
  const [catalog, setCatalog] = useState<WorkflowDefinition[]>([]); const [status, setStatus] = useState<TemporalStatus["temporal"] | null>(null); const [error, setError] = useState<string | null>(null); const [startWorkflowType, setStartWorkflowType] = useState<string | undefined>();
  const refresh = async () => { try { const [catalogResponse, statusResponse] = await Promise.all([api<{ data?: WorkflowDefinition[] }>("/v1/workflow-runs/catalog"), api<TemporalStatus>("/v1/workflow-runs/status")]); setCatalog(catalogResponse.data ?? []); setStatus(statusResponse.temporal); setError(null); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } };
  useEffect(() => { void refresh(); }, [api]);
  const canStart = status?.adapter === "temporal" && status.connected && catalog.length > 0;
  return <Page header={<PageHeader title="Workflow Catalog" subtitle="Deployed, code-defined workflows available to start in this OMA installation." />} className="pt-4">
    <TemporalStatusCard status={status} />
    <TemporalPoweredBy />
    {error ? <p className="mb-3 text-sm text-destructive">{error}</p> : null}
    <p className="mb-4 text-sm text-fg-muted">Expand a definition to inspect its contract and deployment dependencies. Generic definitions start a Workflow Run here; Evaluation Plans are launched from Evaluation Plans after their published inputs are selected.</p>
    <div className="grid gap-3 md:grid-cols-2">{catalog.map((definition) => <details className="rounded-md border p-4" key={definition.type}><summary className="flex cursor-pointer list-none items-start justify-between gap-3"><div><h2 className="font-medium">{definition.displayName}</h2><p className="mt-1 text-sm text-fg-muted">{definition.description}</p></div><span className="text-xs text-fg-muted">Details</span></summary><div className="mt-4 border-t pt-3"><p className="text-sm"><span className="font-medium">Best for:</span> {definition.bestFor.join(" · ")}</p><p className="mt-2 text-sm"><span className="font-medium">Logical steps:</span> {definition.logicalSteps.map((step) => step.role).join(", ")}</p><p className="mt-2 text-sm"><span className="font-medium">Agent binding:</span> {definition.agentBinding.description}</p><p className="mt-2 text-sm"><span className="font-medium">Environment:</span> {definition.requiredEnvironment.description}</p>{definition.requiresHumanApproval ? <p className="mt-2 text-sm text-fg-muted">Includes a human approval gate{definition.defaultApprovalTimeoutSeconds ? ` · approval window: ${formatDuration(definition.defaultApprovalTimeoutSeconds)}` : ""}.</p> : null}</div><div className="mt-4">{definition.launchMode === "evaluation_plan" ? <Button size="sm" variant="outline" onClick={() => navigate("/evaluation-plans")}>Open Evaluation Plans</Button> : <Button size="sm" onClick={() => setStartWorkflowType(definition.type)} disabled={!canStart}>Start this workflow</Button>}</div></details>)}</div>
    <StartWorkflowModal open={startWorkflowType !== undefined} catalog={catalog} initialWorkflowType={startWorkflowType} onClose={() => setStartWorkflowType(undefined)} onStarted={(id) => navigate(`/workflow-runs/${id}`)} />
  </Page>;
}

function StartWorkflowModal({ open, catalog, initialWorkflowType, onClose, onStarted }: { open: boolean; catalog: WorkflowDefinition[]; initialWorkflowType?: string; onClose: () => void; onStarted: (id: string) => void }) {
  const { api } = useApi(); const [goal, setGoal] = useState(""); const [workflowType, setWorkflowType] = useState(""); const [starting, setStarting] = useState(false);
  const selected = catalog.find((entry) => entry.type === workflowType) ?? catalog[0];
  useEffect(() => { if (open && initialWorkflowType) setWorkflowType(initialWorkflowType); }, [open, initialWorkflowType]);
  async function start() { const value = goal.trim(); if (!value || !selected || starting) return; setStarting(true); try { const run = await api<{ id: string }>("/v1/workflow-runs", { method: "POST", headers: { "idempotency-key": newWorkflowRequestKey() }, body: JSON.stringify({ workflow_type: selected.type, input: { goal: value } }) }); toast.success("Workflow started"); setGoal(""); onClose(); onStarted(run.id); } catch (error) { toast.error(error instanceof Error ? `Could not start workflow: ${error.message}` : "Could not start workflow"); } finally { setStarting(false); } }
  return <Modal open={open} onClose={onClose} title="Start workflow"><div className="space-y-4">{selected ? <div className="rounded-md border p-3 text-sm"><p className="font-medium">{selected.displayName}</p><p className="mt-1 text-fg-muted">{selected.description}</p>{selected.defaultApprovalTimeoutSeconds ? <p className="mt-2 text-fg-muted">Approval window: {formatDuration(selected.defaultApprovalTimeoutSeconds)}</p> : null}</div> : null}<label className="block text-sm font-medium">Business objective or request<textarea className="mt-1 min-h-28 w-full rounded-md border bg-background p-2 font-normal" value={goal} onChange={(event) => setGoal(event.target.value)} placeholder="Describe the outcome this run must deliver, its scope, constraints, and acceptance criteria." autoFocus /></label><p className="-mt-2 text-sm text-fg-muted">This becomes the Run's <code>input.goal</code>; it guides its Agent Sessions without changing the deployed Workflow Definition.</p><div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose} disabled={starting}>Cancel</Button><Button onClick={() => void start()} disabled={!goal.trim() || !selected} loading={starting}>Start workflow</Button></div></div></Modal>;
}

function newWorkflowRequestKey(): string { if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return `console-workflow-${crypto.randomUUID()}`; return `console-workflow-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`; }
function formatDuration(seconds: number): string { if (seconds % 3_600 === 0) return `${seconds / 3_600} hours`; if (seconds % 60 === 0) return `${seconds / 60} minutes`; return `${seconds} seconds`; }

import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Page } from "../components/Page";
import { useApi } from "../lib/api";
import { ActionPanel } from "./session-detail/ActionPanel";
import type { ActionRequest } from "./session-detail/action-requests";

interface WorkflowRun {
  id: string;
  status: string;
  current_step: string | null;
  failure_summary: string | null;
  sessions: Array<{ step_key: string; session_id: string; attempt: number }>;
  input?: { eval_run_id?: string };
}

/** Adapts the workflow-specific Temporal approval signal to the shared ActionPanel. */
function WorkflowApprovalAdapter({
  workflowRunId,
  onDecision,
}: {
  workflowRunId: string;
  onDecision: (action: ActionRequest, decision: string, comment?: string) => Promise<void>;
}) {
  const action: ActionRequest = {
    id: `workflow-approval:${workflowRunId}`,
    kind: "workflow_approval",
    status: "awaiting",
    title: "Human approval required",
    description: "Approve to continue with execution, or reject to finish the workflow without execution.",
    decisions: [
      { id: "approved", label: "Approve", tone: "primary" },
      { id: "rejected", label: "Reject", tone: "destructive", requiresComment: true },
    ],
  };
  return <ActionPanel action={action} onDecision={onDecision} />;
}

/** Human approval stays at the OMA API boundary; Console never contacts Temporal directly. */
export function WorkflowRunDetail() {
  const { id = "" } = useParams();
  const { api } = useApi();
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const refresh = async () => {
    try {
      setRun(await api<WorkflowRun>(`/v1/workflow-runs/${id}`));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => { void refresh(); }, [api, id]);

  async function decide(action: ActionRequest, decision: string, comment?: string) {
    if (decision !== "approved" && decision !== "rejected") return;
    if (submitting) return;
    setSubmitting(true);
    try {
      await api(`/v1/workflow-runs/${id}/signals/approval`, {
        method: "POST",
        headers: { "idempotency-key": requestKey() },
        body: JSON.stringify({ decision, ...(comment?.trim() ? { comment: comment.trim() } : {}) }),
      });
      toast.success(decision === "approved" ? "Workflow approved" : "Workflow rejected");
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? `Could not submit decision: ${err.message}` : "Could not submit decision");
    } finally {
      setSubmitting(false);
    }
  }

  async function cancel() {
    if (submitting || !window.confirm("Cancel this workflow? The workflow will stop and cannot be resumed.")) return;
    setSubmitting(true);
    try {
      await api(`/v1/workflow-runs/${id}/cancel`, {
        method: "POST",
        headers: { "idempotency-key": requestKey() },
        body: JSON.stringify({ reason: "Cancelled from OMA Console" }),
      });
      toast.success("Workflow cancellation requested");
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? `Could not cancel workflow: ${err.message}` : "Could not cancel workflow");
    } finally {
      setSubmitting(false);
    }
  }

  const canCancel = run !== null && !["completed", "failed", "cancelled"].includes(run.status);
  const waitingForApproval = run?.status === "waiting" && run.current_step === "approval";
  return <Page><div className="space-y-4"><div className="flex items-start justify-between gap-4"><div><h1 className="font-mono text-xl font-semibold">{id}</h1><p className="text-sm text-fg-muted">{run?.status ?? "Loading"} · {run?.current_step ?? "—"}</p>{run?.input?.eval_run_id && <Link className="text-sm text-brand hover:underline" to={`/evals/${run.input.eval_run_id}`}>View Eval Run</Link>}</div>{canCancel ? <Button variant="destructive" onClick={() => void cancel()} disabled={submitting}>Cancel workflow</Button> : null}</div>{error ? <p className="text-sm text-destructive">{error}</p> : null}{run?.failure_summary ? <p className="rounded border border-destructive/40 p-3 text-sm">{run.failure_summary}</p> : null}{waitingForApproval ? <WorkflowApprovalAdapter workflowRunId={id} onDecision={decide} /> : null}<section><h2 className="mb-2 font-medium">Related Sessions</h2><div className="rounded-md border divide-y">{run?.sessions.length ? run.sessions.map((session) => <Link className="block p-3 text-sm hover:bg-muted/50" key={session.session_id} to={`/sessions/${session.session_id}`}>{session.step_key} (attempt {session.attempt}) · <span className="font-mono">{session.session_id}</span></Link>) : <p className="p-3 text-sm text-fg-muted">No Session steps recorded yet.</p>}</div></section></div></Page>;
}

function requestKey(): string {
  const value = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `console-workflow-approval-${value}`;
}

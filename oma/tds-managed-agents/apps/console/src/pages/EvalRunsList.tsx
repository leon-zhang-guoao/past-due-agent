import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { ExternalLinkIcon, SparklesIcon, TrashIcon, XCircleIcon } from "lucide-react";

import { useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";
import { DataTable, type ColumnDef } from "../components/DataTable";
import { FacetedFilter } from "../components/FacetedFilter";
import { FilterChip } from "../components/FilterChip";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { PopoverContent } from "@/components/ui/popover";
import { Modal } from "../components/Modal";
import { PageHeader } from "../components/PageHeader";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AskOmaPanel, ASSISTANT_CTA_CLASS, type AskOmaAction, type AskOmaActionOption, type AskOmaIntentSelection, type AskOmaModelInfo } from "./SessionDetail";
import { EvalLaunchDialog } from "./evals/EvalLaunchDialog";

interface EvalRunSummary {
  id: string;
  agent_id: string;
  environment_id: string;
  status: "pending" | "running" | "completed" | "failed";
  started_at: string;
  ended_at?: string;
  error?: string;
  task_count: number;
  completed_count: number;
  failed_count: number;
  tasks: Array<{
    id: string;
    status: string;
    trial_pass_count?: number;
    trial_total?: number;
    verdict?: "passed" | "failed" | "inconclusive" | "running";
  }>;
  test_set?: { name?: string; version?: string; source?: string };
  metadata?: Record<string, string>;
  summary?: {
    verdict?: "passed" | "failed" | "inconclusive" | "running";
    trials?: { passed: number; failed: number; inconclusive: number };
    failure_groups?: Array<{ category: string; count: number }>;
    execution?: {
      duration_ms?: number;
      performance?: {
        measured_trials: number;
        model_ms: number;
        sandbox_ms: number;
        mcp_ms: number;
        mcp_calls: number;
      };
    };
  };
}

type StatusValue = "any" | "pending" | "running" | "completed" | "failed";
type EvalView = "runs" | "batches";

const STATUS_OPTIONS: { value: StatusValue; label: string }[] = [
  { value: "any", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "running", label: "Running" },
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
];

const COMPARE_ASK_OMA_ACTIONS: AskOmaActionOption[] = [
  { action: "compare_configurations", title: "Compare configurations", description: "Identify which model, Agent, sandbox, Skill, tool, or MCP differences align with outcomes." },
  { action: "analyze_performance", title: "Analyze performance", description: "Compare total and per-run duration, then identify the smallest next experiment." },
  { action: "root_cause_analysis", title: "Analyze failure patterns", description: "Find recurring failed tasks and rank the likely configuration factors." },
  { action: "suggest_improvements", title: "Suggest next steps", description: "Recommend the smallest controlled rerun that tests the leading hypothesis." },
];

function statusCls(s: string): string {
  switch (s) {
    case "completed": return "bg-success-subtle text-success";
    case "failed":    return "bg-danger-subtle text-danger";
    case "running":   return "bg-info-subtle text-info";
    default:          return "bg-bg-surface text-fg-muted";
  }
}

function timeAgo(iso?: string): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60_000) return `${Math.round(ms / 1000)}s ago`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m ago`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h ago`;
  return `${Math.round(ms / 86_400_000)}d ago`;
}

function durationStr(start?: string, end?: string): string {
  if (!start) return "—";
  const s = new Date(start).getTime();
  const e = end ? new Date(end).getTime() : Date.now();
  const sec = Math.round((e - s) / 1000);
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
}

function passRateStr(r: EvalRunSummary): string {
  let pass = 0;
  let total = 0;
  for (const t of r.tasks) {
    pass += t.trial_pass_count ?? 0;
    total += t.trial_total ?? 0;
  }
  if (total === 0) return "—";
  return `${pass}/${total}`;
}

function elapsedStr(ms?: number): string {
  if (ms === undefined) return "—";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1_000)}s`;
}

function runContext(r: EvalRunSummary): { title: string; detail?: string } | null {
  const label = r.metadata?.configuration_label;
  if (!label) return null;
  const position = r.metadata?.matrix_position;
  const tasks = r.metadata?.tasks_per_run;
  return {
    title: label,
    detail: [r.test_set?.name, position && `Run ${position}`, tasks && `${tasks} tasks`].filter(Boolean).join(" · "),
  };
}

interface EvalBatch {
  id: string;
  label: string;
  plan: string;
  expectedRuns?: number;
  expectedTasks?: number;
  runs: EvalRunSummary[];
}

function batchesFor(runs: EvalRunSummary[]): EvalBatch[] {
  const groups = new Map<string, EvalBatch>();
  for (const run of runs) {
    const batchId = run.metadata?.batch_id;
    if (!batchId) continue;
    const existing = groups.get(batchId) ?? {
      id: batchId,
      label: run.metadata?.batch_label || run.metadata?.run_label || batchId,
      plan: run.metadata?.plan || "OMA Eval",
      expectedRuns: Number(run.metadata?.batch_expected_runs) || undefined,
      expectedTasks: Number(run.metadata?.batch_expected_tasks) || undefined,
      runs: [],
    };
    existing.runs.push(run);
    groups.set(batchId, existing);
  }
  return [...groups.values()].sort((a, b) => b.runs[0]!.started_at.localeCompare(a.runs[0]!.started_at));
}

function BatchCard({ batch, onRunClick, onDelete, onTerminate, deleting, terminating, selectedRunIds, onSelectionChange }: {
  batch: EvalBatch;
  onRunClick: (run: EvalRunSummary) => void;
  onDelete: (batch: EvalBatch) => void;
  onTerminate: (batch: EvalBatch) => void;
  deleting: boolean;
  terminating: boolean;
  selectedRunIds: Set<string>;
  onSelectionChange: (runId: string, selected: boolean) => void;
}) {
  const tasks = batch.runs.flatMap((run) => run.tasks.map((task) => ({ run, task })));
  const passed = tasks.reduce((total, { task }) => total + (task.trial_pass_count ?? 0), 0);
  const trials = tasks.reduce((total, { task }) => total + (task.trial_total ?? 0), 0);
  const completed = batch.runs.reduce((total, run) => total + run.completed_count, 0);
  const planned = batch.expectedTasks ?? batch.runs.reduce((total, run) => total + run.task_count, 0);
  const activeRuns = batch.runs.filter((run) => run.status === "pending" || run.status === "running");
  const performance = batch.runs.reduce((total, run) => {
    const measured = run.summary?.execution?.performance;
    if (!measured) return total;
    total.measuredTrials += measured.measured_trials;
    total.modelMs += measured.model_ms;
    total.sandboxMs += measured.sandbox_ms;
    total.mcpMs += measured.mcp_ms;
    total.mcpCalls += measured.mcp_calls;
    return total;
  }, { measuredTrials: 0, modelMs: 0, sandboxMs: 0, mcpMs: 0, mcpCalls: 0 });
  const conclusion = batch.runs.reduce((total, run) => {
    const trialSummary = run.summary?.trials;
    total.passed += trialSummary?.passed ?? run.tasks.reduce((count, task) => count + (task.trial_pass_count ?? 0), 0);
    total.failed += trialSummary?.failed ?? 0;
    total.inconclusive += trialSummary?.inconclusive ?? 0;
    for (const group of run.summary?.failure_groups ?? []) {
      total.failureGroups.set(group.category, (total.failureGroups.get(group.category) ?? 0) + group.count);
    }
    return total;
  }, { passed: 0, failed: 0, inconclusive: 0, failureGroups: new Map<string, number>() });
  const primaryFailure = [...conclusion.failureGroups.entries()].sort(([, a], [, b]) => b - a)[0];
  const allTerminal = activeRuns.length === 0 && batch.runs.length >= (batch.expectedRuns ?? batch.runs.length);
  const comparison = new Map<string, { passed: number; total: number; failedConfigs: string[]; sandboxFailures: Map<string, number> }>();
  for (const { run, task } of tasks) {
    const row = comparison.get(task.id) ?? { passed: 0, total: 0, failedConfigs: [] as string[], sandboxFailures: new Map<string, number>() };
    row.passed += task.trial_pass_count ?? 0;
    row.total += task.trial_total ?? 0;
    if (task.verdict === "failed" || (task.status === "completed" && (task.trial_pass_count ?? 0) === 0)) {
      const configuration = run.metadata?.configuration_label || run.id;
      row.failedConfigs.push(configuration);
      const sandbox = configuration.split(" · ").at(-1) || "unknown";
      row.sandboxFailures.set(sandbox, (row.sandboxFailures.get(sandbox) ?? 0) + 1);
    }
    comparison.set(task.id, row);
  }
  return (
    <details className="rounded-lg border border-border bg-bg">
      <summary className="cursor-pointer list-none px-4 py-3 hover:bg-bg-surface/50">
        <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
          <div>
            <div className="font-medium text-fg">{batch.label}</div>
            <div className="mt-0.5 text-xs text-fg-muted">{batch.plan} · {batch.runs.length}/{batch.expectedRuns ?? batch.runs.length} runs · {completed}/{planned} tasks completed</div>
          </div>
          <div className="flex items-center gap-3">
            <div className="text-sm text-fg"><span className="font-medium">{trials ? `${passed}/${trials}` : "—"}</span> pass</div>
            {activeRuns.length > 0 && <button type="button" disabled={deleting || terminating} onClick={(event) => { event.preventDefault(); event.stopPropagation(); onTerminate(batch); }} className="text-xs text-warning hover:underline disabled:cursor-not-allowed disabled:opacity-50">{terminating ? "Terminating…" : `Terminate ${activeRuns.length} active runs`}</button>}
            <button
              type="button"
              disabled={deleting}
              onClick={(event) => { event.preventDefault(); event.stopPropagation(); onDelete(batch); }}
              className="text-xs text-danger hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            >
              {deleting ? "Deleting…" : `Delete ${batch.runs.length} runs`}
            </button>
          </div>
        </div>
      </summary>
      <div className="border-t border-border px-4 py-3 space-y-5">
        <section className="rounded-md border border-border bg-bg-surface px-3 py-2.5">
          <h3 className="text-xs font-medium uppercase tracking-wider text-fg-muted">Batch conclusion</h3>
          <p className="mt-1 text-sm text-fg">{allTerminal ? "Batch complete." : "Batch still in progress."} {conclusion.failed > 0 ? `${conclusion.failed} failed Trial${conclusion.failed === 1 ? "" : "s"}` : "No failed Trials"}{conclusion.inconclusive > 0 ? ` · ${conclusion.inconclusive} inconclusive` : ""}{primaryFailure ? ` · primary attribution: ${primaryFailure[0].replaceAll("_", " ")} (${primaryFailure[1]})` : ""}.</p>
          <p className="mt-1 text-xs text-fg-muted">{conclusion.passed} passed Trial{conclusion.passed === 1 ? "" : "s"} across {batch.runs.length} Run{batch.runs.length === 1 ? "" : "s"}. Open the comparison below to identify the affected configuration and case.</p>
        </section>
        <section>
          <h3 className="text-xs font-medium uppercase tracking-wider text-fg-muted">Performance evidence</h3>
          {performance.measuredTrials > 0
            ? <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-fg"><span>{performance.measuredTrials} measured trials</span><span>Model {elapsedStr(performance.modelMs)}</span><span>Sandbox {elapsedStr(performance.sandboxMs)}</span><span>MCP {elapsedStr(performance.mcpMs)} · {performance.mcpCalls} calls</span></div>
            : <p className="mt-2 text-sm text-fg-muted">No fine-grained model, sandbox, or MCP span evidence was collected for these runs.</p>}
        </section>
        <section>
          <h3 className="text-xs font-medium uppercase tracking-wider text-fg-muted">Cross-configuration task comparison</h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-fg-muted"><tr><th className="py-1 pr-4">Task</th><th className="py-1 pr-4">Pass</th><th className="py-1">Failure pattern</th></tr></thead>
              <tbody>{[...comparison.entries()].map(([taskId, row]) => <tr key={taskId} className="border-t border-border/60"><td className="py-2 pr-4 font-mono text-xs text-fg">{taskId}</td><td className="py-2 pr-4 text-fg">{row.passed}/{row.total}</td><td className="py-2 text-xs text-danger">{row.failedConfigs.length ? <details><summary className="cursor-pointer">{[...row.sandboxFailures.entries()].map(([sandbox, count]) => `${sandbox}: ${count} failed`).join(" · ")}</summary><ul className="mt-1 list-disc pl-4 text-fg-muted">{row.failedConfigs.map((configuration) => <li key={configuration}>{configuration}</li>)}</ul></details> : "—"}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
        <section>
          <h3 className="text-xs font-medium uppercase tracking-wider text-fg-muted">Runs</h3>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-sm"><thead className="text-left text-xs text-fg-muted"><tr><th className="w-8 py-1 pr-2"><span className="sr-only">Select</span></th><th className="py-1 pr-4">Configuration</th><th className="py-1 pr-4">Pass</th><th className="py-1 pr-4">Tasks</th><th className="py-1 pr-4">Started</th><th className="py-1 pr-4">Duration</th><th className="py-1">Status</th></tr></thead><tbody>{batch.runs.map((run) => <tr key={run.id} onClick={() => onRunClick(run)} className="cursor-pointer border-t border-border/60 hover:bg-bg-surface"><td className="py-2 pr-2"><input aria-label={`Select ${run.metadata?.configuration_label || run.id} for comparison`} type="checkbox" checked={selectedRunIds.has(run.id)} onClick={(event) => event.stopPropagation()} onChange={(event) => onSelectionChange(run.id, event.target.checked)} /></td><td className="py-2 pr-4 font-mono text-xs text-fg">{run.metadata?.configuration_label || run.id}</td><td className="py-2 pr-4">{passRateStr(run)}</td><td className="py-2 pr-4">{run.completed_count}/{run.task_count}</td><td className="py-2 pr-4 text-xs text-fg-muted" title={run.started_at}>{timeAgo(run.started_at)}</td><td className="py-2 pr-4 text-xs text-fg-muted">{durationStr(run.started_at, run.ended_at)}</td><td className="py-2">{run.status}</td></tr>)}</tbody></table>
          </div>
        </section>
      </div>
    </details>
  );
}

export function EvalRunsList() {
  const nav = useNavigate();
  const { api } = useApi();

  // Server-driven status filter. "any" → omit the param entirely so the
  // server returns all runs; anything else is whitelisted by the route's
  // strict enum validator (400 on typo).
  const [status, setStatus] = useState<StatusValue>("any");
  const [view, setView] = useState<EvalView>("runs");
  const [deletingBatchIds, setDeletingBatchIds] = useState<Set<string>>(new Set());
  const [terminatingBatchIds, setTerminatingBatchIds] = useState<Set<string>>(new Set());
  const [selectedRunIds, setSelectedRunIds] = useState<Set<string>>(new Set());
  const [pendingDeletion, setPendingDeletion] = useState<{ runs: EvalRunSummary[]; label: string; batchId?: string } | null>(null);
  const [deleteSessions, setDeleteSessions] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [showCompareAskOma, setShowCompareAskOma] = useState(false);
  const [askOmaLoading, setAskOmaLoading] = useState(false);
  const [askOmaAnswer, setAskOmaAnswer] = useState("");
  const [askOmaQuestion, setAskOmaQuestion] = useState("");
  const [askOmaAction, setAskOmaAction] = useState<AskOmaAction>("compare_configurations");
  const [askOmaModel, setAskOmaModel] = useState<AskOmaModelInfo | null>(null);
  const [askOmaSelection, setAskOmaSelection] = useState<AskOmaIntentSelection | null>(null);
  const [showLaunch, setShowLaunch] = useState(false);

  const params = useMemo(
    () => ({
      limit: "100",
      ...(status !== "any" ? { status } : {}),
    }),
    [status],
  );

  // Auto-poll every 5s only while at least one run is still pending or
  // running. TQ inspects the cached `data` on each tick to decide, so a
  // run reaching a terminal state pauses the poll on its own — matches
  // the previous `anyActive` guard without the manual setInterval +
  // cancelled flag dance.
  const { data: runsRes, isLoading: loading, refetch } = useApiQuery<{ data: EvalRunSummary[] }>(
    "/v1/evals/runs",
    params,
    {
      refetchInterval: (query) => {
        const data = query.state.data as { data: EvalRunSummary[] } | undefined;
        const anyActive = !!data?.data.some(
          (r) => r.status === "pending" || r.status === "running",
        );
        return anyActive ? 5_000 : false;
      },
    },
  );
  const runs = runsRes?.data ?? [];
  const batches = useMemo(() => batchesFor(runs), [runs]);
  const standaloneRuns = useMemo(() => runs.filter((run) => !run.metadata?.batch_id), [runs]);

  function setRunSelected(runId: string, selected: boolean) {
    setSelectedRunIds((current) => {
      const next = new Set(current);
      if (selected) next.add(runId);
      else next.delete(runId);
      return next;
    });
  }

  async function deleteSelectedRuns(selected: EvalRunSummary[]) {
    setDeleteSessions(true);
    setPendingDeletion({ runs: selected, label: `${selected.length} selected Eval Runs` });
  }

  async function deleteBatch(batch: EvalBatch) {
    setDeleteSessions(true);
    setPendingDeletion({ runs: batch.runs, label: `all ${batch.runs.length} Eval Runs in ${batch.label}`, batchId: batch.id });
  }

  async function terminateBatch(batch: EvalBatch) {
    const activeRuns = batch.runs.filter((run) => run.status === "pending" || run.status === "running");
    if (!activeRuns.length) return;
    if (!confirm(`Terminate ${activeRuns.length} active Eval Runs in batch ${batch.label}? Their sessions and evidence will be retained for debugging.`)) return;
    setTerminatingBatchIds((current) => new Set(current).add(batch.id));
    try {
      await Promise.all(activeRuns.map((run) => api(`/v1/evals/runs/${run.id}/terminate`, { method: "POST" })));
      await refetch();
    } finally {
      setTerminatingBatchIds((current) => {
        const next = new Set(current);
        next.delete(batch.id);
        return next;
      });
    }
  }

  async function confirmDelete() {
    if (!pendingDeletion) return;
    const deletion = pendingDeletion;
    setDeleting(true);
    if (deletion.batchId) setDeletingBatchIds((current) => new Set(current).add(deletion.batchId!));
    try {
      const cascade = deleteSessions ? "true" : "false";
      await Promise.all(deletion.runs.map((run) => api(`/v1/evals/runs/${run.id}?delete_sessions=${cascade}`, { method: "DELETE" })));
      setSelectedRunIds(new Set());
      setPendingDeletion(null);
      await refetch();
    } finally {
      setDeleting(false);
      if (deletion.batchId) setDeletingBatchIds((current) => {
        const next = new Set(current);
        next.delete(deletion.batchId!);
        return next;
      });
    }
  }

  async function compareWithAskOma(action: AskOmaAction, question?: string, selectedIntent?: string) {
    const runIds = [...selectedRunIds];
    if (runIds.length < 2) return;
    setShowCompareAskOma(true);
    setAskOmaAction(action);
    setAskOmaLoading(true);
    setAskOmaAnswer("");
    setAskOmaSelection(null);
    try {
      const response = await api<{ status?: string; answer?: string; model?: AskOmaModelInfo; question?: string; result?: { route?: { reason?: string; candidates?: Array<{ id: string; description: string }> } } }>("/v1/evals/ask_oma/compare", {
        method: "POST",
        body: JSON.stringify({ run_ids: runIds, action, question: question?.trim() || undefined, selected_intent: selectedIntent }),
      });
      if (response.status === "selection_required" && response.result?.route?.candidates) {
        setAskOmaSelection({ question: response.question ?? question?.trim() ?? "", reason: response.result.route.reason ?? "needs_clarification", candidates: response.result.route.candidates });
        setAskOmaModel(response.model ?? null);
        return;
      }
      setAskOmaAnswer(response.answer || "Ask OMA returned an empty answer.");
      setAskOmaModel(response.model ?? null);
    } catch (err) {
      setAskOmaAnswer(err instanceof Error ? err.message : "Ask OMA failed.");
    } finally {
      setAskOmaLoading(false);
    }
  }

  // TanStack column defs. Order, filtering, and search all flow through
  // server params — no per-column sort/filter UI. Required columns (id,
  // status) opt out of the Columns hide menu so the user can't end up
  // with a table that has nothing identifying.
  const columns = useMemo<ColumnDef<EvalRunSummary>[]>(
    () => [
      {
        id: "id",
        accessorKey: "id",
        header: "ID",
        cell: ({ row }) => (
          <span title={row.original.id} className="font-mono text-xs text-fg-muted">
            {row.original.id}
          </span>
        ),
        enableHiding: false,
      },
      {
        id: "configuration",
        accessorFn: (r) => r.metadata?.configuration_label ?? "",
        header: "Configuration",
        cell: ({ row }) => {
          const context = runContext(row.original);
          if (!context) return <span className="text-fg-muted">—</span>;
          return (
            <div className="min-w-72 max-w-xl">
              <div className="font-mono text-xs text-fg" title={context.title}>{context.title}</div>
              {context.detail && <div className="mt-0.5 text-xs text-fg-muted">{context.detail}</div>}
            </div>
          );
        },
        size: 360,
      },
      {
        id: "status",
        accessorKey: "status",
        header: "Status",
        cell: ({ row }) => (
          <span
            className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full ${statusCls(row.original.status)}`}
          >
            {row.original.status}
          </span>
        ),
        enableHiding: false,
      },
      {
        id: "pass_rate",
        accessorFn: (r) => passRateStr(r),
        header: "Pass rate",
        cell: ({ row }) => (
          <span className="text-fg font-medium">{passRateStr(row.original)}</span>
        ),
      },
      {
        id: "tasks",
        accessorFn: (r) => `${r.completed_count}/${r.task_count}`,
        header: "Tasks",
        cell: ({ row }) => (
          <span className="text-fg-muted">
            {row.original.completed_count}/{row.original.task_count}
            {row.original.failed_count > 0 && (
              <span className="text-danger ml-1">({row.original.failed_count} fail)</span>
            )}
          </span>
        ),
      },
      {
        id: "duration",
        accessorFn: (r) => durationStr(r.started_at, r.ended_at),
        header: "Duration",
        cell: ({ row }) => (
          <span className="text-fg-muted">
            {durationStr(row.original.started_at, row.original.ended_at)}
          </span>
        ),
      },
      {
        id: "started",
        accessorFn: (r) => r.started_at,
        header: "Started",
        cell: ({ row }) => (
          <span title={row.original.started_at} className="text-fg-muted">
            {timeAgo(row.original.started_at)}
          </span>
        ),
      },
      {
        id: "agent",
        accessorKey: "agent_id",
        header: "Agent",
        cell: ({ row }) => (
          <span className="font-mono text-xs text-fg-muted">{row.original.agent_id}</span>
        ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => {
          const r = row.original;
          const isActive = r.status === "pending" || r.status === "running";
          return (
            <RowActionsMenu
              label={`Actions for ${r.id}`}
              actions={[
                {
                  label: "Cancel",
                  icon: <XCircleIcon className="size-4" />,
                  // Cancel and Delete both hit the same DELETE endpoint
                  // (it cancels in-flight runs by flipping status to
                  // failed, then deletes the row). The two menu items
                  // give the user the right verb for the row's state.
                  disabled: !isActive,
                  onSelect: async () => {
                    if (!confirm(`Cancel eval run ${r.id}? In-flight tasks will be marked failed.`)) return;
                    try {
                      await api(`/v1/evals/runs/${r.id}?delete_sessions=false`, { method: "DELETE" });
                      void refetch();
                    } catch {}
                  },
                },
                {
                  label: "Delete",
                  icon: <TrashIcon className="size-4" />,
                  destructive: true,
                  onSelect: () => {
                    setDeleteSessions(true);
                    setPendingDeletion({ runs: [r], label: `Eval Run ${r.id}` });
                  },
                },
              ]}
            />
          );
        },
        enableHiding: false,
        size: 56,
      },
    ],
    [api, refetch],
  );

  // Active-filter chip display — kept null when matching the default so
  // the chip reads "Status ▾" rather than "Status: All ▾". The clear-X
  // only renders when the chip is in non-default state.
  const statusDisplay =
    status === "any" ? undefined : STATUS_OPTIONS.find((o) => o.value === status)?.label;

  const filters = (
    <FilterChip
      label="Status"
      active={status !== "any"}
      display={statusDisplay}
      onClear={() => setStatus("any")}
    >
      <PopoverContent
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className="w-48 p-0"
      >
        <FacetedFilter
          options={STATUS_OPTIONS}
          value={status}
          onValueChange={(v) => setStatus(v as StatusValue)}
          searchPlaceholder="Status..."
        />
      </PopoverContent>
    </FilterChip>
  );

  return (
    <div className={`space-y-6 transition-[padding] duration-200 ${showCompareAskOma ? "lg:pr-[420px]" : ""}`}>
      <PageHeader
        title="Evaluation methodology"
        subtitle={<><span className="block">OMA evaluates frozen Agent and Environment versions through versioned test sets, explicit deterministic or independently judged scoring, and trace-level evidence from model, sandbox, Skill, and MCP execution.</span><span className="mt-1 block">It applies Inspect AI&apos;s task-oriented, reproducible-evaluation principles to managed enterprise Agents: controlled configuration comparison, session-lifecycle evidence, batch conclusions, and assurance reporting. OMA is independently implemented—not an Inspect AI integration or fork.</span></>}
        actions={<><a href="https://inspect.aisi.org.uk/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline">Inspect AI documentation <ExternalLinkIcon className="size-3.5" /></a>{view === "batches" && <Button size="sm" onClick={() => setShowLaunch(true)}>New evaluation</Button>}{view === "batches" && <Button size="sm" variant="outline" className={ASSISTANT_CTA_CLASS} disabled={selectedRunIds.size < 2} onClick={() => { setShowCompareAskOma(true); setAskOmaAnswer(""); setAskOmaQuestion(""); setAskOmaAction("compare_configurations"); }}><SparklesIcon className="size-3.5" /> Compare with Ask OMA</Button>}</>}
        toolbar={<Tabs value={view} onValueChange={(value) => setView(value as EvalView)}><TabsList variant="line"><TabsTrigger value="runs">Eval Runs</TabsTrigger><TabsTrigger value="batches">Eval Batches{batches.length > 0 ? ` (${batches.length})` : ""}</TabsTrigger></TabsList></Tabs>}
      />
      {view === "batches" && <section className="space-y-3"><div><h2 className="text-sm font-semibold text-fg">Eval Batches</h2><p className="mt-1 text-sm text-fg-muted">Each Batch aggregates comparable Eval Runs, with a conclusion, performance evidence, and cross-configuration analysis.</p></div>{batches.length > 0 ? batches.map((batch) => <BatchCard key={batch.id} batch={batch} onRunClick={(run) => nav(`/evals/${run.id}`)} onDelete={deleteBatch} onTerminate={terminateBatch} deleting={deletingBatchIds.has(batch.id)} terminating={terminatingBatchIds.has(batch.id)} selectedRunIds={selectedRunIds} onSelectionChange={setRunSelected} />) : <p className="rounded-lg border border-border bg-bg-surface p-5 text-sm text-fg-muted">No Eval Batches yet. Batches appear when related Eval Runs share a batch ID.</p>}</section>}
      {view === "runs" && <DataTable<EvalRunSummary>
      filters={filters}
      toolbarTrailingActions={<><span className="hidden text-xs text-fg-subtle xl:inline">Select at least two runs to compare.</span><Button size="sm" onClick={() => setShowLaunch(true)}>New evaluation</Button><Button size="sm" variant="outline" className={ASSISTANT_CTA_CLASS} disabled={selectedRunIds.size < 2} onClick={() => { setShowCompareAskOma(true); setAskOmaAnswer(""); setAskOmaQuestion(""); setAskOmaAction("compare_configurations"); }} title={selectedRunIds.size < 2 ? "Select at least two Eval Runs to compare" : "Ask OMA to compare selected Eval Runs"}><SparklesIcon className="size-3.5" /> Compare with Ask OMA</Button></>}
      data={standaloneRuns}
      loading={loading}
      getRowId={(r) => r.id}
      onRowClick={(r) => nav(`/evals/${r.id}`)}
      columns={columns}
      selection={{
        selectedIds: selectedRunIds,
        onChange: setSelectedRunIds,
        actions: (selected) => <div className="flex items-center gap-3">
          {selected.length >= 2 && <button type="button" className="inline-flex items-center gap-1 text-sm text-brand hover:underline" onClick={() => { setShowCompareAskOma(true); setAskOmaAnswer(""); setAskOmaQuestion(""); setAskOmaAction("compare_configurations"); }}><SparklesIcon className="size-3.5" /> Compare with Ask OMA</button>}
          <button type="button" className="text-sm text-danger hover:underline" onClick={() => void deleteSelectedRuns(selected)}>Delete selected</button>
        </div>,
      }}
      emptyTitle={status === "any" ? "No eval runs yet" : "No matching eval runs"}
      emptyKind="eval"
      emptySubtitle={
        status === "any" ? (
          <p>
            Submit one with{" "}
            <code className="px-1 py-0.5 bg-bg-surface rounded text-fg-muted">POST /v1/evals/runs</code>{" "}
            or{" "}
            <code className="px-1 py-0.5 bg-bg-surface rounded text-fg-muted">npx tsx rl/tasks/terminal-bench/run-cloud.ts</code>.
          </p>
        ) : (
          "Try clearing the status filter."
        )
      }
      />}
      {showCompareAskOma && (
        <AskOmaPanel
          answer={askOmaAnswer}
          action={askOmaAction}
          question={askOmaQuestion}
          loading={askOmaLoading}
          model={askOmaModel}
          selection={askOmaSelection}
          onSelectIntent={(intent, question) => void compareWithAskOma("custom", question, intent)}
          onQuestionChange={setAskOmaQuestion}
          onAsk={(action, question) => void compareWithAskOma(action, question)}
          onClose={() => setShowCompareAskOma(false)}
          contextLabel={`Comparison across ${selectedRunIds.size} selected Eval Runs`}
          scope="eval"
          actions={COMPARE_ASK_OMA_ACTIONS}
          placeholder="Ask about these Eval Runs..."
          loadingLabel="Ask OMA is comparing these Eval Runs…"
        />
      )}
      <Modal
        open={pendingDeletion !== null}
        onClose={() => { if (!deleting) setPendingDeletion(null); }}
        title="Delete Eval Runs"
        subtitle={pendingDeletion ? `Delete ${pendingDeletion.label}. This cannot be undone.` : undefined}
        footer={<><Button variant="outline" onClick={() => setPendingDeletion(null)} disabled={deleting}>Cancel</Button><Button variant="destructive" onClick={() => void confirmDelete()} disabled={deleting}>{deleting ? "Deleting…" : "Delete"}</Button></>}
      >
        <label className="flex items-start gap-3 text-sm text-fg cursor-pointer">
          <input type="checkbox" checked={deleteSessions} onChange={(event) => setDeleteSessions(event.target.checked)} className="mt-0.5" />
          <span><span className="font-medium">Also delete associated evaluation sessions</span><span className="mt-1 block text-xs text-fg-muted">Enabled by default. Clear this to keep the trial sessions while removing only the Eval Runs and their tasks.</span></span>
        </label>
      </Modal>
      <EvalLaunchDialog open={showLaunch} onClose={() => setShowLaunch(false)} />
    </div>
  );
}

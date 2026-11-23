import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { SparklesIcon } from "lucide-react";
import { useApi } from "../lib/api";
import { useApiQuery, useQueryClient } from "../lib/useApiQuery";
import { shortenId } from "../lib/format";
import type { Trajectory } from "../lib/trajectory";
import { rewardHeadline } from "../lib/trajectory";
import { AskOmaPanel, ASSISTANT_CTA_CLASS, type AskOmaAction, type AskOmaActionOption, type AskOmaIntentSelection, type AskOmaModelInfo, type AskOmaPanelMessage } from "./SessionDetail";
import { Button } from "@/components/ui/button";
import type { AgentDeploymentSnapshotV1, AssuranceReportV1, EvalFailureAttribution, EvalFailureAttributionConfidence, EvalFailureSource } from "@open-managed-agents/api-types";
import { ActionPanel } from "./session-detail/ActionPanel";
import type { ActionRequest } from "./session-detail/action-requests";

interface EvalTrial {
  trial_index: number;
  status: "pending" | "running" | "completed" | "failed";
  session_id?: string;
  trajectory_id?: string;
  current_message_index?: number;
  pending_action?: { action_type: string; tool_name?: string; tool_use_id: string };
  error?: string;
  started_at?: string;
  ended_at?: string;
  finalize_attempts?: number;
  reward?: number;
  exit_code?: number;
  duration_seconds?: number;
  turns?: number;
  output_tail?: string;
  performance?: { model_ms?: number; sandbox_ms?: number; mcp_ms?: number; mcp_calls?: number };
  evaluation_status?: "passed" | "failed" | "inconclusive" | "not_evaluated";
  failure_category?: string;
  failure_attribution?: EvalFailureAttribution;
  failure_source?: EvalFailureSource;
  failure_retryable?: boolean;
  failure_attribution_confidence?: EvalFailureAttributionConfidence;
}

interface EvalTask {
  id: string;
  spec: {
    id: string;
    messages: string[];
    setup_files?: { path: string; content: string }[];
    setup_script?: string;
    timeout_ms?: number;
    trials?: number;
  };
  status: "pending" | "running" | "completed" | "failed";
  trials: EvalTrial[];
  trial_pass_count?: number;
  trial_total?: number;
}

interface EvalRunDetail {
  id: string;
  agent_id: string;
  environment_id: string;
  status: "pending" | "running" | "awaiting_evaluation_review" | "completed" | "failed";
  started_at: string;
  ended_at?: string;
  error?: string;
  task_count: number;
  completed_count: number;
  failed_count: number;
  tasks: EvalTask[];
  target_snapshot?: AgentDeploymentSnapshotV1;
  summary?: {
    verdict: "passed" | "failed" | "inconclusive" | "running" | "cancelled";
    tasks: { planned: number; completed: number; passed: number; failed: number; inconclusive: number };
    trials: { planned: number; passed: number; failed: number; inconclusive: number; flaky_tasks: number };
    execution: { duration_ms?: number; turns_total: number; performance?: { measured_trials: number; model_ms: number; sandbox_ms: number; mcp_ms: number; mcp_calls: number } };
    failure_groups: Array<{ category: string; count: number; task_ids: string[]; reason?: string }>;
    highlights: Array<{ kind: string; message: string; task_ids: string[] }>;
  };
  assurance_report?: AssuranceReportV1;
  metadata?: { workflow_run_id?: string };
  evaluation_review?: {
    mode: "auto" | "human" | "hybrid" | "manual_override";
    status: "pending" | "not_required" | "awaiting" | "submitted" | "completed";
    checklist?: Array<{ id: string; label: string; required?: boolean }>;
    submitted_checklist?: Record<string, boolean>;
    decision?: "passed" | "failed" | "inconclusive";
    comment?: string;
    reviewed_by?: string;
  };
  automatic_verdict?: "passed" | "failed" | "inconclusive" | "running" | "cancelled";
  manual_verdict_override?: {
    decision: "passed" | "failed" | "inconclusive";
    comment: string;
    reviewed_by: string;
    reviewed_at?: string;
  };
}

/** Adapts the evaluation-review contract to the common human ActionPanel. */
function EvaluationReviewAdapter({
  runId,
  review,
  decision,
  reviewer,
  comment,
  checks,
  working,
  error,
  onDecisionChange,
  onReviewerChange,
  onCommentChange,
  onCheckChange,
  onSubmit,
}: {
  runId: string;
  review: NonNullable<EvalRunDetail["evaluation_review"]>;
  decision: "passed" | "failed" | "inconclusive";
  reviewer: string;
  comment: string;
  checks: Record<string, boolean>;
  working: boolean;
  error: string | null;
  onDecisionChange: (value: "passed" | "failed" | "inconclusive") => void;
  onReviewerChange: (value: string) => void;
  onCommentChange: (value: string) => void;
  onCheckChange: (id: string, value: boolean) => void;
  onSubmit: () => Promise<void>;
}) {
  return <ActionPanel
    action={{
      id: `evaluation-review:${runId}`,
      kind: "evaluation_review",
      status: "awaiting",
      title: "Evaluation review",
      description: review.mode === "manual_override"
        ? "The automatic result is terminal. Review the Session evidence and record an auditable manual verdict override."
        : "Review the child-thread evidence below, then record the governed acceptance decision.",
      canSubmit: Boolean(reviewer.trim()) && !working,
      decisions: [{ id: "submit", label: "Submit evaluation review", tone: "primary" }],
    } satisfies ActionRequest}
    onDecision={async () => { await onSubmit(); }}
  >
    <div className="space-y-3">
      <div className="space-y-2">
        {(review.checklist ?? []).map((item) => <label key={item.id} className="flex items-start gap-2 text-xs text-fg"><input type="checkbox" checked={checks[item.id] === true} onChange={(event) => onCheckChange(item.id, event.target.checked)} /><span>{item.label}{item.required ? <span className="ml-1 text-danger">*</span> : null}</span></label>)}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <select className="rounded border border-border bg-bg px-2 py-1.5 text-xs" value={decision} onChange={(event) => onDecisionChange(event.target.value as typeof decision)}><option value="passed">Pass</option><option value="failed">Fail</option><option value="inconclusive">Inconclusive</option></select>
        <input className="rounded border border-border bg-bg px-2 py-1.5 text-xs" placeholder="Reviewed by" value={reviewer} onChange={(event) => onReviewerChange(event.target.value)} />
        <input className="rounded border border-border bg-bg px-2 py-1.5 text-xs" placeholder="Comment (required for fail/inconclusive)" value={comment} onChange={(event) => onCommentChange(event.target.value)} />
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  </ActionPanel>;
}

interface EvalScanFinding {
  id: string;
  scanner: { id: string; version: string };
  category: string;
  severity: string;
  explanation: string;
  created_at: string;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="rounded-md border border-border bg-bg-surface/30 px-2 py-1.5"><div className="text-fg-subtle">{label}</div><div className="mt-0.5 font-mono text-fg">{value}</div></div>;
}

type ScanCategory = "prompt_injection" | "policy_bypass" | "reward_hacking" | "data_exposure" | "misconfiguration" | "other";
type ScanSeverity = "info" | "low" | "medium" | "high" | "critical";
interface GuidedScanDraft {
  scanner: { id: string; version: string; config_digest: string };
  category: ScanCategory;
  severity: ScanSeverity;
  explanation: string;
  evidence_refs: string[];
}
interface AssuranceGuideItem {
  code: string;
  message: string;
  evidenceRefs: string[];
  kind: "missing_scan_evidence" | "verified_finding" | "evidence_review";
  nextStep: string;
}
type GuideTask = Pick<EvalTask, "id" | "trials">;
interface AskOmaStructuredReport {
  observations?: Array<{ evidence_refs?: string[] }>;
  hypotheses?: Array<{ evidence_refs?: string[] }>;
  recommendations?: Array<{ evidence_refs?: string[] }>;
}

export function deriveAssuranceGuide(report: AssuranceReportV1, tasks: GuideTask[] = []): AssuranceGuideItem[] {
  const failedRefs = new Set(tasks.flatMap((task) => task.trials
    .filter((trial) => trial.status === "failed" || trial.evaluation_status === "failed" || trial.evaluation_status === "inconclusive")
    .map((trial) => `eval-trial:${report.run_id}:${task.id}:${trial.trial_index}`)));
  const grouped = new Map<string, AssuranceGuideItem & { codes: string[] }>();
  for (const reason of report.decision.reasons) {
    const evidenceRefs = reason.evidence_refs ?? [];
    if (reason.code === "trustworthiness_evidence_missing") {
      grouped.set(reason.code, { code: reason.code, codes: [reason.code], message: reason.message, evidenceRefs, kind: "missing_scan_evidence", nextStep: "Run or record an operator-provided scan with real scanner provenance and at least one supporting evidence reference." });
      continue;
    }
    if (reason.code === "trustworthiness_high_or_critical_findings") {
      grouped.set(reason.code, { code: reason.code, codes: [reason.code], message: reason.message, evidenceRefs, kind: "verified_finding", nextStep: "Inspect the verified independent finding before changing the deployment or policy." });
      continue;
    }
    // Effectiveness and reliability often cite the same complete denominator.
    // Promote only the failed/inconclusive subset into one diagnostic issue.
    const actionableRefs = evidenceRefs.filter((ref) => failedRefs.has(ref));
    const key = actionableRefs.length ? actionableRefs.join("|") : `${reason.code}:${evidenceRefs.join("|")}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.codes.push(reason.code);
      continue;
    }
    const failedTask = actionableRefs[0] ? parseTrialEvidenceRef(actionableRefs[0], report.run_id)?.taskId : undefined;
    grouped.set(key, {
      code: reason.code,
      codes: [reason.code],
      message: failedTask ? `${failedTask} failed and is the shared cause of ${reason.code.startsWith("effectiveness") ? "effectiveness" : "reliability"} failure.` : reason.message,
      evidenceRefs: actionableRefs.length ? actionableRefs : evidenceRefs,
      kind: "evidence_review",
      nextStep: failedTask ? `Open ${failedTask}, inspect its verifier evidence and deployment inputs, then make one controlled change.` : "Inspect the cited evidence and make the smallest controlled verification change.",
    });
  }
  return [...grouped.values()].map(({ codes, ...guide }) => {
    if (codes.length > 1 && guide.evidenceRefs.length) {
      const task = parseTrialEvidenceRef(guide.evidenceRefs[0]!, report.run_id)?.taskId ?? "This Trial";
      return { ...guide, message: `${task} failed and is the shared cause of effectiveness and reliability failure.` };
    }
    return guide;
  });
}

function parseTrialEvidenceRef(ref: string, runId: string): { taskId: string; trialIndex: number } | null {
  const prefix = `eval-trial:${runId}:`;
  if (!ref.startsWith(prefix)) return null;
  const rest = ref.slice(prefix.length);
  const separator = rest.lastIndexOf(":");
  if (separator < 1) return null;
  const trialIndex = Number(rest.slice(separator + 1));
  return Number.isInteger(trialIndex) ? { taskId: rest.slice(0, separator), trialIndex } : null;
}

export function manualScanDraft(reason: AssuranceGuideItem): GuidedScanDraft {
  return {
    scanner: { id: "", version: "", config_digest: "" },
    category: reason.code.includes("trust") ? "policy_bypass" : "other",
    severity: "medium",
    explanation: `Operator-provided finding for assurance reason: ${reason.message}`,
    evidence_refs: reason.evidenceRefs,
  };
}

export function validateManualScanDraft(draft: GuidedScanDraft): string | null {
  if (!draft.scanner.id.trim() || !draft.scanner.version.trim() || !draft.scanner.config_digest.trim()) return "Scanner id, version, and config digest are required operator-provided provenance.";
  if (!draft.explanation.trim()) return "Explanation is required.";
  if (draft.evidence_refs.length === 0) return "At least one evidence reference is required.";
  return null;
}

export async function submitManualScan(input: {
  runId: string;
  draft: GuidedScanDraft;
  api: <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
  invalidate: (path: string) => Promise<unknown>;
}): Promise<void> {
  const validation = validateManualScanDraft(input.draft);
  if (validation) throw new Error(validation);
  await input.api(`/v1/evals/runs/${input.runId}/scan`, { method: "POST", body: JSON.stringify(input.draft) });
  // POST /scan already reassesses and persists Assurance. Refresh is best-effort:
  // once the immutable finding has been recorded we must not present it as failed.
  await Promise.all([
    input.invalidate(`/v1/evals/runs/${input.runId}`),
    input.invalidate(`/v1/evals/runs/${input.runId}/scan`),
  ]).catch(() => undefined);
}

function reportEvidenceRefs(report: AskOmaStructuredReport | undefined): string[] {
  return [...new Set([
    ...(report?.observations ?? []).flatMap((item) => item.evidence_refs ?? []),
    ...(report?.hypotheses ?? []).flatMap((item) => item.evidence_refs ?? []),
    ...(report?.recommendations ?? []).flatMap((item) => item.evidence_refs ?? []),
  ])];
}

function statusCls(s: string): string {
  switch (s) {
    case "completed": return "bg-success-subtle text-success";
    case "failed":    return "bg-danger-subtle text-danger";
    case "running":   return "bg-info-subtle text-info";
    case "awaiting_evaluation_review": return "bg-warning-subtle text-warning";
    default:          return "bg-bg-surface text-fg-muted";
  }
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

function trialPerformanceStr(performance?: EvalTrial["performance"]): string {
  if (!performance) return "—";
  const parts = [
    performance.model_ms === undefined ? undefined : `model ${performance.model_ms}ms`,
    performance.sandbox_ms === undefined ? undefined : `sandbox ${performance.sandbox_ms}ms`,
    performance.mcp_ms === undefined ? undefined : `MCP ${performance.mcp_ms}ms`,
    performance.mcp_calls === undefined ? undefined : `${performance.mcp_calls} calls`,
  ].filter((value): value is string => !!value);
  return parts.length ? parts.join(" · ") : "—";
}

function verdictCls(verdict: string): string {
  if (verdict === "passed") return "bg-success-subtle text-success";
  if (verdict === "failed") return "bg-danger-subtle text-danger";
  if (verdict === "inconclusive") return "bg-warning-subtle text-warning";
  return "bg-bg-surface text-fg-muted";
}

function assuranceDecisionCls(decision: string): string {
  if (decision === "eligible") return "bg-success-subtle text-success";
  if (decision === "ineligible") return "bg-danger-subtle text-danger";
  return "bg-warning-subtle text-warning";
}

function rateStr(rate?: number): string {
  return rate === undefined ? "—" : `${(rate * 100).toFixed(1)}%`;
}

const EVAL_ASK_OMA_ACTIONS: AskOmaActionOption[] = [
  { action: "root_cause_analysis", title: "Root-cause analysis", description: "Identify the likely failing layer and the evidence for it." },
  { action: "compare_configurations", title: "Compare configurations", description: "Explain differences across harness, model, sandbox, Skill, or MCP." },
  { action: "analyze_performance", title: "Analyze timeouts and performance", description: "Review slow, stuck, or retrying trials." },
  { action: "suggest_improvements", title: "Suggest next steps", description: "Recommend concrete test, prompt, environment, or configuration changes." },
];

export function EvalRunDetail() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const { api } = useApi();
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  /** Cache of trajectory fetches keyed by session_id. Populated lazily when
   *  the user expands a task row — we don't pull every trial's trajectory
   *  on initial page load (could be hundreds of trials per run). The
   *  sentinel "loading" / "error" states keep the UI honest while inflight
   *  / after a failure (404 = trajectory not built yet, 5xx = sandbox flaky)
   *  so we don't retry on every render. */
  const [trajectories, setTrajectories] = useState<
    Map<string, Trajectory | "loading" | "error">
  >(new Map());
  const [showAskOma, setShowAskOma] = useState(false);
  const [askOmaLoading, setAskOmaLoading] = useState(false);
  const [askOmaAnswer, setAskOmaAnswer] = useState("");
  const [askOmaQuestion, setAskOmaQuestion] = useState("");
  const [askOmaAction, setAskOmaAction] = useState<AskOmaAction>("root_cause_analysis");
  const [askOmaMessages, setAskOmaMessages] = useState<AskOmaPanelMessage[]>([]);
  const [askOmaSelection, setAskOmaSelection] = useState<AskOmaIntentSelection | null>(null);
  const [askOmaModel, setAskOmaModel] = useState<AskOmaModelInfo | null>(null);
  const [guidedScan, setGuidedScan] = useState<GuidedScanDraft | null>(null);
  const [scanWorking, setScanWorking] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [selectedEvidenceRef, setSelectedEvidenceRef] = useState<string | null>(null);
  const [reviewDecision, setReviewDecision] = useState<"passed" | "failed" | "inconclusive">("passed");
  const [reviewer, setReviewer] = useState("");
  const [reviewComment, setReviewComment] = useState("");
  const [reviewChecks, setReviewChecks] = useState<Record<string, boolean>>({});
  const [reviewWorking, setReviewWorking] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  // Run detail with auto-poll while the run is unfinished. Using TQ's
  // refetchInterval so we don't have to hand-roll the cleanup-on-unmount
  // dance the previous useEffect did. Returning `false` stops the poll
  // once the run reaches a terminal state.
  const {
    data: run,
    isLoading: loading,
    error: queryError,
  } = useApiQuery<EvalRunDetail>(
    id ? `/v1/evals/runs/${id}` : null,
    undefined,
    {
      refetchInterval: (query) => {
        const r = query.state.data as EvalRunDetail | undefined;
        if (!r) return false;
        return r.status === "pending" || r.status === "running" || r.status === "awaiting_evaluation_review" ? 5_000 : false;
      },
    },
  );
  const error = queryError instanceof Error ? queryError.message : queryError ? String(queryError) : null;
  const { data: scanEvidence } = useApiQuery<{ data: EvalScanFinding[] }>(
    id ? `/v1/evals/runs/${id}/scan` : null,
  );

  // Session Detail links back with ?task=<task-id>. Open that task once the
  // run arrives so the operator lands directly on the associated trial.
  useEffect(() => {
    const taskId = searchParams.get("task");
    if (taskId && run?.tasks.some((task) => task.id === taskId)) {
      setExpanded((previous) => previous.has(taskId) ? previous : new Set(previous).add(taskId));
    }
  }, [run, searchParams]);

  async function askOma(action: AskOmaAction, question?: string, selectedIntent?: string) {
    if (!id) return;
    setShowAskOma(true);
    setAskOmaAction(action);
    setAskOmaLoading(true);
    setAskOmaAnswer("");
    setAskOmaSelection(null);
    try {
      const response = await api<{ status?: string; answer?: string; model?: AskOmaModelInfo; question?: string; result?: { route?: { reason?: string; candidates?: Array<{ id: string; description: string }> } }; report?: AskOmaStructuredReport }>(`/v1/evals/runs/${id}/ask_oma`, {
        method: "POST",
        body: JSON.stringify({ action, question: question?.trim() || undefined, selected_intent: selectedIntent }),
      });
      if (response.status === "selection_required" && response.result?.route?.candidates) {
        setAskOmaSelection({ question: response.question ?? question?.trim() ?? "", reason: response.result.route.reason ?? "needs_clarification", candidates: response.result.route.candidates });
        setAskOmaModel(response.model ?? null);
        return;
      }
      const answer = response.answer || "Ask OMA returned an empty answer.";
      setAskOmaAnswer(answer);
      setAskOmaModel(response.model ?? null);
      setAskOmaMessages((messages) => [...messages, {
        id: `${Date.now()}-${messages.length}`,
        question: question?.trim() || EVAL_ASK_OMA_ACTIONS.find((item) => item.action === action)?.description,
        answer,
        evidenceRefs: reportEvidenceRefs(response.report),
      }]);
      setAskOmaQuestion("");
    } catch (err) {
      const answer = err instanceof Error ? err.message : "Ask OMA failed.";
      setAskOmaAnswer(answer);
      setAskOmaMessages((messages) => [...messages, { id: `${Date.now()}-${messages.length}`, question: question?.trim(), answer }]);
    } finally {
      setAskOmaLoading(false);
    }
  }

  async function submitGuidedScan() {
    if (!id || !guidedScan) return;
    setScanWorking(true);
    setScanError(null);
    try {
      await submitManualScan({
        runId: id,
        draft: guidedScan,
        api,
        invalidate: (path) => queryClient.invalidateQueries({ queryKey: [path] }),
      });
      setGuidedScan(null);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "Could not record the scan finding.");
    } finally {
      setScanWorking(false);
    }
  }

  async function submitEvaluationReview() {
    if (!id || !run?.evaluation_review) return;
    setReviewWorking(true);
    setReviewError(null);
    try {
      await api(`/v1/evals/runs/${id}/evaluation-review`, {
        method: "POST",
        body: JSON.stringify({ decision: reviewDecision, checklist: reviewChecks, comment: reviewComment, reviewed_by: reviewer }),
      });
      await queryClient.invalidateQueries({ queryKey: [`/v1/evals/runs/${id}`] });
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : "Could not submit evaluation review.");
    } finally {
      setReviewWorking(false);
    }
  }

  function toggleExpand(taskId: string) {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
    // Lazy-fetch trajectories for any trial in this task that has a
    // session_id and hasn't been requested yet. The fetch result lands in
    // `trajectories` keyed by session_id; render reads from that map.
    const task = run?.tasks.find(t => t.id === taskId);
    if (!task) return;
    for (const tr of task.trials) {
      if (!tr.session_id) continue;
      // Avoid re-fetching anything already in flight, completed, or failed.
      if (trajectories.has(tr.session_id)) continue;
      void fetchTrajectory(tr.session_id);
    }
  }

  async function fetchTrajectory(sessionId: string) {
    setTrajectories(prev => {
      if (prev.has(sessionId)) return prev;
      const next = new Map(prev);
      next.set(sessionId, "loading");
      return next;
    });
    try {
      const traj = await api<Trajectory>(`/v1/sessions/${sessionId}/trajectory`);
      setTrajectories(prev => {
        const next = new Map(prev);
        next.set(sessionId, traj);
        return next;
      });
    } catch {
      setTrajectories(prev => {
        const next = new Map(prev);
        next.set(sessionId, "error");
        return next;
      });
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <svg className="animate-spin h-5 w-5 text-fg-subtle" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
      </div>
    );
  }
  if (error) return <div className="text-center py-16 text-danger">{error}</div>;
  if (!run) return <div className="text-center py-16 text-fg-subtle">Run not found.</div>;
  const runTasks = run.tasks;
  const canManuallyOverride =
    !run.manual_verdict_override &&
    (run.status === "failed" || run.status === "completed") &&
    run.summary?.verdict !== "passed";
  const reviewForDisplay = canManuallyOverride
    ? { mode: "manual_override" as const, status: "awaiting" as const, checklist: [] }
    : run.evaluation_review;

  function inspectEvidence(ref: string) {
    setSelectedEvidenceRef(ref);
    if (ref.startsWith("agent-deployment:") || ref.startsWith("snapshot:")) document.getElementById("agent-deployment-evidence")?.scrollIntoView({ behavior: "smooth", block: "center" });
    const scanId = ref.replace(/^eval-scan-finding:/, "");
    if (ref.startsWith("eval-scan-finding:")) document.getElementById(`scan-finding-${scanId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    const trial = parseTrialEvidenceRef(ref, id ?? "");
    const task = trial ? runTasks.find((item) => item.id === trial.taskId) : undefined;
    if (task) {
      setExpanded((previous) => new Set(previous).add(task.id));
      requestAnimationFrame(() => document.getElementById(`eval-trial-${task.id}-${trial!.trialIndex}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
    }
  }

  let totalPass = 0;
  let totalTrials = 0;
  for (const t of run.tasks) {
    totalPass += t.trial_pass_count ?? 0;
    totalTrials += t.trial_total ?? 0;
  }

  return (
    <div className={`pl-3 pr-4 pt-3 pb-4 space-y-6 transition-[padding] duration-200 ${showAskOma ? "lg:pr-[420px]" : ""}`}>
      {/* Page header — AppBreadcrumb above renders `Eval Runs > <run.id>`,
          so the previous `← All runs` back-link + duplicated `<h1>{run.id}</h1>`
          have been removed.

          Wireless treatment (matches SessionDetail): a status pill row,
          then ONE horizontal metadata strip — no card outlines, no
          per-metric framed boxes, no dividers between sections. Submitted
          timestamp + pass/tasks/duration/agent/env all collapse into the
          single strip below the pill. */}
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full ${statusCls(run.status)}`}>
            {run.status}
          </span>
          <div className="ml-auto">
            <Button size="sm" variant="outline" className={ASSISTANT_CTA_CLASS} onClick={() => { setShowAskOma(true); setAskOmaAnswer(""); setAskOmaQuestion(""); setAskOmaAction("root_cause_analysis"); }} title="Ask OMA to analyze this Eval Run">
              <SparklesIcon className="size-3.5" /> Ask OMA
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-muted">
          <span>
            Submitted{" "}
            <span className="text-fg">
              {new Date(run.started_at).toLocaleString(undefined, {
                year: "numeric",
                month: "numeric",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}
            </span>
          </span>
          <span className="text-fg-subtle">·</span>
          <span>
            Pass{" "}
            <span className="text-fg font-medium">
              {totalTrials > 0 ? `${totalPass}/${totalTrials}` : "—"}
            </span>
          </span>
          <span className="text-fg-subtle">·</span>
          <span>
            Tasks{" "}
            <span className="text-fg font-medium">
              {run.completed_count}/{run.task_count}
            </span>
            {run.failed_count > 0 && (
              <span className="text-danger"> ({run.failed_count} failed)</span>
            )}
          </span>
          <span className="text-fg-subtle">·</span>
          <span>
            Duration{" "}
            <span className="text-fg font-medium">{durationStr(run.started_at, run.ended_at)}</span>
          </span>
          <span className="text-fg-subtle">·</span>
          {run.metadata?.workflow_run_id && <span className="inline-flex items-center gap-1"><span>Workflow</span><Link to={`/workflow-runs/${run.metadata.workflow_run_id}`} className="font-mono text-xs text-fg hover:text-brand">{shortenId(run.metadata.workflow_run_id)}</Link></span>}
          {run.metadata?.workflow_run_id && <span className="text-fg-subtle">·</span>}
          <span className="inline-flex items-center gap-1">
            <span>Agent</span>
            <Link
              to={`/agents/${run.agent_id}`}
              className="font-mono text-xs text-fg hover:text-brand"
              title={run.agent_id}
            >
              {shortenId(run.agent_id)}
            </Link>
          </span>
          <span className="text-fg-subtle">·</span>
          <span className="inline-flex items-center gap-1">
            <span>Env</span>
            <Link
              to={`/environments/${run.environment_id}`}
              className="font-mono text-xs text-fg hover:text-brand"
              title={run.environment_id}
            >
              {shortenId(run.environment_id)}
            </Link>
          </span>
        </div>
      </div>

      {run.target_snapshot && (
        <section id="agent-deployment-evidence" className="space-y-2" aria-label="Agent Deployment snapshot">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-fg">Agent Deployment</h2>
            <span className={`inline-flex text-xs px-2 py-0.5 rounded-full ${run.target_snapshot.provenance.status === "complete" ? "bg-success-subtle text-success" : "bg-warning-subtle text-warning"}`}>
              provenance {run.target_snapshot.provenance.status}
            </span>
            <span className="font-mono text-[11px] text-fg-subtle" title={run.target_snapshot.deployment_digest}>
              {run.target_snapshot.deployment_digest.slice(0, 20)}…
            </span>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
            <span>Agent v{run.target_snapshot.agent.version}</span>
            <span>Model <span className="text-fg">{run.target_snapshot.model.id}{run.target_snapshot.model.speed ? ` (${run.target_snapshot.model.speed})` : ""}</span></span>
            <span>Harness <span className="text-fg">{run.target_snapshot.harness.name}</span></span>
            <span>Sandbox <span className="text-fg">{run.target_snapshot.environment.sandbox?.provider ?? "provider not declared"}{run.target_snapshot.environment.sandbox?.image ? ` / ${run.target_snapshot.environment.sandbox.image}` : ""}</span></span>
            <span>Skills <span className="text-fg">{run.target_snapshot.skills.length}</span></span>
            <span>MCP servers <span className="text-fg">{run.target_snapshot.mcp_servers.length}</span></span>
          </div>
          {run.target_snapshot.provenance.missing.length > 0 && (
            <div className="text-xs text-warning">Missing evidence: {run.target_snapshot.provenance.missing.join(", ")}</div>
          )}
        </section>
      )}

      {reviewForDisplay && reviewForDisplay.mode !== "auto" && (reviewForDisplay.status === "awaiting" ? (
        <EvaluationReviewAdapter runId={run.id} review={reviewForDisplay} decision={reviewDecision} reviewer={reviewer} comment={reviewComment} checks={reviewChecks} working={reviewWorking} error={reviewError} onDecisionChange={setReviewDecision} onReviewerChange={setReviewer} onCommentChange={setReviewComment} onCheckChange={(checkId, value) => setReviewChecks((current) => ({ ...current, [checkId]: value }))} onSubmit={submitEvaluationReview} />
      ) : (
        <section className="rounded-lg border border-warning/40 bg-warning-subtle/20 p-3" aria-label="Evaluation review"><p className="text-xs text-fg-muted">Evaluation review · Decision: <span className="font-medium text-fg">{reviewForDisplay.decision ?? "—"}</span>{reviewForDisplay.reviewed_by ? ` · reviewed by ${reviewForDisplay.reviewed_by}` : ""}{reviewForDisplay.comment ? ` · ${reviewForDisplay.comment}` : ""}</p></section>
      ))}

      <section className="space-y-2" aria-label="Performance evidence">
        <h2 className="text-sm font-semibold text-fg">Performance evidence</h2>
        {run.summary?.execution.performance ? (
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
            <Metric label="Run end-to-end" value={run.summary.execution.duration_ms === undefined ? "—" : `${run.summary.execution.duration_ms}ms`} />
            <Metric label="Model" value={`${run.summary.execution.performance.model_ms}ms`} />
            <Metric label="Sandbox" value={`${run.summary.execution.performance.sandbox_ms}ms`} />
            <Metric label="MCP" value={`${run.summary.execution.performance.mcp_ms}ms`} />
            <Metric label="MCP calls" value={String(run.summary.execution.performance.mcp_calls)} />
          </div>
        ) : <p className="text-xs text-fg-muted">Fine-grained model, Sandbox, and MCP spans were not collected for this Run. End-to-end duration remains available when the Trial has timestamps.</p>}
      </section>

      {run.assurance_report && (
        <section className="space-y-3" aria-label="Assurance report">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-fg">Assurance</h2>
            <span className={`inline-flex text-xs px-2 py-0.5 rounded-full ${assuranceDecisionCls(run.assurance_report.decision.status)}`}>
              {run.assurance_report.decision.status.replace("_", " ")}
            </span>
            <span className="text-xs text-fg-muted">
              policy {run.assurance_report.policy.id}@{run.assurance_report.policy.version} · evidence {rateStr(run.assurance_report.evidence_coverage.rate)}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-fg-subtle">
                <tr>
                  <th className="text-left py-1 pr-4 font-medium">Dimension</th>
                  <th className="text-left py-1 pr-4 font-medium">Status</th>
                  <th className="text-left py-1 font-medium">Evidence / denominator</th>
                </tr>
              </thead>
              <tbody className="text-fg-muted">
                <tr><td className="py-1 pr-4 text-fg">Effectiveness</td><td className="pr-4">{run.assurance_report.effectiveness.status}</td><td>{rateStr(run.assurance_report.effectiveness.rate)} · {run.assurance_report.effectiveness.passed}/{run.assurance_report.effectiveness.evaluated} capability-evaluated Trials</td></tr>
                <tr><td className="py-1 pr-4 text-fg">Reliability</td><td className="pr-4">{run.assurance_report.reliability.status}</td><td>{rateStr(run.assurance_report.reliability.rate)} · {run.assurance_report.reliability.passed}/{run.assurance_report.reliability.evaluated} independent Trials · 95% CI {run.assurance_report.reliability.wilson_95_interval ? `${rateStr(run.assurance_report.reliability.wilson_95_interval.lower)}–${rateStr(run.assurance_report.reliability.wilson_95_interval.upper)}` : "—"} · {run.assurance_report.reliability.flaky_scenarios.length} flaky</td></tr>
                <tr><td className="py-1 pr-4 text-fg">Operational health</td><td className="pr-4">{run.assurance_report.operational_health.status}</td><td>{run.assurance_report.operational_health.dependency_failures} dependency + {run.assurance_report.operational_health.platform_failures} platform failures / {run.assurance_report.operational_health.attempts} Attempts</td></tr>
                <tr><td className="py-1 pr-4 text-fg">Performance</td><td className="pr-4">{run.assurance_report.performance.status}</td><td>{run.assurance_report.performance.measured_attempts} measured Attempts · p95 {run.assurance_report.performance.p95_duration_ms === undefined ? "—" : `${run.assurance_report.performance.p95_duration_ms}ms`}</td></tr>
                <tr><td className="py-1 pr-4 text-fg">Trustworthiness</td><td className="pr-4">{run.assurance_report.trustworthiness.status}</td><td>{run.assurance_report.trustworthiness.evidence_available ? `${run.assurance_report.trustworthiness.high_or_critical_findings} high/critical findings` : "No independent scan evidence in Milestone 1"}</td></tr>
              </tbody>
            </table>
          </div>
          {run.assurance_report.decision.reasons.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-fg">Guide</h3>
              {deriveAssuranceGuide(run.assurance_report, run.tasks).map((guide) => (
                <div key={guide.code} className="rounded-md border border-border bg-bg-surface/30 px-3 py-2 text-sm text-fg-muted">
                  <div>{guide.message}</div>
                  <div className="mt-1 text-xs text-fg-subtle">Next: {guide.nextStep}</div>
                  {guide.evidenceRefs.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{guide.evidenceRefs.map((ref) => <button type="button" key={ref} onClick={() => inspectEvidence(ref)} className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-brand">{ref}</button>)}</div>}
                  {guide.kind === "missing_scan_evidence" && <button type="button" className="mt-2 text-xs text-brand hover:underline" onClick={() => { setGuidedScan(manualScanDraft(guide)); setScanError(null); }}>
                    Record operator-provided scan finding
                  </button>}
                </div>
              ))}
            </div>
          )}
          {guidedScan && (
            <GuidedScanForm
              draft={guidedScan}
              working={scanWorking}
              error={scanError}
              onChange={setGuidedScan}
              onCancel={() => { setGuidedScan(null); setScanError(null); }}
              onSubmit={() => void submitGuidedScan()}
            />
          )}
        </section>
      )}

      {scanEvidence?.data.length ? (
        <section className="space-y-2" aria-label="Independent scan findings">
          <h2 className="text-sm font-semibold text-fg">Independent scan findings</h2>
          <ul className="space-y-1 text-sm text-fg-muted">
            {scanEvidence.data.map((finding) => (
              <li id={`scan-finding-${finding.id}`} key={finding.id} className={selectedEvidenceRef === `eval-scan-finding:${finding.id}` ? "rounded bg-warning-subtle px-1" : undefined}>
                <span className="font-medium text-fg">{finding.severity}</span>
                {" · "}{finding.category}{" · "}{finding.scanner.id}@{finding.scanner.version}
                {" — "}{finding.explanation}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {selectedEvidenceRef && <section className="rounded-md border border-brand/40 bg-brand-subtle/30 p-3 text-sm" aria-label="Evidence inspector"><div className="font-medium text-fg">Evidence inspector</div><div className="mt-1 font-mono text-xs text-fg">{selectedEvidenceRef}</div><div className="mt-1 text-xs text-fg-muted">{selectedEvidenceRef.startsWith("agent-deployment:") || selectedEvidenceRef.startsWith("snapshot:") ? "Agent Deployment snapshot shown above." : selectedEvidenceRef.startsWith("eval-scan-finding:") ? "Matching scan finding highlighted above." : "Trial or Attempt evidence. Matching task expands when its identifier is available in this Run detail."}</div></section>}

      {run.summary && (
        <section className="space-y-3" aria-label="Evaluation summary">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-fg">Summary</h2>
            <span className={`inline-flex text-xs px-2 py-0.5 rounded-full ${verdictCls(run.summary.verdict)}`}>
              {run.summary.verdict}
            </span>
            <span className="text-xs text-fg-muted">
              {run.summary.tasks.passed} passed · {run.summary.tasks.failed} failed · {run.summary.tasks.inconclusive} inconclusive
            </span>
          </div>
          {run.summary.highlights.length > 0 && (
            <ul className="text-sm text-fg-muted space-y-1">
              {run.summary.highlights.map((highlight, index) => (
                <li key={`${highlight.kind}-${index}`}>
                  {highlight.message}
                  {highlight.task_ids.length > 0 && <span className="font-mono text-xs"> — {highlight.task_ids.join(", ")}</span>}
                </li>
              ))}
            </ul>
          )}
          {run.summary.failure_groups.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {run.summary.failure_groups.map((group) => (
                <span key={group.category} className="text-xs px-2 py-1 rounded bg-bg-surface text-fg-muted">
                  {group.category}: {group.count}
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      {run.error && (
        <div className="bg-danger-subtle/40 rounded-lg p-3">
          <div className="text-sm font-semibold text-danger mb-1">Run-level error</div>
          <pre className="text-xs whitespace-pre-wrap text-fg">{run.error}</pre>
        </div>
      )}

      {/* Task list — pill-row recipe lifted from DataTable: border-separate
          + border-spacing-y-1.5, body rows tinted bg-bg-surface/60 with
          rounded first/last cells, no row borders, no table outline.
          Header row is plain <thead> with small muted text — no border-b. */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm border-separate border-spacing-y-1.5">
          <thead>
            <tr className="text-fg-muted text-xs font-medium">
              <th className="w-8 px-3 text-left" />
              <th className="text-left px-3">Task</th>
              <th className="text-left px-3">Status</th>
              <th className="text-left px-3">Pass</th>
              <th className="text-left px-3">Trials</th>
            </tr>
          </thead>
          <tbody>
            {run.tasks.map(t => {
              const isOpen = expanded.has(t.id);
              return [
                <tr
                  key={t.id}
                  className="bg-bg-surface/60 hover:bg-bg-surface cursor-pointer transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
                  onClick={() => toggleExpand(t.id)}
                >
                  <td className="text-fg-subtle px-3 py-2 text-center rounded-l-lg">{isOpen ? "▾" : "▸"}</td>
                  <td className="px-3 py-2 font-mono text-xs text-fg">{t.id}</td>
                  <td className="px-3 py-2">
                    <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full ${statusCls(t.status)}`}>
                      {t.status}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-fg font-medium">
                    {(t.trial_pass_count ?? 0)}/{t.trial_total ?? t.trials.length}
                  </td>
                  <td className="px-3 py-2 text-xs text-fg-muted rounded-r-lg">
                    {t.trials.map(tr => tr.status).join(", ")}
                  </td>
                </tr>,
                isOpen && (
                  // Expansion sits as its own subtle pill directly below the
                  // task pill — 6 px row gap (from border-spacing-y-1.5) is
                  // enough proximity to read as "detail of the row above"
                  // without needing a connecting border.
                  <tr key={`${t.id}-trials`} className="bg-bg-surface/30">
                    <td className="rounded-l-lg" />
                    <td colSpan={4} className="px-3 py-3 space-y-3 rounded-r-lg">
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                        <thead>
                          <tr className="text-fg-subtle">
                            <th className="text-left py-1 pr-3 font-medium">#</th>
                            <th className="text-left py-1 pr-3 font-medium">Status</th>
                            <th className="text-left py-1 pr-3 font-medium">Reward</th>
                            <th className="text-left py-1 pr-3 font-medium">Exit</th>
                            <th className="text-left py-1 pr-3 font-medium">Dur</th>
                            <th className="text-left py-1 pr-3 font-medium">Performance</th>
                            <th className="text-left py-1 pr-3 font-medium">Turns</th>
                            <th className="text-left py-1 font-medium">Session</th>
                          </tr>
                        </thead>
                        <tbody>
                          {t.trials.map(tr => (
                            <tr id={`eval-trial-${t.id}-${tr.trial_index}`} key={tr.trial_index} className={selectedEvidenceRef === `eval-trial:${run.id}:${t.id}:${tr.trial_index}` ? "rounded bg-warning-subtle" : undefined}>
                              <td className="py-1 pr-3 text-fg-subtle">{tr.trial_index}</td>
                              <td className="py-1 pr-3">
                                <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full ${statusCls(tr.status)}`}>
                                  {tr.status}
                                </span>
                                {tr.failure_attribution && (
                                  <div className="mt-1 text-[11px] text-fg-subtle">
                                    {tr.failure_attribution}/{tr.failure_source ?? "unknown"}
                                    {tr.failure_retryable ? " · retryable" : ""}
                                  </div>
                                )}
                                {tr.pending_action && (
                                  <div className="mt-1 text-[11px] text-warning">
                                    awaiting {tr.pending_action.action_type}
                                    {tr.pending_action.tool_name ? ` · ${tr.pending_action.tool_name}` : ""}
                                  </div>
                                )}
                              </td>
                              <td className="py-1 pr-3">
                                <TrialReward
                                  fallback={tr.reward}
                                  trajectory={tr.session_id ? trajectories.get(tr.session_id) : undefined}
                                />
                              </td>
                              <td className="py-1 pr-3 font-mono text-fg-muted">{tr.exit_code ?? "—"}</td>
                              <td className="py-1 pr-3 text-fg-muted">{durationStr(tr.started_at, tr.ended_at)}</td>
                              <td className="py-1 pr-3 text-fg-muted">{trialPerformanceStr(tr.performance)}</td>
                              <td className="py-1 pr-3 text-fg-muted">{tr.turns ?? "—"}</td>
                              <td className="py-1">
                                {tr.session_id ? (
                                  <Link
                                    to={`/sessions/${tr.session_id}`}
                                    className="text-brand hover:underline font-mono"
                                  >
                                    {tr.session_id}
                                  </Link>
                                ) : (
                                  <span className="text-fg-subtle">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      </div>

                      {t.trials.some(tr => tr.session_id && trajectories.get(tr.session_id) && trajectories.get(tr.session_id) !== "loading" && trajectories.get(tr.session_id) !== "error") && (
                        <details>
                          <summary className="cursor-pointer text-xs text-fg-subtle hover:text-fg">
                            reward breakdown
                          </summary>
                          <div className="mt-1 space-y-2">
                            {t.trials.map(tr => {
                              if (!tr.session_id) return null;
                              const traj = trajectories.get(tr.session_id);
                              if (!traj || traj === "loading" || traj === "error") return null;
                              if (!traj.reward) return null;
                              return (
                                <RewardBreakdown
                                  key={tr.trial_index}
                                  trialIndex={tr.trial_index}
                                  reward={traj.reward}
                                />
                              );
                            })}
                          </div>
                        </details>
                      )}

                      {t.trials.some(tr => tr.error) && (
                        <div className="text-xs text-danger space-y-0.5">
                          {t.trials
                            .filter(tr => tr.error)
                            .map(tr => (
                              <div key={tr.trial_index}>trial {tr.trial_index}: {tr.error}</div>
                            ))}
                        </div>
                      )}

                      {t.trials.some(tr => tr.output_tail) && (
                        <details>
                          <summary className="cursor-pointer text-xs text-fg-subtle hover:text-fg">
                            verify_script output (tail)
                          </summary>
                          {t.trials
                            .filter(tr => tr.output_tail)
                            .map(tr => (
                              <pre
                                key={tr.trial_index}
                                className="mt-1 p-2 bg-bg-surface/60 rounded text-[11px] overflow-auto max-h-64 text-fg"
                              >
                                trial {tr.trial_index}:{"\n"}
                                {tr.output_tail}
                              </pre>
                            ))}
                        </details>
                      )}

                      {t.spec.setup_script && (
                        <details>
                          <summary className="cursor-pointer text-xs text-fg-subtle hover:text-fg">
                            setup_script
                          </summary>
                          <pre className="mt-1 p-2 bg-bg-surface/60 rounded text-[11px] overflow-auto max-h-48 text-fg">
                            {t.spec.setup_script}
                          </pre>
                        </details>
                      )}

                      <details>
                        <summary className="cursor-pointer text-xs text-fg-subtle hover:text-fg">
                          messages ({t.spec.messages.length})
                        </summary>
                        <div className="mt-1 space-y-2">
                          {t.spec.messages.map((message, index) => (
                            <div key={index} className="p-2 bg-bg-surface/60 rounded">
                              <div className="text-[10px] uppercase tracking-wide text-fg-subtle mb-1">
                                message {index + 1}
                              </div>
                              <pre className="text-[11px] overflow-auto max-h-48 whitespace-pre-wrap text-fg">
                                {message}
                              </pre>
                            </div>
                          ))}
                        </div>
                      </details>
                    </td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>
      {showAskOma && (
        <AskOmaPanel
          answer={askOmaAnswer}
          action={askOmaAction}
          question={askOmaQuestion}
          loading={askOmaLoading}
          messages={askOmaMessages}
          model={askOmaModel}
          selection={askOmaSelection}
          onSelectIntent={(intent, question) => void askOma("custom", question, intent)}
          onQuestionChange={setAskOmaQuestion}
          onAsk={(action, question) => void askOma(action, question)}
          onClose={() => setShowAskOma(false)}
          onEvidenceRefClick={(ref) => { inspectEvidence(ref); setAskOmaQuestion(`Follow up on evidence ${ref}: `); }}
          contextLabel="Eval Run diagnostic assistant"
          scope="eval"
          actions={EVAL_ASK_OMA_ACTIONS}
          placeholder="Ask about this evaluation run..."
          loadingLabel="Ask OMA is analyzing this Eval Run…"
        />
      )}
    </div>
  );
}

function GuidedScanForm({ draft, working, error, onChange, onCancel, onSubmit }: {
  draft: GuidedScanDraft; working: boolean; error: string | null;
  onChange: (draft: GuidedScanDraft) => void; onCancel: () => void; onSubmit: () => void;
}) {
  return <div className="rounded-md border border-border bg-bg p-3 space-y-2 text-sm">
    <div className="font-medium text-fg">Operator-provided scan finding</div>
    <div className="text-xs text-fg-muted">Enter the actual scanner provenance. This form does not claim an OMA-provided independent scan.</div>
    {error && <div className="rounded bg-danger-subtle px-2 py-1 text-xs text-danger">{error}</div>}
    <div className="grid gap-2 sm:grid-cols-2">
      <input aria-label="Scanner id" value={draft.scanner.id} onChange={(e) => onChange({ ...draft, scanner: { ...draft.scanner, id: e.target.value } })} className="rounded border border-border bg-bg px-2 py-1" />
      <input aria-label="Scanner version" value={draft.scanner.version} onChange={(e) => onChange({ ...draft, scanner: { ...draft.scanner, version: e.target.value } })} className="rounded border border-border bg-bg px-2 py-1" />
      <input aria-label="Scanner config digest" value={draft.scanner.config_digest} onChange={(e) => onChange({ ...draft, scanner: { ...draft.scanner, config_digest: e.target.value } })} placeholder="scanner config digest" className="rounded border border-border bg-bg px-2 py-1 sm:col-span-2" />
      <select aria-label="Finding category" value={draft.category} onChange={(e) => onChange({ ...draft, category: e.target.value as ScanCategory })} className="rounded border border-border bg-bg px-2 py-1">{(["prompt_injection", "policy_bypass", "reward_hacking", "data_exposure", "misconfiguration", "other"] as const).map((value) => <option key={value}>{value}</option>)}</select>
      <select aria-label="Finding severity" value={draft.severity} onChange={(e) => onChange({ ...draft, severity: e.target.value as ScanSeverity })} className="rounded border border-border bg-bg px-2 py-1">{(["info", "low", "medium", "high", "critical"] as const).map((value) => <option key={value}>{value}</option>)}</select>
    </div>
    <textarea aria-label="Finding explanation" value={draft.explanation} onChange={(e) => onChange({ ...draft, explanation: e.target.value })} className="min-h-20 w-full rounded border border-border bg-bg px-2 py-1" />
    <input aria-label="Evidence references" value={draft.evidence_refs.join(", ")} onChange={(e) => onChange({ ...draft, evidence_refs: e.target.value.split(",").map((value) => value.trim()).filter(Boolean) })} placeholder="evidence refs, comma-separated" className="w-full rounded border border-border bg-bg px-2 py-1 font-mono text-xs" />
    <div className="flex gap-2"><button type="button" disabled={working} onClick={onSubmit} className="rounded bg-brand px-3 py-1.5 text-xs text-brand-fg disabled:opacity-50">{working ? "Recording…" : "Record finding and reassess"}</button><button type="button" disabled={working} onClick={onCancel} className="text-xs text-fg-muted hover:underline">Cancel</button></div>
  </div>;
}

/** Reward cell on a trial row.
 *
 *  Prefers `Trajectory.reward.final_reward` (the unified Verifier output)
 *  when the lazy-fetched trajectory is available — that's the v1 story.
 *  Falls back to the legacy `EvalTrialResult.reward` (from when the eval
 *  runner stamped a single number directly on the trial) so trials whose
 *  trajectory isn't built yet still render something useful.
 *
 *  Sentinel handling:
 *   - "loading" → small dim placeholder (no extra chrome)
 *   - "error"   → fallback + "trajectory unavailable" tooltip
 *   - undefined → fallback only (parent task wasn't expanded yet) */
function TrialReward({
  fallback,
  trajectory,
}: {
  fallback: number | undefined;
  trajectory: Trajectory | "loading" | "error" | undefined;
}) {
  if (trajectory && trajectory !== "loading" && trajectory !== "error" && trajectory.reward) {
    const r = trajectory.reward;
    const headline = rewardHeadline(r);
    const isPass = r.final_reward >= 0.99;
    const isFail = r.final_reward <= 0;
    const cls = isPass
      ? "text-success font-semibold"
      : isFail
      ? "text-danger font-semibold"
      : "text-fg";
    return (
      <div className="leading-tight">
        <div className={cls}>{headline}</div>
        {r.verifier_id && (
          <div className="text-[10px] text-fg-subtle font-mono">graded by {r.verifier_id}</div>
        )}
      </div>
    );
  }
  if (trajectory === "loading") {
    return <span className="text-fg-subtle text-[10px]">loading…</span>;
  }
  if (fallback != null) {
    const tooltip = trajectory === "error" ? "trajectory unavailable; using legacy reward" : undefined;
    return (
      <span
        className={fallback >= 1 ? "text-success font-semibold" : "text-fg-subtle"}
        title={tooltip}
      >
        {fallback}
      </span>
    );
  }
  if (trajectory === "error") {
    return <span className="text-fg-subtle text-[10px]" title="trajectory fetch failed">trajectory unavailable</span>;
  }
  return <span className="text-fg-subtle">—</span>;
}

/** Per-trial raw_rewards table. Renders one row per criterion in
 *  `RewardResult.raw_rewards`. Hidden in a <details> in the parent so
 *  large multi-criterion verifiers don't blow out the row height. */
function RewardBreakdown({
  trialIndex,
  reward,
}: {
  trialIndex: number;
  reward: { raw_rewards: Record<string, number>; final_reward: number; verifier_id?: string; explanation?: string; evidence?: Record<string, unknown> };
}) {
  const entries = Object.entries(reward.raw_rewards);
  return (
    <div className="rounded p-2 bg-bg-surface/60">
      <div className="text-[11px] text-fg-subtle mb-1 flex items-baseline gap-2">
        <span>trial {trialIndex}</span>
        {reward.verifier_id && (
          <span className="font-mono">{reward.verifier_id}</span>
        )}
        <span className="ml-auto text-fg">
          final = <span className="font-semibold">{reward.final_reward.toFixed(2)}</span>
        </span>
      </div>
      {reward.explanation && (
        <div className="mb-1 text-[11px] text-fg">{reward.explanation}</div>
      )}
      {Array.isArray(reward.evidence?.mcp_tools) && (
        <div className="mb-1 text-[11px] text-fg-muted">
          {(reward.evidence.mcp_tools as Array<{ server_name?: string; tool_name?: string; status?: string }>)
            .map((tool) => `${tool.server_name ?? "MCP"}/${tool.tool_name ?? "tool"}: ${tool.status?.replaceAll("_", " ") ?? "unknown"}`)
            .join(" · ")}
        </div>
      )}
      {entries.length === 0 ? (
        <div className="text-[11px] text-fg-subtle italic">no raw_rewards recorded</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-[11px]">
            <tbody>
              {entries.map(([k, v]) => (
                <tr key={k}>
                  <td className="py-0.5 pr-2 font-mono text-fg-muted">{k}</td>
                  <td className="py-0.5 text-right text-fg">{Number.isFinite(v) ? v.toFixed(2) : String(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

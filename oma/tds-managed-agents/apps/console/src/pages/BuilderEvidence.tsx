import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import type {
  BuilderEvidenceDiscussion, BuilderEvidenceDiscussionEvidence, BuilderEvidenceDiscussionSummary, BuilderEvidencePreview, BuilderEvidenceSource,
  BuilderEvidenceSubmissionInput, BuilderEvidenceTurn,
} from "@open-managed-agents/api-types";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Page } from "../components/Page";
import { ApiError, useApi } from "../lib/api";
import { useInfiniteApiQuery } from "../lib/useApiQuery";
import { BuilderImprovementPanel } from "./BuilderImprovementPanel";
import { collectedArtifactPreview, OutputDownloadLink } from "./session-detail/Panels";

const endpoint = "/v1/oma/ask_oma/builder/evidence";
const discussionPath = (id: string) => endpoint + "/discussions/" + encodeURIComponent(id);

function EvidencePage({ title, children }: { title: string; children: ReactNode }) {
  return <Page className="max-w-4xl space-y-5 py-5">
    <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
    {children}
  </Page>;
}

function EvidenceExcerpt({ text, truncated }: { text: string; truncated: boolean }) {
  return <>
    {text && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-fg">{text}</p>}
    {truncated && <p className="mt-1 text-xs text-fg-muted">Excerpt truncated.</p>}
  </>;
}

function Limitations({ values }: { values: string[] }) {
  if (!values.length) return null;
  return <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
    {values.map((value) => <li key={value}>{value}</li>)}
  </ul>;
}

function ExecutionLogDetails({ evidence }: { evidence: BuilderEvidenceDiscussionEvidence }) {
  if (evidence.trajectory.length === 0) return null;
  return <details className="rounded-md border border-border p-3">
    <summary className="cursor-pointer text-sm font-semibold">Execution logs ({evidence.trajectory.length})</summary>
    <p className="mt-2 text-sm text-fg-muted">These excerpts show steps and tool results from the Session. Tool inputs and non-text content are excluded.</p>
    <ul className="mt-3 space-y-2">
      {evidence.trajectory.map((event) => <li key={event.seq} className="rounded-md bg-bg-surface/30 p-3 text-sm">
        <p className="font-medium">{event.type.replaceAll(".", " ")}</p>
        <EvidenceExcerpt {...event} />
      </li>)}
    </ul>
  </details>;
}

type EvidenceSelection = {
  response: boolean;
  artifacts: string[];
  feedback: boolean;
  onResponse: (selected: boolean) => void;
  onArtifact: (id: string, selected: boolean) => void;
  onFeedback: (selected: boolean) => void;
};

function EvidenceDetails({ evidence, selection }: { evidence: BuilderEvidenceDiscussionEvidence | BuilderEvidencePreview; selection?: EvidenceSelection }) {
  return <div className="space-y-4">
    <div className="space-y-1">
      <Link className="text-sm text-info hover:underline" to={`/sessions/${encodeURIComponent(evidence.session_id)}#session-event-${evidence.response_seq}`}>
        Open original Session
      </Link>
      <p className="text-sm text-fg-muted">
        {evidence.agent_id ?? "Agent unavailable"} · {evidence.agent_version === null ? "Version unavailable" : `Version ${evidence.agent_version}`}
      </p>
      <p className="text-sm text-fg-muted">Environment · {evidence.environment_id ?? "Unavailable"}</p>
    </div>
    {evidence.response && <section className="rounded-md border border-border p-3">
      <div className="flex items-center gap-2">
        {selection && <input aria-label="Include Agent reply" type="checkbox" checked={selection.response}
          onChange={(change) => selection.onResponse(change.target.checked)} />}
        <h2 className="text-sm font-semibold">Agent reply #{evidence.response_seq}</h2>
      </div>
      <EvidenceExcerpt {...evidence.response} />
    </section>}
    {evidence.artifacts.length > 0 && <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">Artifacts</legend>
      {evidence.artifacts.map((artifact) => artifact.status === "available" ? (
        <div key={artifact.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3 text-sm">
          {selection ? <label className="flex items-center gap-2">
            <input type="checkbox" checked={selection.artifacts.includes(artifact.id)}
              onChange={(change) => selection.onArtifact(artifact.id, change.target.checked)} />
            {artifact.filename}
          </label> : <span>{artifact.filename}</span>}
          <OutputDownloadLink className="text-info hover:underline" filename={artifact.filename}
            href={collectedArtifactPreview(evidence.session_id, artifact).downloadPath}>
            Download
          </OutputDownloadLink>
        </div>
      ) : <p key={artifact.id} className="text-sm text-fg-muted">Artifact unavailable or expired.</p>)}
    </fieldset>}
    {evidence.feedback && <section className="rounded-md border border-border p-3 text-sm">
      {selection ? <label className="flex items-center gap-2">
        <input type="checkbox" checked={selection.feedback} onChange={(change) => selection.onFeedback(change.target.checked)} />
        Include my feedback
      </label> : <h2 className="font-semibold">Feedback from the submitter</h2>}
      <p className="mt-1 text-fg-muted">{evidence.feedback.rating === "helpful" ? "Helpful" : "Unhelpful"}</p>
      {evidence.feedback.reason && <p className="whitespace-pre-wrap break-words">{evidence.feedback.reason}</p>}
    </section>}
    {selection && evidence.limitations.length > 0
      ? <details className="text-sm text-fg-muted">
        <summary className="cursor-pointer">Evidence availability details</summary>
        <Limitations values={evidence.limitations} />
      </details>
      : <Limitations values={evidence.limitations} />}
  </div>;
}

function suggestedFocusAreas(evidence: BuilderEvidencePreview) {
  const response = evidence.response?.text.toLowerCase() ?? "";
  const suggestions: string[] = [];
  const chinese = /[\u3400-\u9fff]/.test(response);
  if (chinese) {
    if (/(错误|失败|超时|404|403|无法|未能)/.test(response)) suggestions.push("排查执行失败或工具调用问题");
    if (/(缺少|遗漏|不完整|不全|未包含)/.test(response)) suggestions.push("补全结果中缺少的内容");
    if (/(无法验证|不能确认|不确定|无法判断|无法读取)/.test(response)) suggestions.push("改进信息收集和结论可信度");
    if (evidence.artifacts.some((artifact) => artifact.status === "available")) suggestions.push("检查并改进生成的文件");
    suggestions.push("提高结果准确性", "按要求调整输出格式");
  } else {
    if (/\b(error|failed|failure|404|403|timeout|timed out|unable to|could not)\b/.test(response)) {
      suggestions.push("Diagnose the execution or tool failure");
    }
    if (/\b(missing|omitted|incomplete|partial|not enough|no .*found)\b/.test(response)) {
      suggestions.push("Make the result more complete");
    }
    if (/\b(cannot verify|can't verify|unable to verify|uncertain|not sure|could not confirm)\b/.test(response)) {
      suggestions.push("Improve evidence gathering and confidence");
    }
    if (evidence.artifacts.some((artifact) => artifact.status === "available")) {
      suggestions.push("Review and improve the generated file");
    }
    suggestions.push("Improve accuracy", "Match the requested format");
  }
  return [...new Set(suggestions)].slice(0, 4);
}

export function BuilderEvidenceSubmission() {
  const [params] = useSearchParams();
  const session_id = params.get("session_id") ?? "";
  const response_seq = Number(params.get("response_seq"));
  return <EvidencePage title="Discuss Session evidence in Builder">
    {session_id && Number.isSafeInteger(response_seq) && response_seq > 0
      ? <EvidenceSubmissionForm key={`${session_id}:${response_seq}`} source={{ session_id, response_seq }} />
      : <p role="alert" className="text-sm text-danger">Open a reply in a Session to select evidence.</p>}
  </EvidencePage>;
}

function EvidenceSubmissionForm({ source }: { source: BuilderEvidenceSource }) {
  const { api } = useApi();
  const navigate = useNavigate();
  const { session_id, response_seq } = source;
  const [preview, setPreview] = useState<BuilderEvidencePreview | null>(null);
  const [reason, setReason] = useState("");
  const [includeResponse, setIncludeResponse] = useState(true);
  const [trace, setTrace] = useState<number[]>([]);
  const [artifacts, setArtifacts] = useState<string[]>([]);
  const [includeFeedback, setIncludeFeedback] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void api<BuilderEvidencePreview>(endpoint + "/preview", {
      method: "POST", body: JSON.stringify({ session_id, response_seq }), signal: controller.signal, quiet: true,
    }).then((result) => {
      if (controller.signal.aborted) return;
      setPreview(result);
      setTrace((previous) => previous.filter((seq) => result.trajectory.some((event) => event.seq === seq)));
      setArtifacts((previous) => previous.filter((id) => result.artifacts.some((item) => item.id === id && item.status === "available")));
      if (!result.feedback) setIncludeFeedback(false);
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) {
        setPreview(null);
        setError(failure.message);
      }
    });
    return () => controller.abort();
  }, [api, session_id, response_seq, refresh]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting || !preview || !reason.trim()) return;
    setSubmitting(true);
    setError("");
    const input: BuilderEvidenceSubmissionInput = {
      ...source, reason: reason.trim(), include_response: includeResponse,
      trace_seqs: trace, artifact_ids: artifacts, include_feedback: includeFeedback,
    };
    try {
      const result = await api<BuilderEvidenceDiscussion>(endpoint + "/discussions", {
        method: "POST", body: JSON.stringify(input), quiet: true,
      });
      navigate(`/agents/evidence/${encodeURIComponent(result.id)}`, { replace: true });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not submit evidence.");
      if (failure instanceof ApiError && [404, 422].includes(failure.status)) {
        setPreview(null);
        setRefresh((value) => value + 1);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return <form className="space-y-4" onSubmit={(event) => void submit(event)}>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {!preview && !error && <p role="status" className="text-sm text-fg-muted">Loading Session evidence…</p>}
    {preview && <>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">What would you like to improve?</h2>
        <p className="text-sm text-fg-muted">Describe what was wrong or what you expected. Builder will use your notes to discuss changes to the Agent.</p>
        <div className="flex flex-wrap gap-2" aria-label="Suggested improvement areas">
          {suggestedFocusAreas(preview).map((suggestion) => <Button key={suggestion} type="button" variant="outline" size="sm"
            onClick={() => setReason((current) => current.trim() ? `${current.trim()}\n${suggestion}` : suggestion)}>
            {suggestion}
          </Button>)}
        </div>
        <label className="block space-y-2 text-sm font-semibold">
          What should Builder look into?
          <Textarea rows={4} value={reason} maxLength={4000} onChange={(event) => setReason(event.target.value)} />
        </label>
      </section>
      <section className="space-y-2">
        <h2 className="text-base font-semibold">Choose what to share</h2>
        <p className="text-sm text-fg-muted">The Agent reply is selected by default. Add any generated files that help explain the issue.</p>
      </section>
      <EvidenceDetails evidence={preview} selection={{
        response: includeResponse, artifacts, feedback: includeFeedback,
        onResponse: setIncludeResponse,
        onArtifact: (id, selected) => setArtifacts((values) => selected ? [...values, id] : values.filter((value) => value !== id)),
        onFeedback: setIncludeFeedback,
      }} />
      {preview.trajectory.length > 0 && <details className="rounded-md border border-border p-3">
        <summary className="cursor-pointer text-sm font-semibold">Include execution logs (optional)</summary>
        <p className="mt-2 text-sm text-fg-muted">Execution logs show the tools and steps the Agent used. They can help Builder diagnose tool or workflow problems; you do not need to read them.</p>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={trace.length > 0} onChange={(change) => setTrace(change.target.checked ? preview.trajectory.map((event) => event.seq) : [])} />
          Include execution logs for this reply
        </label>
        {trace.length > 0 && <p className="mt-2 text-xs text-fg-muted">{trace.length} log entries will be shared. Tool inputs and non-text content are excluded.</p>}
      </details>}
      {preview.feedback && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={includeFeedback} onChange={(change) => setIncludeFeedback(change.target.checked)} />
        Include my earlier feedback
      </label>}
      <p className="text-sm text-fg-muted">
        Sharing: {includeResponse ? "Agent reply" : "no Agent reply"}
        {artifacts.length > 0 ? ` · ${artifacts.length} Artifact${artifacts.length === 1 ? "" : "s"}` : ""}
        {trace.length > 0 ? " · execution logs" : ""}
        {includeFeedback ? " · earlier feedback" : ""}
      </p>
      <Button type="submit" disabled={!reason.trim() || submitting}>
        {submitting ? "Submitting…" : "Submit and open discussion"}
      </Button>
    </>}
  </form>;
}

export function BuilderEvidenceDetail() {
  const { discussionId } = useParams();
  return <EvidencePage title="Builder evidence discussion">
    {discussionId && <EvidenceDiscussion key={discussionId} id={discussionId} />}
  </EvidencePage>;
}

function EvidenceDiscussion({ id }: { id: string }) {
  const { api } = useApi();
  const [discussion, setDiscussion] = useState<BuilderEvidenceDiscussion | null>(null);
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState<BuilderEvidenceTurn | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void api<BuilderEvidenceDiscussion>(discussionPath(id), { signal: controller.signal, quiet: true }).then((result) => {
      if (controller.signal.aborted) return;
      setDiscussion(result);
      setQuestion((value) => value || result.reason);
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) {
        setDiscussion(null);
        setError(failure.message);
      }
    });
    return () => controller.abort();
  }, [api, id, refresh]);

  async function handle(mutatingAction: "claim" | "discuss") {
    if (working) return;
    setWorking(true);
    setError("");
    setReply(null);
    try {
      if (mutatingAction === "claim") {
        setDiscussion(await api<BuilderEvidenceDiscussion>(discussionPath(id) + "/claim", { method: "PUT", quiet: true }));
      } else {
        setReply(await api<BuilderEvidenceTurn>(discussionPath(id) + "/turns", {
          method: "POST", body: JSON.stringify({ message: question.trim() }), quiet: true,
        }));
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not update discussion.");
      if (failure instanceof ApiError && [404, 409].includes(failure.status)) {
        setDiscussion(null);
        setRefresh((value) => value + 1);
      }
    } finally {
      setWorking(false);
    }
  }

  return <>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {!discussion && !error && <p role="status" className="text-sm text-fg-muted">Loading discussion…</p>}
    {discussion && <>
      <div className="space-y-2">
        <h2 className="text-sm font-semibold">Submitted question</h2>
        <p className="whitespace-pre-wrap break-words text-sm">{discussion.reason}</p>
        <p className="text-sm text-fg-muted">{discussion.claimed_by && !discussion.can_claim ? "A maintainer has taken over." : "Awaiting maintainer review."}</p>
        {discussion.can_claim && <Button type="button" variant="outline" size="sm" disabled={working}
          onClick={() => void handle("claim")}>Take over discussion</Button>}
      </div>
      {discussion.evidence
        ? <EvidenceDetails evidence={discussion.evidence} />
        : <p role="status" className="text-sm text-fg-muted">{discussion.unavailable_reason}</p>}
      {discussion.evidence && <ExecutionLogDetails evidence={discussion.evidence} />}
      {discussion.can_discuss && <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        void handle("discuss");
      }}>
        <label className="block space-y-2 text-sm font-semibold">
          Ask Builder about this evidence
          <Textarea value={question} maxLength={4000} rows={3} onChange={(event) => setQuestion(event.target.value)} />
        </label>
        <Button type="submit" disabled={working || !question.trim()}>{working ? "Working…" : "Ask Builder"}</Button>
      </form>}
      {reply && <section className="space-y-2 rounded-md border border-border p-3">
        <h2 className="text-sm font-semibold">Builder reply</h2>
        <p className="whitespace-pre-wrap break-words text-sm">{reply.reply}</p>
        <Limitations values={reply.limitations} />
      </section>}
      {discussion.agent_id && discussion.evidence && discussion.can_discuss && discussion.claimed_by
        && <BuilderImprovementPanel path={discussionPath(id) + "/improvement"} />}
    </>}
  </>;
}

export function BuilderEvidenceList() {
  const { id } = useParams();
  const list = useInfiniteApiQuery<BuilderEvidenceDiscussionSummary>(endpoint + "/discussions", {
    params: { agent_id: id }, enabled: !!id, cursorParam: "after_id",
  });
  return <EvidencePage title="Builder evidence discussions">
    {list.error && <p role="alert" className="text-sm text-danger">{list.error}</p>}
    {list.isLoading && <p role="status" className="text-sm text-fg-muted">Loading discussions…</p>}
    {!list.isLoading && !list.error && list.items.length === 0 && <p className="text-sm text-fg-muted">No accessible discussions for this Agent.</p>}
    <ul className="space-y-2">
      {list.items.map((row) => <li key={row.id} className="rounded-md border border-border p-3">
        <Link className="text-sm text-info hover:underline" to={`/agents/evidence/${encodeURIComponent(row.id)}`}>{row.reason}</Link>
        <p className="text-xs text-fg-muted">{row.claimed_by ? "Taken over" : "Awaiting review"}</p>
      </li>)}
    </ul>
    {list.hasMore && <Button variant="outline" disabled={list.isLoadingMore} onClick={list.loadMore}>Load more</Button>}
  </EvidencePage>;
}

import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { Markdown } from "../components/Markdown";
import { AskOmaScopeNotice } from "../components/AskOmaScopeNotice";
import { GithubSkillImport } from "../components/GithubSkillImport";
import { formatLocalDateTime } from "../lib/format";
import { useApi } from "../lib/api";
import { useInfiniteApiQuery } from "../lib/useApiQuery";

interface AskOmaHistoryEntry {
  id: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string | null;
  kind: "diagnostic" | "builder" | "read";
  target: { type: "eval_run" | "session" | "agent"; id: string } | null;
}

interface AskOmaHistoryDetail {
  entry: AskOmaHistoryEntry;
  transcript: Array<{ role: "user" | "assistant"; text: string }>;
}

type ActivityKind = "all" | AskOmaHistoryEntry["kind"];
type ActivityStatus = "all" | "idle" | "running" | "rescheduling" | "terminated";

function activityLabel(entry: AskOmaHistoryEntry) {
  return entry.kind === "builder" ? "Agent design draft"
    : entry.kind === "read" && entry.target?.type === "agent" ? "Agent configuration inspection"
      : entry.kind === "read" ? "Platform explanation"
        : entry.target?.type === "session" ? "Session diagnosis" : "Evaluation diagnosis";
}

/** A personal activity view over the Ask OMA sessions requested by this user. */
export function AskOmaHistory({ embedded = false }: { embedded?: boolean }) {
  const { api } = useApi();
  const [selected, setSelected] = useState<AskOmaHistoryDetail | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [githubSource, setGithubSource] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<ActivityKind>("all");
  const [status, setStatus] = useState<ActivityStatus>("all");
  const [createdAfter, setCreatedAfter] = useState("");
  const [createdBefore, setCreatedBefore] = useState("");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [archiving, setArchiving] = useState(false);
  const [maintenanceError, setMaintenanceError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const historyParams = useMemo(() => ({
    activity_archived: showArchived ? "true" : "false",
    ...(search.trim() ? { q: search.trim() } : {}),
    ...(kind !== "all" ? { kind } : {}),
    ...(status !== "all" ? { status } : {}),
    ...(createdAfter ? { created_after: new Date(`${createdAfter}T00:00:00`).toISOString() } : {}),
    ...(createdBefore ? { created_before: new Date(`${createdBefore}T23:59:59.999`).toISOString() } : {}),
    order,
  }), [createdAfter, createdBefore, kind, order, search, showArchived, status]);
  const { items: entries, isLoading, error, refresh: refetch, hasMore, isLoadingMore, loadMore } = useInfiniteApiQuery<AskOmaHistoryEntry>("/v1/ask_oma/history", { limit: 100, params: historyParams });
  const detailPanelRef = useRef<HTMLElement | null>(null);

  async function open(entry: AskOmaHistoryEntry) {
    setLoadingId(entry.id);
    if (detailPanelRef.current) detailPanelRef.current.scrollTop = 0;
    try {
      setSelected(await api<AskOmaHistoryDetail>(`/v1/ask_oma/history/${encodeURIComponent(entry.id)}${showArchived ? "?include_archived=true" : ""}`));
    } finally {
      setLoadingId(null);
    }
  }

  async function askForExplanation() {
    const trimmed = question.trim();
    if (!trimmed) return;
    // Route an explicit installation request to the same constrained preview
    // used by Skills. The user, not a model response, supplies the source.
    if (/(?:install|add|import|安装|导入|添加)/i.test(trimmed) && /skill/i.test(trimmed)) {
      const source = trimmed.match(/https:\/\/github\.com\/[^\s<>]+|\b[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\b/)?.[0]?.replace(/[.,;，。；]+$/, "");
      if (source) { setGithubSource(source); setAskError(null); return; }
      setAskError("Include a public GitHub repository or URL to preview this Skill.");
      return;
    }
    setAsking(true);
    setAskError(null);
    try {
      // The first public Ask OMA capability is deliberately explicit. Resource
      // diagnostics stay on their existing, resource-authorized entry points.
      const result = await api<{ status: string; answer?: string; session_id?: string; message?: string }>("/v1/ask_oma/read", {
        method: "POST",
        body: JSON.stringify({ question: trimmed, intent: "explain" }),
      });
      if (result.status !== "completed" || !result.session_id) {
        throw new Error(result.message ?? "Ask OMA could not answer this platform question.");
      }
      setQuestion("");
      await refetch();
      await open({
        id: result.session_id,
        title: "Ask OMA explanation",
        status: "idle",
        created_at: new Date().toISOString(),
        updated_at: null,
        kind: "read",
        target: null,
      });
    } catch (error) {
      setAskError(error instanceof Error ? error.message : "Ask OMA could not answer this platform question.");
    } finally {
      setAsking(false);
    }
  }

  async function archiveSelected() {
    if (!selectedIds.size || archiving) return;
    setArchiving(true);
    setMaintenanceError(null);
    try {
      const result = await api<{ updated: string[]; missing: string[]; failed: string[] }>(`/v1/ask_oma/history/${showArchived ? "restore" : "archive"}`, { method: "POST", body: JSON.stringify({ session_ids: [...selectedIds] }) });
      if (result.missing.length || result.failed.length) setMaintenanceError(`${result.updated.length} ${result.updated.length === 1 ? "activity" : "activities"} updated; ${result.missing.length} unavailable and ${result.failed.length} failed. Try again for the remaining activities.`);
      setSelectedIds(new Set());
      setSelected(null);
      await refetch();
    } finally {
      setArchiving(false);
    }
  }

  return (
    <Page
      header={embedded ? undefined : <PageHeader title="Ask OMA Activities" subtitle="Your Ask OMA explanations, diagnoses, inspections, and drafts." actions={<Button variant="outline" onClick={() => void refetch()}>Refresh</Button>} />}
      className={embedded ? "flex h-full min-h-0 flex-col overflow-hidden pt-4" : "pt-4"}
    >
      {!embedded && <GithubSkillImport open={githubSource !== null} initialSource={githubSource ?? undefined} onClose={() => setGithubSource(null)} onInstalled={() => setQuestion("")} />}
      {error ? <p className="rounded-md border border-danger/30 bg-danger-subtle p-3 text-sm text-danger">Could not load Ask OMA history.</p> : null}
      {maintenanceError ? <p className="mb-3 rounded-md border border-danger/30 bg-danger-subtle p-3 text-sm text-danger">{maintenanceError}</p> : null}
      {!embedded && <section className="mb-4 rounded-lg border border-border bg-bg-surface p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-medium">Ask about OMA</h2>
            <AskOmaScopeNotice scope="public" className="text-sm" />
          </div>
          <span className="rounded-full border border-brand/20 bg-brand/5 px-2 py-1 text-xs text-brand">Public platform knowledge</span>
        </div>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="min-w-0 flex-1 text-sm font-medium" htmlFor="ask-oma-question">
            Your question
            <Textarea
              className="mt-1 min-h-20 resize-y"
              id="ask-oma-question"
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="Ask about OMA, or request a Skill from a GitHub repository."
              value={question}
            />
          </label>
          <Button className="shrink-0" disabled={!question.trim() || asking} onClick={() => void askForExplanation()}>
            {asking ? "Ask OMA is answering…" : "Ask OMA"}
          </Button>
        </div>
        {askError ? <p className="mt-2 text-sm text-danger">{askError}</p> : null}
      </section>}
      {embedded && <div className="mb-3 flex justify-end"><Button size="sm" variant="outline" onClick={() => void refetch()}>Refresh activities</Button></div>}
      <div className={`grid gap-4 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] ${embedded ? "min-h-0 flex-1 lg:grid-rows-1" : ""}`}>
        <section className={`min-w-0 rounded-lg border border-border bg-bg-surface ${embedded ? "flex min-h-0 flex-col overflow-hidden" : ""}`}>
          <div className={`border-b border-border p-4 ${embedded ? "shrink-0" : ""}`}>
            <div className="flex items-center justify-between gap-3"><span className="text-sm font-medium">{showArchived ? "Archived activities" : "Activities"} ({entries.length})</span><div className="flex items-center gap-2"><Button onClick={() => { setShowArchived((current) => !current); setSelectedIds(new Set()); setSelected(null); }} size="sm" variant="ghost">{showArchived ? "Active activities" : "Archived"}</Button>{selectedIds.size ? <Button disabled={archiving} onClick={() => void archiveSelected()} size="sm" variant="outline">{archiving ? (showArchived ? "Restoring…" : "Archiving…") : `${showArchived ? "Restore" : "Archive"} selected (${selectedIds.size})`}</Button> : null}</div></div>
            <div className="mt-3 space-y-2">
              <input aria-label="Search Ask OMA activities" className="w-full min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg outline-none transition placeholder:text-fg-subtle focus:border-brand focus:ring-2 focus:ring-brand/20" onChange={(event) => setSearch(event.target.value)} placeholder="Search activity, title, or related ID…" value={search} />
              <div className="grid gap-2 sm:grid-cols-3"><select aria-label="Filter activity type" className="h-10 min-w-0 rounded-md border border-border bg-bg px-2 text-sm text-fg outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" onChange={(event) => setKind(event.target.value as ActivityKind)} value={kind}>
                <option value="all">All types</option><option value="read">Explanations & inspections</option><option value="diagnostic">Diagnoses</option><option value="builder">Agent drafts</option>
              </select>
              <select aria-label="Filter activity status" className="h-10 min-w-0 rounded-md border border-border bg-bg px-2 text-sm text-fg outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" onChange={(event) => setStatus(event.target.value as ActivityStatus)} value={status}>
                <option value="all">All statuses</option><option value="idle">Completed</option><option value="running">Running</option><option value="rescheduling">Rescheduling</option><option value="terminated">Terminated</option>
              </select>
              <select aria-label="Sort activities" className="h-10 min-w-0 rounded-md border border-border bg-bg px-2 text-sm text-fg outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" onChange={(event) => setOrder(event.target.value as "asc" | "desc")} value={order}><option value="desc">Newest first</option><option value="asc">Oldest first</option></select></div>
              <div className="flex flex-wrap items-end gap-2"><label className="min-w-52 flex-1 text-xs text-fg-muted">Date range<div className="mt-1 flex items-center gap-2"><input aria-label="Activities created from" className="h-10 min-w-0 flex-1 rounded-md border border-border bg-bg px-2 text-sm text-fg outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" onChange={(event) => setCreatedAfter(event.target.value)} type="date" value={createdAfter} /><span>to</span><input aria-label="Activities created to" className="h-10 min-w-0 flex-1 rounded-md border border-border bg-bg px-2 text-sm text-fg outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" onChange={(event) => setCreatedBefore(event.target.value)} type="date" value={createdBefore} /></div></label><Button className="h-10" variant="ghost" onClick={() => { setSearch(""); setKind("all"); setStatus("all"); setCreatedAfter(""); setCreatedBefore(""); }}>Clear filters</Button></div>
            </div>
          </div>
          {isLoading ? <p className="p-4 text-sm text-fg-muted">Loading history…</p> : null}
          {!isLoading && entries.length === 0 ? <p className="p-4 text-sm text-fg-muted">No Ask OMA activities match these filters.</p> : null}
          <div className={`divide-y divide-border ${embedded ? "min-h-0 flex-1 overflow-y-auto overscroll-contain" : ""}`}>
            {entries.map((entry) => (
              <div className="flex items-start gap-2 px-3" key={entry.id}>
                <input aria-label={`Select ${activityLabel(entry)}`} checked={selectedIds.has(entry.id)} className="mt-4" onChange={(event) => setSelectedIds((current) => { const next = new Set(current); event.target.checked ? next.add(entry.id) : next.delete(entry.id); return next; })} type="checkbox" />
              <button
                className={`block w-full rounded-md px-4 py-3 text-left text-fg transition-colors hover:bg-brand/5 ${selected?.entry.id === entry.id ? "bg-brand/5 ring-1 ring-inset ring-brand/20" : ""}`}
                onClick={() => void open(entry)}
                type="button"
              >
                <div className="flex items-center justify-between gap-3"><span className="truncate font-medium">{activityLabel(entry)}</span><span className="shrink-0 text-xs text-fg-muted">{entry.status === "idle" ? "completed" : entry.status}</span></div>
                <div className="mt-1 flex flex-wrap gap-x-2 text-xs text-fg-muted"><span>{formatLocalDateTime(entry.created_at)}</span>{entry.target ? <span className="font-mono">{entry.target.id}</span> : null}</div>
                {loadingId === entry.id ? <span className="mt-1 block text-xs text-fg-muted">Opening…</span> : null}
              </button>
              </div>
            ))}
            {hasMore ? <div className="p-3 text-center"><Button disabled={isLoadingMore} onClick={loadMore} size="sm" variant="outline">{isLoadingMore ? "Loading…" : "Load more"}</Button></div> : null}
          </div>
        </section>

        <section ref={detailPanelRef} className={`min-h-80 min-w-0 rounded-lg border border-border bg-bg-surface ${embedded ? "min-h-0 overflow-y-auto overscroll-contain" : ""}`}>
          {!selected ? <p className="p-5 text-sm text-fg-muted">Select a conversation to review its questions and responses.</p> : (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                <div><h2 className="font-medium">{selected.entry.title}</h2><p className="text-xs text-fg-muted">{formatLocalDateTime(selected.entry.created_at)}</p></div>
                {selected.entry.target?.type === "eval_run" ? <Button asChild variant="outline" size="sm"><Link to={`/evals/${selected.entry.target.id}`}>Open Eval Run</Link></Button> : selected.entry.target?.type === "agent" ? <Button asChild variant="outline" size="sm"><Link to={`/agents/${selected.entry.target.id}`}>Open Agent</Link></Button> : selected.entry.target?.type === "session" ? <Button asChild variant="outline" size="sm"><Link to={`/sessions/${selected.entry.target.id}`}>Open Session</Link></Button> : null}
              </div>
              <div className="space-y-3 p-4">
                {selected.transcript.map((entry, index) => <article className={`rounded-md border p-3 text-sm ${entry.role === "user" ? "border-brand/15 bg-brand/5 whitespace-pre-wrap text-fg" : "border-border bg-bg text-fg"}`} key={index}><p className="mb-1 text-xs font-medium text-fg-muted">{entry.role === "user" ? "You" : "Ask OMA"}</p>{entry.role === "assistant" ? <div className="prose prose-sm max-w-none text-fg"><Markdown>{entry.text}</Markdown></div> : entry.text}</article>)}
              </div>
            </div>
          )}
        </section>
      </div>
    </Page>
  );
}

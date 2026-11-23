import { useEffect, useState } from "react";
import type { AskOmaBuilderSessionEvidenceSelection, BuilderEvidencePreview } from "@open-managed-agents/api-types";
import { Button } from "@/components/ui/button";
import { ApiError, useApi } from "../../lib/api";
import type { SessionRecord } from "../../types/session";

type SessionContext = AskOmaBuilderSessionEvidenceSelection & {
  preview: BuilderEvidencePreview;
};

function responseText(event: { data?: unknown; seq?: number; type?: string }) {
  const data: Record<string, unknown> = event.data && typeof event.data === "object"
    ? event.data as Record<string, unknown>
    : event as Record<string, unknown>;
  if (data.type !== "agent.message") return null;
  const content: unknown[] = Array.isArray(data.content) ? data.content : [];
  const text = content.flatMap((block) => block && typeof block === "object"
    && (block as { type?: unknown }).type === "text"
    && typeof (block as { text?: unknown }).text === "string"
    ? [(block as { text: string }).text] : []).join("\n").trim();
  const seq = typeof event.seq === "number" ? event.seq : typeof data.seq === "number" ? data.seq : null;
  return text && seq ? { text, seq } : null;
}

export function BuilderSessionHistory({
  agentId,
  onChange,
}: {
  agentId: string;
  onChange: (selections: AskOmaBuilderSessionEvidenceSelection[]) => void;
}) {
  const { api } = useApi();
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [selected, setSelected] = useState<SessionContext[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingSession, setLoadingSession] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void api<{ data: SessionRecord[] }>(`/v1/sessions?agent_id=${encodeURIComponent(agentId)}&limit=20`, { quiet: true })
      .then((result) => { if (active) setSessions(result.data); })
      .catch(() => { if (active) setError("Could not load recent Sessions for this Agent."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [agentId, api]);

  const publish = (next: SessionContext[]) => {
    setSelected(next);
    onChange(next.map(({ preview, ...selection }) => selection));
  };

  const addSession = async (session: SessionRecord) => {
    if (selected.some((item) => item.session_id === session.id)) return;
    if (selected.length >= 5) {
      setError("Choose up to five Sessions as context.");
      return;
    }
    setLoadingSession(session.id);
    setError("");
    try {
      const page = await api<{ data: Array<{ seq?: number; type?: string; data?: unknown }> }>(
        `/v1/sessions/${encodeURIComponent(session.id)}/events?limit=200&order=desc`, { quiet: true },
      );
      let context: SessionContext | null = null;
      for (const event of page.data) {
        const reply = responseText(event);
        if (!reply) continue;
        try {
          const preview = await api<BuilderEvidencePreview>("/v1/oma/ask_oma/builder/evidence/preview", {
            method: "POST", body: JSON.stringify({ session_id: session.id, response_seq: reply.seq }), quiet: true,
          });
          if (preview.agent_id !== agentId) continue;
          context = {
            session_id: session.id,
            response_seq: reply.seq,
            include_response: true,
            artifact_ids: [],
            include_trajectory: false,
            include_feedback: false,
            preview,
          };
          break;
        } catch (error) {
          // A delegated or historical non-primary reply is not a valid anchor. Try an earlier reply.
          if (!(error instanceof ApiError) || error.status !== 404) throw error;
        }
      }
      if (!context) {
        setError(`No accessible Agent reply was found in “${session.title || session.id}”.`);
        return;
      }
      publish([...selected, context]);
    } catch {
      setError(`Could not read “${session.title || session.id}”. Check your Session access and try again.`);
    } finally {
      setLoadingSession(null);
    }
  };

  const update = (sessionId: string, change: Partial<SessionContext>) => {
    publish(selected.map((item) => item.session_id === sessionId ? { ...item, ...change } : item));
  };

  return <section className="rounded-lg border border-border bg-bg-surface/30 p-3" aria-label="Session history context">
    <h3 className="text-sm font-semibold text-fg">Use recent Session history <span className="font-normal text-fg-muted">(optional)</span></h3>
    <p className="mt-1 text-xs text-fg-muted">Choose up to five examples. Builder will look for patterns across them; historical results are context, not a capability score.</p>
    {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
    {selected.length > 0 && <div className="mt-3 space-y-2">
      {selected.map((item) => <article key={item.session_id} className="rounded-md border border-border bg-bg p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><p className="text-xs font-medium text-fg">{sessions.find((session) => session.id === item.session_id)?.title || item.session_id}</p>
            <p className="mt-0.5 text-[11px] text-fg-muted">Reply #{item.response_seq} · Agent v{item.preview.agent_version ?? "unknown"}</p></div>
          <Button type="button" variant="outline" size="sm" onClick={() => publish(selected.filter((entry) => entry.session_id !== item.session_id))}>Remove</Button>
        </div>
        {item.preview.response && <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-xs text-fg-muted">{item.preview.response.text}</p>}
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs">
          <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={item.include_response !== false}
            onChange={(event) => update(item.session_id, { include_response: event.target.checked })} /> Include reply</label>
          {item.preview.trajectory.length > 0 && <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={item.include_trajectory === true}
            onChange={(event) => update(item.session_id, { include_trajectory: event.target.checked })} /> Include execution logs</label>}
          {item.preview.feedback && <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={item.include_feedback === true}
            onChange={(event) => update(item.session_id, { include_feedback: event.target.checked })} /> Include feedback</label>}
        </div>
        {item.preview.artifacts.filter((artifact) => artifact.status === "available").length > 0 && <fieldset className="mt-3 space-y-1">
          <legend className="text-xs font-medium text-fg-muted">Include Artifacts</legend>
          {item.preview.artifacts.map((artifact) => artifact.status === "available" && <label key={artifact.id} className="flex items-center gap-2 text-xs text-fg-muted">
            <input type="checkbox" checked={item.artifact_ids?.includes(artifact.id) ?? false}
              disabled={!item.artifact_ids?.includes(artifact.id) && (item.artifact_ids?.length ?? 0) >= 5}
              onChange={(event) => update(item.session_id, { artifact_ids: event.target.checked
                ? [...(item.artifact_ids ?? []), artifact.id]
                : (item.artifact_ids ?? []).filter((id) => id !== artifact.id) })} />
            <span>{artifact.filename}</span>
          </label>)}
        </fieldset>}
      </article>)}
    </div>}
    <details className="mt-3 border-t border-border pt-2">
      <summary className="cursor-pointer text-xs font-medium text-info">Select a recent Session</summary>
      {loading ? <p className="mt-2 text-xs text-fg-muted">Loading recent Sessions…</p>
        : sessions.length === 0 ? <p className="mt-2 text-xs text-fg-muted">No recent Sessions are available for this Agent.</p>
          : <ul className="mt-2 max-h-52 space-y-1 overflow-y-auto">
            {sessions.map((session) => {
              const alreadyAdded = selected.some((item) => item.session_id === session.id);
              return <li key={session.id} className="flex items-center justify-between gap-2 rounded px-2 py-1.5 hover:bg-bg-surface/50">
                <span className="min-w-0"><span className="block truncate text-xs text-fg">{session.title || "Untitled Session"}</span>
                  <span className="text-[11px] text-fg-subtle">{new Date(session.created_at).toLocaleDateString()} · {session.status ?? "unknown"}</span></span>
                <Button type="button" variant="outline" size="sm" disabled={alreadyAdded || loadingSession !== null || selected.length >= 5}
                  onClick={() => void addSession(session)}>{loadingSession === session.id ? "Loading…" : alreadyAdded ? "Added" : "Add"}</Button>
              </li>;
            })}
          </ul>}
    </details>
  </section>;
}

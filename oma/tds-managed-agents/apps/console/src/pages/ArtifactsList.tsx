import { useDeferredValue, useState, type ReactNode } from "react";
import { useQueries } from "@tanstack/react-query";
import { ChevronDownIcon, FileIcon, SearchIcon } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { getActiveTenantId, useApi } from "../lib/api";
import { Modal } from "../components/Modal";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { PaperlessArtifactPublication, type PaperlessDestination } from "./session-detail/PaperlessArtifactPublication";
import { useApiQuery, useInfiniteApiQuery } from "../lib/useApiQuery";
import type { SessionRecord } from "../types/session";
import { ArtifactPreview, type ArtifactPreviewSelection } from "./session-detail/ArtifactPreview";
import { useSaveArtifact } from "./session-detail/SaveArtifactButton";
import { ArtifactDownloadLink, canPreviewArtifact, collectedArtifactPreview, OutputDownloadLink, formatOutputBytes, type CollectedArtifact } from "./session-detail/Panels";

function timestamp(value?: string) {
  return value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
}

const control = "inline-flex min-h-9 items-center justify-center rounded-md border border-border px-3 py-1.5 text-sm transition-colors hover:bg-bg-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info";
const selectedControl = "border-info/50 bg-info-subtle text-fg";

interface SavedResult {
  kind?: "file" | "bundle";
  id: string;
  filename: string;
  source_session_id: string;
  source_session_title: string;
  size_bytes: number;
  created_at: string;
}

interface ArtifactSelection extends ArtifactPreviewSelection {
  id: string;
  kind?: "file" | "bundle";
  size_bytes: number;
  source_session_id: string;
  source_session_title: string;
  source: "saved" | "recent";
  created_at?: string;
  collected_at?: string;
  expires_at?: string;
}

function useSessionGroupExpansion(newestSessionId?: string) {
  const [overrides, setOverrides] = useState<Map<string, boolean>>(() => new Map());
  const isExpanded = (sessionId: string) => overrides.get(sessionId) ?? sessionId === newestSessionId;
  const setExpanded = (sessionId: string, expanded: boolean) => {
    setOverrides((current) => new Map(current).set(sessionId, expanded));
  };
  return { isExpanded, setExpanded };
}

function SessionArtifactGroup({ sessionId, title, expanded, onExpandedChange, headerAction, children }: {
  sessionId: string;
  title: string;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  headerAction?: ReactNode;
  children: ReactNode;
}) {
  const panelId = `artifact-session-${encodeURIComponent(sessionId)}`;
  return <section className="px-3.5 py-3">
    <div className="flex min-w-0 items-center gap-3">
      <h2 className="min-w-0 flex-1 break-words text-sm font-semibold">
        <button type="button" aria-expanded={expanded} aria-controls={panelId}
          onClick={() => onExpandedChange(!expanded)}
          className="flex min-h-8 w-full min-w-0 items-center gap-2 rounded text-left hover:text-info focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info">
          <ChevronDownIcon aria-hidden="true" className={`size-4 shrink-0 transition-transform ${expanded ? "rotate-0" : "-rotate-90"}`} />
          <span className="min-w-0">{title}</span>
        </button>
      </h2>
      {headerAction}
    </div>
    <p className="break-all text-[11px] text-fg-muted">{sessionId}</p>
    <div id={panelId} hidden={!expanded}>
      {children}
    </div>
  </section>;
}

export function ArtifactsList() {
  const [params, setParams] = useSearchParams();
  const [selection, setSelection] = useState<ArtifactSelection>();
  const [archive, setArchive] = useState<{ sessionId: string; artifact: CollectedArtifact }>();
  const view = params.get("view") === "recent" ? "recent" : "saved";
  const { data: paperless } = useApiQuery<{ data: PaperlessDestination[] }>(
    "/v1/paperless-connections/available", undefined, { quiet: true },
  );
  const destinations = paperless?.data ?? [];

  const chooseView = (next: "saved" | "recent") => {
    setSelection(undefined);
    setParams(next === "recent" ? { view: "recent" } : {});
  };

  return (
    <main className="mx-auto w-full max-w-[1500px] px-4 py-7 sm:px-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">Artifacts</h1>
        <p className="mt-1.5 max-w-2xl text-sm text-fg-muted">
          Keep selected results after their source Sessions expire or are deleted.
        </p>
      </header>

      <div role="group" aria-label="Artifact views" className="mb-4 inline-flex rounded-lg border border-border bg-bg-surface/50 p-1">
        <button type="button" aria-pressed={view === "saved"} onClick={() => chooseView("saved")}
          className={`rounded-md px-3.5 py-2 text-sm font-medium transition-colors ${view === "saved" ? "bg-bg text-fg shadow-sm" : "text-fg-muted hover:text-fg"}`}>
          Saved Artifacts
        </button>
        <button type="button" aria-pressed={view === "recent"} onClick={() => chooseView("recent")}
          className={`rounded-md px-3.5 py-2 text-sm font-medium transition-colors ${view === "recent" ? "bg-bg text-fg shadow-sm" : "text-fg-muted hover:text-fg"}`}>
          Recent Session outputs
        </button>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-bg shadow-sm">
        <div aria-label="Artifacts workspace" role="region"
          className="grid min-h-[min(76vh,64rem)] grid-cols-1 lg:h-[min(calc(100dvh-15rem),64rem)] lg:min-h-0 lg:grid-cols-[minmax(23rem,0.86fr)_minmax(0,1.14fr)]">
          <div className={selection ? "hidden min-h-0 lg:block" : "block min-h-0"}>
            {view === "saved"
              ? <SavedArtifacts selection={selection} onPreview={setSelection} />
              : <RecentOutputs selection={selection} onPreview={setSelection} destinations={destinations}
                onArchive={(sessionId, artifact) => setArchive({ sessionId, artifact })} />}
          </div>
          <div className={selection ? "relative min-h-[min(76vh,64rem)] overflow-hidden border-l border-border lg:min-h-0" : "hidden border-l border-border lg:block lg:min-h-0 lg:overflow-hidden"}>
            {selection ? <ArtifactPreview
              key={selection.previewPath}
              selection={selection}
              subtitle={`${selection.source_session_title || selection.source_session_id} · ${formatOutputBytes(selection.size_bytes)} · ${selection.source === "saved" ? `Saved ${timestamp(selection.created_at)}` : `Collected ${timestamp(selection.collected_at)}`}`}
              onClose={() => setSelection(undefined)}
              closeLabel="Back to results"
              frameClassName="min-h-0"
              className="flex h-full min-h-[min(76vh,64rem)] w-full min-w-0 flex-col bg-bg lg:min-h-0"
            /> : <div role="region" aria-label="Artifact preview"
              className="flex min-h-[min(76vh,64rem)] items-center justify-center px-8 text-center lg:min-h-0">
              <div>
                <FileIcon aria-hidden="true" className="mx-auto size-8 text-fg-subtle" />
                <p className="mt-3 text-sm font-medium text-fg">Choose an HTML or ZIP result to preview</p>
                <p className="mt-1 text-sm text-fg-muted">Your Session groups and search stay available while you review it.</p>
              </div>
            </div>}
          </div>
        </div>
      </div>

      {archive && <Modal open onClose={() => setArchive(undefined)} title="Archive to Paperless" subtitle={archive.artifact.filename}>
        <PaperlessArtifactPublication sessionId={archive.sessionId} artifact={archive.artifact} destinations={destinations} onlySelected />
      </Modal>}
    </main>
  );
}

function SearchField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <label className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-bg px-3">
    <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
    <input aria-label={label} type="search" value={value} maxLength={256} onChange={(event) => onChange(event.target.value)}
      placeholder="Search files or Sessions" className="min-h-10 w-full min-w-0 bg-transparent text-sm outline-none" />
  </label>;
}

function SavedArtifacts({ selection, onPreview }: {
  selection?: ArtifactSelection;
  onPreview: (selection: ArtifactSelection) => void;
}) {
  const [params] = useSearchParams();
  const [search, setSearch] = useState(params.get("q")?.slice(0, 256) ?? "");
  const q = useDeferredValue(search.trim());
  const results = useInfiniteApiQuery<SavedResult>("/v1/artifacts", {
    limit: 50,
    params: { q },
    cursorParam: "after_id",
    getNextCursor: (body) => {
      const page = body as { has_more: boolean; last_id?: string };
      return page.has_more ? page.last_id : undefined;
    },
  });
  const groups = new Map<string, SavedResult[]>();
  for (const artifact of results.items) {
    const group = groups.get(artifact.source_session_id);
    if (group) group.push(artifact);
    else groups.set(artifact.source_session_id, [artifact]);
  }
  const expansion = useSessionGroupExpansion(results.items[0]?.source_session_id);

  return <section aria-label="Saved Artifacts" aria-busy={results.isLoading} className="flex h-full min-h-[min(76vh,64rem)] flex-col lg:min-h-0">
    <div className="flex items-center gap-3 border-b border-border p-3.5">
      <SearchField label="Search saved artifacts" value={search} onChange={setSearch} />
      <span role="status" className="shrink-0 text-xs tabular-nums text-fg-muted">{results.isLoading ? "Loading…" : `${results.items.length} results`}</span>
    </div>
    <div role="region" aria-label="Saved Artifact results" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-info">
      {results.isLoading && <p role="status" className="p-4 text-sm text-fg-muted">Loading saved artifacts…</p>}
      {results.error && <p role="alert" className="p-4 text-sm">Could not load artifacts. <button className="underline" onClick={results.refresh}>Retry</button></p>}
      {!results.isLoading && !results.error && groups.size === 0 && <p className="p-6 text-sm text-fg-muted">
        {q ? "No matching saved artifacts." : "No saved artifacts yet. Save a collected result from a Session reply or Outputs."}
      </p>}
      <div className="divide-y divide-border">
        {[...groups].map(([sessionId, artifacts]) => (
          <SessionArtifactGroup key={sessionId} sessionId={sessionId}
            title={artifacts[0].source_session_title || sessionId}
            expanded={expansion.isExpanded(sessionId)}
            onExpandedChange={(expanded) => expansion.setExpanded(sessionId, expanded)}>
            <ul className="mt-1 divide-y divide-border/70">
              {artifacts.map((artifact) => {
                const path = `/v1/artifacts/${encodeURIComponent(artifact.id)}`;
                const previewable = canPreviewArtifact(artifact.filename);
                const active = selection?.id === artifact.id;
                return <li key={artifact.id} className={`rounded-md px-2.5 py-3 transition-colors ${active ? "bg-info-subtle/60" : "hover:bg-bg-surface/70"}`}>
                  <p className="flex min-w-0 items-start gap-2 break-all text-sm font-medium">
                    <FileIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                    {artifact.filename}
                  </p>
                  <p className="ml-6 mt-1 text-xs text-fg-muted">{artifact.kind === "bundle" && "Bundle · "}{formatOutputBytes(artifact.size_bytes)} · Saved {timestamp(artifact.created_at)}</p>
                  <div className="ml-6 mt-2 flex flex-wrap items-center gap-1.5">
                    {previewable && <button type="button" aria-pressed={active} className={`${control} ${active ? selectedControl : ""}`}
                      onClick={() => onPreview({ id: artifact.id, kind: artifact.kind, filename: artifact.filename,
                        source_session_id: sessionId, source_session_title: artifact.source_session_title,
                        source: "saved", size_bytes: artifact.size_bytes, created_at: artifact.created_at,
                        previewPath: `${path}/preview`, downloadPath: `${path}/download` })}>Preview</button>}
                    <OutputDownloadLink href={`${path}/download`} filename={artifact.filename} ariaLabel={`Download ${artifact.filename}`} className={control}>
                      {artifact.kind === "bundle" ? "Download ZIP" : "Download"}
                    </OutputDownloadLink>
                  </div>
                </li>;
              })}
            </ul>
          </SessionArtifactGroup>
        ))}
      </div>
    </div>
    {results.hasMore && <footer className="border-t border-border p-3">
      <button type="button" className={control} disabled={results.isLoadingMore} onClick={results.loadMore}>
        {results.isLoadingMore ? "Loading…" : "Load more artifacts"}
      </button>
    </footer>}
  </section>;
}

function RecentOutputs({ selection, onPreview, destinations, onArchive }: {
  selection?: ArtifactSelection;
  onPreview: (selection: ArtifactSelection) => void;
  destinations: PaperlessDestination[];
  onArchive: (sessionId: string, artifact: CollectedArtifact) => void;
}) {
  const { api } = useApi();
  const tenant = getActiveTenantId();
  const [search, setSearch] = useState("");
  const sessions = useInfiniteApiQuery<SessionRecord>("/v1/sessions", { limit: 12 });
  const outputs = useQueries({
    queries: sessions.items.map((session) => ({
      queryKey: ["session-artifact-library", tenant, session.id],
      queryFn: ({ signal }) => api<{ artifacts?: CollectedArtifact[] }>(
        "/v1/sessions/" + encodeURIComponent(session.id) + "/outputs", { signal, quiet: true },
      ),
      retry: false,
    })),
  });

  const now = Date.now();
  const term = search.trim().toLocaleLowerCase();
  const artifacts = sessions.items.flatMap((session, index) =>
    (outputs[index]?.data?.artifacts ?? [])
      .filter((artifact) => artifact.collection_status === "complete" &&
        (!artifact.expires_at || Date.parse(artifact.expires_at) > now))
      .map((artifact) => ({ session, artifact })),
  ).sort((a, b) => (b.artifact.collected_at ?? "").localeCompare(a.artifact.collected_at ?? ""));
  const matches = artifacts.filter(({ session, artifact }) =>
    [artifact.filename, session.title, session.id].some((value) => value?.toLocaleLowerCase().includes(term)),
  );
  const groups = new Map<string, typeof matches>();
  for (const item of matches) {
    const group = groups.get(item.session.id);
    if (group) group.push(item);
    else groups.set(item.session.id, [item]);
  }
  const expansion = useSessionGroupExpansion(matches[0]?.session.id);
  const loading = sessions.isLoading || outputs.some((query) => query.isPending);
  const failed = outputs.filter((query) => query.isError);

  return <section aria-label="Recent Session outputs" aria-busy={loading} className="flex h-full min-h-[min(76vh,64rem)] flex-col lg:min-h-0">
    <div className="flex items-center gap-3 border-b border-border p-3.5">
      <SearchField label="Search recent outputs" value={search} onChange={setSearch} />
      <span role="status" className="shrink-0 text-xs tabular-nums text-fg-muted">
        {loading ? "Checking…" : term ? `${matches.length} of ${artifacts.length}` : `${artifacts.length} results`}
      </span>
    </div>
    <div role="region" aria-label="Recent Session output results" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-info">
      {sessions.error && <div role="alert" className="p-4 text-sm">Could not load sessions. <button className="underline" onClick={sessions.refresh}>Retry</button></div>}
      {failed.length > 0 && <div role="status" className="p-4 text-sm">
        Could not read outputs from {failed.length} {failed.length === 1 ? "Session" : "Sessions"}.
        {" "}<button className="underline" onClick={() => failed.forEach((query) => void query.refetch())}>Retry</button>
      </div>}
      <div className="divide-y divide-border">
        {[...groups].map(([sessionId, items]) => (
          <SessionArtifactGroup key={sessionId} sessionId={sessionId}
            title={items[0].session.title || sessionId}
            expanded={expansion.isExpanded(sessionId)}
            onExpandedChange={(expanded) => expansion.setExpanded(sessionId, expanded)}
            headerAction={<Link to={`/sessions/${encodeURIComponent(sessionId)}?panel=outputs`} className="shrink-0 text-xs text-fg-muted hover:text-fg hover:underline">Open Session</Link>}>
            <ul className="mt-1 divide-y divide-border/70">
              {items.map(({ session, artifact }) => {
                const active = selection?.source === "recent" && selection.id === artifact.id && selection.source_session_id === session.id;
                const previewable = canPreviewArtifact(artifact.filename);
                return <li key={`${session.id}:${artifact.id}`} className={`rounded-md px-2.5 py-3 transition-colors ${active ? "bg-info-subtle/60" : "hover:bg-bg-surface/70"}`}>
                  <p className="flex min-w-0 items-start gap-2 break-all text-sm font-medium">
                    <FileIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                    {artifact.filename}
                  </p>
                  <p className="ml-6 mt-1 text-xs tabular-nums text-fg-muted">
                    {artifact.kind === "bundle" && "Bundle · "}{formatOutputBytes(artifact.size_bytes)} · Collected {timestamp(artifact.collected_at)}
                    {artifact.expires_at && <> · Expires {timestamp(artifact.expires_at)}</>}
                  </p>
                  <div className="ml-6 mt-2 flex flex-wrap items-center gap-1.5">
                    {previewable && <button type="button" aria-pressed={active} className={`${control} ${active ? selectedControl : ""}`}
                      onClick={() => onPreview({ id: artifact.id, kind: artifact.kind,
                        source_session_id: session.id, source_session_title: session.title || session.id,
                        source: "recent", size_bytes: artifact.size_bytes, collected_at: artifact.collected_at,
                        expires_at: artifact.expires_at,
                        ...collectedArtifactPreview(session.id, artifact) })}>Preview</button>}
                    <ArtifactDownloadLink sessionId={session.id} artifact={artifact} className={control}>
                      {artifact.kind === "bundle" ? "Download ZIP" : "Download"}
                    </ArtifactDownloadLink>
                    <RecentArtifactActions sessionId={session.id} artifact={artifact} destinations={destinations}
                      onArchive={() => onArchive(session.id, artifact)} />
                  </div>
                </li>;
              })}
            </ul>
          </SessionArtifactGroup>
        ))}
      </div>
      {!loading && !sessions.error && matches.length === 0 && <p className="p-6 text-sm text-fg-muted">
        {term ? "No matching files in the Sessions loaded so far." : "No available results in the Sessions loaded so far."}
      </p>}
    </div>
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-3.5 py-3 text-xs text-fg-muted">
      <p>{sessions.items.length} Sessions loaded · Search covers these Sessions</p>
      {sessions.hasMore && <button className={control} disabled={loading || sessions.isLoadingMore} onClick={sessions.loadMore}>
        {sessions.isLoadingMore ? "Loading…" : "Load more Sessions"}
      </button>}
    </footer>
  </section>;
}

function RecentArtifactActions({ sessionId, artifact, destinations, onArchive }: {
  sessionId: string;
  artifact: Pick<CollectedArtifact, "id" | "filename">;
  destinations: PaperlessDestination[];
  onArchive: () => void;
}) {
  const navigate = useNavigate();
  const { savedId, saving, save } = useSaveArtifact(sessionId, artifact.id);
  const actions = [savedId
    ? { label: "Open saved Artifact", onSelect: () => navigate(`/artifacts?q=${encodeURIComponent(savedId)}`) }
    : { label: saving ? "Saving…" : "Save to Artifacts", onSelect: () => void save(), disabled: saving },
  ...(destinations.length > 0 ? [{ label: "Archive to Paperless…", onSelect: onArchive }] : [])];
  return <RowActionsMenu actions={actions} label={`More actions for ${artifact.filename}`} />;
}

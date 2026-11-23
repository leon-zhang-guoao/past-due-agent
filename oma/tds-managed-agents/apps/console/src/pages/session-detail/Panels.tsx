import { useEffect, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { Modal } from "../../components/Modal";
import { PaperlessArtifactPublication, type PaperlessDestination } from "./PaperlessArtifactPublication";
export type { ArtifactPublication } from "./PaperlessArtifactPublication";
import { SaveArtifactButton } from "./SaveArtifactButton";
import { SessionAgentVersionStatus } from "./SessionAgentVersionStatus";

import { getActiveTenantId, readApiError, useApi } from "../../lib/api";

const DEFAULT_DEEPAGENTS_HARNESS_TOOLS = {
  write_todos: true,
  task: true,
  native_skills: true,
  materialize_skill_assets: true,
};

function withEffectiveHarnessConfig(
  panel: { kind: "agent" | "environment" | "vault"; id: string },
  data: Record<string, unknown>,
): Record<string, unknown> {
  if (panel.kind !== "agent") return data;
  const oma = data._oma;
  if (!oma || typeof oma !== "object" || (oma as { harness?: unknown }).harness !== "deepagents") {
    return data;
  }
  const harnessConfig = (oma as { harness_config?: unknown }).harness_config;
  const deepagents = harnessConfig && typeof harnessConfig === "object"
    ? (harnessConfig as { deepagents?: { tools?: Record<string, boolean> } }).deepagents
    : undefined;
  return {
    ...data,
    _oma: {
      ...(oma as Record<string, unknown>),
      effective_harness_config: {
        deepagents: {
          tools: {
            ...DEFAULT_DEEPAGENTS_HARNESS_TOOLS,
            ...(deepagents?.tools ?? {}),
          },
        },
      },
    },
  };
}

/**
 * Right-rail panels mounted from `SessionDetail`. Kept here so the main
 * session orchestrator stays focused on event stream + chat scaffolding —
 * the panels are stand-alone fetch-and-display widgets that only need a
 * session/resource id and a close handler.
 *
 * Two flavors:
 *   - `ResourcePanel` — fetch + JSON-dump an agent / environment / vault.
 *     Used when the user clicks a badge in the session header.
 *   - `FilesPanel` — list downloadable files exposed by the session's
 *     outputs capability.
 */

export function ResourcePanel({
  panel,
  onClose,
  agentBoundVersion,
}: {
  panel: { kind: "agent" | "environment" | "vault"; id: string };
  onClose: () => void;
  agentBoundVersion?: number;
}) {
  // useApi returns { api, streamEvents } — destructure the call function
  // explicitly. A previous version assigned the whole object to `api` and
  // then called `api(url)`, which threw "api is not a function" and white-
  // screened the page on first badge click.
  const { api } = useApi();
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setErr(null);
    const url =
      panel.kind === "agent"
        ? `/v1/agents/${panel.id}`
        : panel.kind === "environment"
        ? `/v1/environments/${panel.id}`
        : `/v1/vaults/${panel.id}`;
    api<Record<string, unknown>>(url)
      .then((d) => setData(d))
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    // `api` from useApi() is a fresh closure every render — including it in
    // deps caused setData → re-render → new api → effect refire → infinite
    // loop. The stable inputs are kind + id; api itself is callable as-is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel.kind, panel.id]);

  const linkPath =
    panel.kind === "agent"
      ? `/agents/${panel.id}`
      : panel.kind === "environment"
      ? `/environments/${panel.id}`
      : `/vaults/${panel.id}`;
  const titleKind = panel.kind[0].toUpperCase() + panel.kind.slice(1);

  // For agent / env, prefer name + description in the visible header.
  const displayName = (data?.name as string | undefined) ?? panel.id;
  const description = (data?.description as string | undefined) ?? null;

  return (
    <aside className="w-[420px] shrink-0 bg-bg-surface/30 flex flex-col min-h-0">
      <div className="px-4 py-3 flex items-start gap-3 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] uppercase tracking-wide text-fg-subtle font-mono">
            {titleKind}
          </div>
          <div className="text-base font-semibold text-fg truncate">{displayName}</div>
          {description && (
            <div className="text-xs text-fg-muted mt-0.5 line-clamp-2">{description}</div>
          )}
          <div className="text-[10px] font-mono text-fg-subtle mt-1 truncate">{panel.id}</div>
        </div>
        <button
          onClick={onClose}
          className="text-fg-subtle hover:text-fg-muted text-lg leading-none inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-8 sm:min-h-8 rounded hover:bg-bg-surface transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
          title="Close"
          aria-label="Close panel"
        >
          ×
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
        {panel.kind === "agent" && <SessionAgentVersionStatus agentId={panel.id} boundVersion={agentBoundVersion} placement="panel" />}
        {err && <div className="text-danger">Failed to load: {err}</div>}
        {!data && !err && <div className="text-fg-subtle">Loading…</div>}
        {data && (
          <pre className="font-mono text-fg-muted bg-bg-surface/60 rounded px-3 py-2 overflow-x-auto whitespace-pre-wrap break-all text-[11px]">
            {JSON.stringify(withEffectiveHarnessConfig(panel, data), null, 2)}
          </pre>
        )}
      </div>
      <div className="px-4 py-3 shrink-0">
        <Link
          to={linkPath}
          className="inline-flex items-center gap-1.5 text-sm text-info hover:text-info/80 font-medium"
        >
          Go to {panel.kind} →
        </Link>
      </div>
    </aside>
  );
}

interface SessionOutputFile {
  filename: string;
  size_bytes: number;
  uploaded_at: string;
  media_type: string;
}

export interface CollectedArtifact {
  id: string;
  kind?: "file" | "bundle";
  bundle?: { members: Array<{ path: string; size_bytes: number }>; entry_path?: string };
  filename: string;
  relative_path: string;
  size_bytes: number;
  sha256: string;
  sandbox_generation: number;
  collection_status: "complete";
  collected_at?: string;
  expires_at?: string;
}

interface OutputCollection {
  status: "running" | "complete" | "partial" | "failed";
  reason: "manual" | "turn-complete" | "teardown";
  observed_ms: number;
  attempt: number;
  sandbox_unavailable: boolean;
  discovered_count: number;
  discovered_bytes: number;
  collected_count: number;
  collected_bytes: number;
  limits: { max_files: number; max_total_bytes: number; max_file_bytes: number; timeout_ms: number; retries: number };
  files: Array<{ relative_path: string; status: "complete" | "failed" | "skipped"; attempts: number; error?: string }>;
  error?: string;
}
export interface ArtifactDelivery {
  kind?: "bundle";
  response_seq: number;
  path: string;
  size_bytes?: number;
  artifact_id?: string;
  error?: string;
  declared: boolean;
  sandbox_available: boolean;
}

interface SessionOutputsCapability {
  mode: "mounted" | "synchronized" | "collectable" | "unsupported" | "unknown";
  path?: string;
  workspace_path?: string;
  delivery_policy?: { mode: "manual" | "declared" | "directory"; expected_paths: string[] };
}

export function formatOutputBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function canPreviewArtifact(filename: string) {
  return /\.(?:html?|zip)$/i.test(filename);
}

export function collectedArtifactPreview(sessionId: string, artifact: { id: string; filename: string }) {
  const path = `/v1/sessions/${encodeURIComponent(sessionId)}/outputs/artifacts/${encodeURIComponent(artifact.id)}`;
  return { filename: artifact.filename, previewPath: `${path}/preview`, downloadPath: path };
}

export function ArtifactDownloadLink({ sessionId, artifact, children, className }: {
  sessionId: string;
  artifact: CollectedArtifact;
  children: string;
  className?: string;
}) {
  const href = `/v1/sessions/${encodeURIComponent(sessionId)}/outputs/artifacts/${encodeURIComponent(artifact.id)}`;
  return <OutputDownloadLink href={href} filename={artifact.filename} className={className}>{children}</OutputDownloadLink>;
}

export function OutputDownloadLink({ href, filename, children, className, ariaLabel }: {
  href: string;
  filename: string;
  children: string;
  className?: string;
  ariaLabel?: string;
}) {
  return <a href={href} download={filename} className={className} onClick={(event) => {
    const tenant = getActiveTenantId();
    if (!tenant) return;
    event.preventDefault();
    void (async () => {
      try {
        const response = await fetch(href, { credentials: "include", headers: { "x-active-tenant": tenant } });
        if (!response.ok) throw new Error(readApiError(await response.json().catch(() => ({})), response.status).message);
        const url = URL.createObjectURL(await response.blob());
        const download = document.createElement("a");
        download.href = url;
        download.download = filename;
        download.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Artifact download failed");
      }
    })();
  }} aria-label={ariaLabel}>{children}</a>;
}

export function SessionArtifactPreviewButton({ sessionId, artifact }: {
  sessionId: string;
  artifact: CollectedArtifact;
}) {
  const { api } = useApi();
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  if (!/\.(?:html?|zip)$/i.test(artifact.filename)) return null;
  const open = async () => {
    setLoading(true);
    setError(undefined);
    try {
      const result = await api<{ url: string; expires_at: string }>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/outputs/artifacts/${encodeURIComponent(artifact.id)}/preview`,
        { method: "POST", body: "{}" },
      );
      setPreviewUrl(result.url);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Preview is unavailable.";
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };
  return <>
    <button type="button" className="text-info hover:underline" disabled={loading} onClick={() => void open()}>
      {loading ? "Preparing preview…" : "Preview"}
    </button>
    {previewUrl && <Modal open onClose={() => setPreviewUrl(undefined)} title={artifact.filename} subtitle="Session output preview" maxWidth="max-w-5xl">
      <iframe
        title={`Preview of ${artifact.filename}`}
        src={previewUrl}
        referrerPolicy="no-referrer"
        className="h-[min(70vh,48rem)] w-full rounded border border-border bg-white"
      />
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </Modal>}
  </>;
}

export function FilesPanel({
  sessionId,
  onClose,
  responseSeq,
  publicationArtifact,
  onOutputsChanged,
  onPreview,
  conversationOutputs,
}: {
  sessionId: string;
  onClose: () => void;
  responseSeq?: number;
  publicationArtifact?: CollectedArtifact;
  onOutputsChanged?: () => void;
  onPreview?: (artifact: CollectedArtifact) => void;
  conversationOutputs?: { artifacts: CollectedArtifact[]; deliveries: ArtifactDelivery[] };
}) {
  const { api } = useApi();
  const [files, setFiles] = useState<SessionOutputFile[] | null>(null);
  const [artifacts, setArtifacts] = useState<CollectedArtifact[]>([]);
  const [deliveries, setDeliveries] = useState<ArtifactDelivery[]>([]);
  const [collection, setCollection] = useState<OutputCollection | null>(null);
  const [relativePath, setRelativePath] = useState("");
  const [workspace, setWorkspace] = useState(responseSeq !== undefined);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const [capability, setCapability] = useState<SessionOutputsCapability>({ mode: "unknown" });
  const [err, setErr] = useState<string | null>(null);
  const [destinations, setDestinations] = useState<PaperlessDestination[]>([]);
  const [selectedArtifact, setSelectedArtifact] = useState(publicationArtifact);

  useEffect(() => {
    setFiles(null);
    setErr(null);
    api<{ data: SessionOutputFile[]; artifacts?: CollectedArtifact[]; deliveries?: ArtifactDelivery[]; collection?: OutputCollection; has_more: boolean; session_outputs?: SessionOutputsCapability }>(
      `/v1/sessions/${sessionId}/outputs`,
    )
      .then((d) => {
        setFiles(d.data ?? []);
        setArtifacts(d.artifacts ?? []);
        setDeliveries(d.deliveries ?? []);
        setCollection(d.collection ?? null);
        setCapability(d.session_outputs ?? { mode: "unknown" });
      })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)));
    void api<{ data: PaperlessDestination[] }>("/v1/paperless-connections/available")
      .then((value) => { setDestinations(value.data); })
      .catch(() => setDestinations([]));
    // api closure changes every render; sessionId is the only stable input
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (!conversationOutputs) return;
    setArtifacts(conversationOutputs.artifacts);
    setDeliveries(conversationOutputs.deliveries);
  }, [conversationOutputs]);

  useEffect(() => {
    setSelectedArtifact(publicationArtifact);
  }, [publicationArtifact]);

  const collect = async (directory = false, candidate?: ArtifactDelivery) => {
    const rawPath = candidate?.path ?? relativePath.trim();
    if (!directory && !rawPath) return;
    setCollecting(true);
    setErr(null);
    try {
      const prefix = capability.workspace_path ? `${capability.workspace_path.replace(/\/+$/, "")}/` : "";
      const path = workspace && prefix && rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) : rawPath;
      await api(`/v1/sessions/${sessionId}/outputs/${directory ? "collect-directory" : "collect"}`, {
        method: "POST",
        body: JSON.stringify(directory ? {} : { relative_path: path,
          ...(workspace || candidate ? { scope: "workspace" } : {}),
          ...(candidate ? { response_seq: candidate.response_seq }
            : workspace && responseSeq !== undefined ? { attach_to_response_seq: responseSeq } : {}) }),
      });
      const listed = await api<{ data: SessionOutputFile[]; artifacts?: CollectedArtifact[]; deliveries?: ArtifactDelivery[]; collection?: OutputCollection }>(`/v1/sessions/${sessionId}/outputs`);
      setFiles(listed.data ?? []);
      setArtifacts(listed.artifacts ?? []);
      setDeliveries(listed.deliveries ?? []);
      setCollection(listed.collection ?? null);
      setRelativePath("");
      onOutputsChanged?.();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setCollecting(false);
    }
  };
  const focusedSeq = responseSeq ?? deliveries[0]?.response_seq;
  const candidates = deliveries.filter((item) => item.response_seq === focusedSeq && !item.artifact_id);
  const focusedArtifacts = responseSeq === undefined ? artifacts : artifacts.filter((artifact) =>
    deliveries.some((item) => item.response_seq === responseSeq && item.artifact_id === artifact.id));
  const setDeliveryMode = async (mode: "manual" | "declared" | "directory") => {
    const policy = { mode, expected_paths: capability.delivery_policy?.expected_paths ?? [] };
    setSavingPolicy(true);
    setErr(null);
    try {
      await api(`/v1/sessions/${sessionId}`, { method: "POST", body: JSON.stringify({ metadata: { output_delivery: policy } }) });
      setCapability((current) => ({ ...current, delivery_policy: policy }));
    } catch (error) { setErr(error instanceof Error ? error.message : String(error)); }
    finally { setSavingPolicy(false); }
  };

  return (
    <aside className="w-[420px] shrink-0 bg-bg-surface/30 flex flex-col min-h-0">
      <div className="px-4 py-3 flex items-start gap-3 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="text-base font-semibold text-fg">Session outputs</div>
        </div>
        <button
          onClick={onClose}
          className="text-fg-subtle hover:text-fg-muted text-lg leading-none inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-8 sm:min-h-8 rounded hover:bg-bg-surface transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
          title="Close"
          aria-label="Close panel"
        >
          ×
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-4 text-xs">
        {capability.mode === "collectable" && (
          <div className="mb-4">
          {capability.delivery_policy && <label className="mb-2 block">
            Automatic collection{" "}
            <select value={capability.delivery_policy.mode} disabled={savingPolicy}
              onChange={(event) => void setDeliveryMode(event.target.value as "manual" | "declared" | "directory")}
              className="rounded border border-border bg-bg-surface px-2 py-1">
              <option value="manual">Manual only</option>
              <option value="declared">Declared outputs</option>
              <option value="directory">Declared outputs and output directory</option>
            </select>
          </label>}
          {capability.workspace_path && <label className="mb-2 block">
            Collect from{" "}
            <select value={workspace ? "workspace" : "outputs"} onChange={(event) => setWorkspace(event.target.value === "workspace")}
              className="rounded border border-border bg-bg-surface px-2 py-1">
              <option value="outputs">Output directory</option>
              <option value="workspace">Sandbox workspace</option>
            </select>
          </label>}
          <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); void collect(); }}>
            <input
              aria-label="Output path"
              value={relativePath}
              onChange={(event) => setRelativePath(event.target.value)}
              placeholder={workspace ? "Path inside the sandbox workspace" : "Relative path in outputs directory"}
              className="min-w-0 flex-1 rounded border border-border bg-bg-surface px-2 py-1 font-mono"
            />
            <button type="submit" disabled={collecting || !relativePath.trim()} className="rounded bg-info px-2 py-1 text-white disabled:opacity-50">
              {collecting ? "Collecting…" : "Collect"}
            </button>
            <button type="button" onClick={() => void collect(true)} disabled={collecting} className="rounded border border-border px-2 py-1 disabled:opacity-50">
              {collection?.status === "partial" || collection?.status === "failed" ? "Retry all" : "Collect all"}
            </button>
          </form>
          </div>
        )}
        {candidates.length > 0 && <section className="mb-3 rounded border border-border p-2">
          <div className="font-medium text-fg">Outputs from this response</div>
          {candidates.map((item) => !item.path ? <div key="scan" className="py-1 text-fg-subtle">{item.error}</div> : <div key={item.path} className="flex items-center gap-2 py-1">
            <div className="min-w-0 flex-1">
              <div className="break-all font-mono">{item.path}</div>
              <div className="text-fg-subtle">{!item.sandbox_available ? "Sandbox unavailable" : item.error ??
                (item.kind === "bundle" ? "Bundle" : item.size_bytes === undefined ? "Declared file" : formatOutputBytes(item.size_bytes))}</div>
            </div>
            <button type="button" className="text-info disabled:opacity-50" disabled={collecting || !item.sandbox_available || (item.size_bytes === undefined && item.kind !== "bundle")}
              aria-label={`Collect ${item.path}`}
              onClick={() => void collect(false, item)}>Collect</button>
          </div>)}
        </section>}
        {collection && (
          <div className="mb-3 rounded border border-border p-2 text-fg-subtle">
            <div className="font-medium text-fg">Collection {collection.status} · attempt {collection.attempt} · {(collection.observed_ms / 1000).toFixed(1)} s</div>
            <div>{collection.collected_count}/{collection.discovered_count} files · {formatOutputBytes(collection.collected_bytes)}/{formatOutputBytes(collection.discovered_bytes)}</div>
            <div>Limits: {collection.limits.max_files} files, {formatOutputBytes(collection.limits.max_file_bytes)} per file, {formatOutputBytes(collection.limits.max_total_bytes)} total, {(collection.limits.timeout_ms / 1000).toFixed(0)} s, {collection.limits.retries} retries</div>
            {collection.sandbox_unavailable && <div className="text-danger">Sandbox unavailable; remaining files cannot be collected.</div>}
            {collection.error && <div className="text-danger">{collection.error}</div>}
            {collection.files.filter((file) => file.status !== "complete").map((file) => <div key={file.relative_path} className="text-danger">{file.relative_path}: {file.status} ({file.attempts} attempts) {file.error}</div>)}
          </div>
        )}
        {err && <div className="text-danger">Failed to load: {err}</div>}
        {!files && !err && <div className="text-fg-subtle">Loading…</div>}
        {files && files.length === 0 && artifacts.length === 0 && (
          <div className="text-fg-subtle">
            {capability.mode === "unsupported"
              ? "This execution environment does not expose session outputs."
              : capability.mode === "unknown"
                ? "This runtime has not reported whether it can expose session outputs."
                : capability.mode === "collectable"
                  ? <>No artifacts collected yet. Write a file under <code className="font-mono">{capability.path}</code> and enter its relative path above.</>
                  : <>No output files have been created for this session yet. To make a file downloadable, write it to <code className="font-mono">{capability.path ?? "/mnt/session/outputs"}</code>.</>}
          </div>
        )}
        {files && files.length > 0 && (
          <ul className="space-y-1.5">
            {files.map((f) => (
              <li
                key={f.filename}
                className="flex items-center gap-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <a
                    href={`/v1/sessions/${sessionId}/outputs/${encodeURIComponent(f.filename)}`}
                    download={f.filename}
                    className="font-mono text-fg hover:text-info truncate block"
                    title={f.filename}
                  >
                    {f.filename}
                  </a>
                  <div className="text-[10px] text-fg-subtle mt-0.5">
                    {formatOutputBytes(f.size_bytes)} · {f.media_type} · {new Date(f.uploaded_at).toLocaleString()}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {focusedArtifacts.length > 0 && (
          <ul className="mt-3 space-y-1.5">
            {focusedArtifacts.map((artifact) => (
              <li key={artifact.id} className="py-2">
                <ArtifactDownloadLink sessionId={sessionId} artifact={artifact} className="font-mono text-info hover:underline">
                  {artifact.relative_path}
                </ArtifactDownloadLink>
                <div className="text-[10px] text-fg-subtle mt-0.5">
                  {artifact.kind === "bundle" && "Bundle · "}{formatOutputBytes(artifact.size_bytes)} · {artifact.collection_status} · generation {artifact.sandbox_generation}
                  {artifact.expires_at && <> · expires {new Date(artifact.expires_at).toLocaleString()}</>}
                </div>
                <div className="text-[10px] font-mono text-fg-subtle break-all">SHA-256 {artifact.sha256}</div>
                <div className="mt-1 flex flex-wrap gap-3">
                  {onPreview && canPreviewArtifact(artifact.filename) && <button type="button" onClick={() => onPreview(artifact)}
                    className="text-info hover:underline">Preview</button>}
                  <SaveArtifactButton key={`${sessionId}:${artifact.id}`} sessionId={sessionId} artifactId={artifact.id}
                    className="text-info hover:underline" />
                  {destinations.length > 0 && <button type="button" onClick={() => { setSelectedArtifact({ ...artifact }); }}
                    className="text-info hover:underline">Publish to Paperless…</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
        <PaperlessArtifactPublication key={sessionId} sessionId={sessionId} artifact={selectedArtifact}
          destinations={destinations} onOutputsChanged={onOutputsChanged} />
      </div>
    </aside>
  );
}

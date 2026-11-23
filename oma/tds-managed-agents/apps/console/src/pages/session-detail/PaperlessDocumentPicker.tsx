import type { SessionResource } from "@open-managed-agents/api-types";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useApi } from "../../lib/api";
import { useApiQuery } from "../../lib/useApiQuery";

interface Summary {
  id: number;
  title: string;
  original_file_name: string | null;
  versions: Array<{ id: number; version_label: string | null; added: string }>;
}
interface Page { count: number; next_page: number | null; previous_page: number | null; results: Summary[] }
interface Variant { filename: string; media_type: string; size_bytes: number; checksum: string; selectable: boolean; reason?: string }
interface Detail { document: Summary; version_id: number; original: Variant; archive: Variant | null }
interface SelectedDocument { detail: Detail; variant: "original" | "archive" }
interface AttachedDocument { type: string; connection_id?: string; document_id?: number; version_id?: number; variant?: string; filename?: string }

export function PaperlessDocumentPicker({ sessionId, attachedResources = [], onAttached }: {
  sessionId: string;
  attachedResources?: AttachedDocument[];
  onAttached(resources?: SessionResource[]): Promise<unknown>;
}) {
  const { api } = useApi();
  const connections = useApiQuery<{ data: Array<{ id: string; name: string; approved_scope: string }> }>("/v1/paperless-connections/available");
  const [connectionId, setConnectionId] = useState("");
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Map<number, SelectedDocument>>(() => new Map());
  const [loadingDocumentId, setLoadingDocumentId] = useState<number | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [conflict, setConflict] = useState("");
  const attachedKeys = useMemo(() => new Set(attachedResources
    .filter((resource) => resource.type === "paperless_document" && resource.connection_id === connectionId)
    .map((resource) => `${resource.document_id}:${resource.version_id}:${resource.variant}`)), [attachedResources, connectionId]);
  const base = connectionId ? `/v1/paperless-connections/${encodeURIComponent(connectionId)}/documents` : null;
  const list = useApiQuery<Page>(base, { page: String(page), page_size: "10", text: search }, { staleTime: 0 });
  const selectedRows = [...selected.values()];

  const toggleDocument = async (document: Summary) => {
    if (selected.has(document.id)) {
      setSelected((current) => { const next = new Map(current); next.delete(document.id); return next; });
      return;
    }
    const versionId = document.versions.at(-1)?.id;
    if (!versionId || !base) return;
    setLoadingDocumentId(document.id);
    try {
      const detail = await api<Detail>(`${base}/${document.id}?version=${encodeURIComponent(String(versionId))}`, { quiet: true });
      setSelected((current) => new Map(current).set(document.id, { detail, variant: "original" }));
    } catch {
      toast.error(`Could not load ${document.title}`);
    } finally {
      setLoadingDocumentId(null);
    }
  };

  const changeVersion = async (documentId: number, versionId: number) => {
    if (!base) return;
    setLoadingDocumentId(documentId);
    try {
      const detail = await api<Detail>(`${base}/${documentId}?version=${encodeURIComponent(String(versionId))}`, { quiet: true });
      setSelected((current) => {
        const next = new Map(current);
        if (next.has(documentId)) next.set(documentId, { detail, variant: "original" });
        return next;
      });
    } catch {
      toast.error("Could not load the selected Paperless version");
    } finally {
      setLoadingDocumentId(null);
    }
  };

  const attachSelected = async () => {
    if (!connectionId || selectedRows.length === 0) return;
    setAttaching(true);
    setConflict("");
    const addedResources: SessionResource[] = [];
    let attachedCount = 0;
    let failedCount = 0;
    try {
      for (const item of selectedRows) {
        const variant = item.detail[item.variant];
        if (!variant?.selectable || attachedKeys.has(`${item.detail.document.id}:${item.detail.version_id}:${item.variant}`)) continue;
        try {
          const added = await api<SessionResource>(`/v1/sessions/${sessionId}/resources`, { method: "POST", body: JSON.stringify({
            type: "paperless_document", connection_id: connectionId, document_id: item.detail.document.id,
            version_id: item.detail.version_id, variant: item.variant, expected_checksum: variant.checksum,
          }), quiet: true });
          addedResources.push(added);
          attachedCount += 1;
        } catch (error) {
          failedCount += 1;
          if (error && typeof error === "object" && "status" in error && error.status === 409) {
            setConflict("A selected Paperless file changed since it was loaded. Refresh the details and attach again.");
          }
        }
      }
      await onAttached(addedResources);
      if (attachedCount) toast.success(`Attached ${attachedCount} Paperless document${attachedCount === 1 ? "" : "s"} to this session`);
      if (failedCount) toast.error(`${failedCount} document${failedCount === 1 ? "" : "s"} could not be attached; review the selected files and retry.`);
    } finally { setAttaching(false); }
  };

  return <section className="space-y-3" aria-label="Browse Paperless documents">
    <div>
      <h2 className="text-lg font-semibold text-fg">Paperless documents</h2>
      <p className="mt-1 text-sm text-fg-muted">Search the approved Paperless connection, select files across pages, and attach the chosen versions to this Session.</p>
    </div>
    <select aria-label="Paperless connection" disabled={attaching || loadingDocumentId !== null} className="w-full rounded border border-border bg-bg p-2 text-sm" value={connectionId}
      onChange={(event) => { setConnectionId(event.target.value); setPage(1); setSelected(new Map()); setConflict(""); }}>
      <option value="">Choose an authorized connection</option>
      {(connections.data?.data ?? []).map((entry) => <option key={entry.id} value={entry.id}>{entry.name} · {entry.approved_scope}</option>)}
    </select>
    {connections.error && <p role="alert" className="text-sm text-danger">Could not load Paperless connections.</p>}
    {connectionId && <>
      <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); setSearch(searchDraft.trim()); setPage(1); }}>
        <input aria-label="Search Paperless documents" className="min-w-0 flex-1 rounded border border-border bg-bg p-2 text-sm" value={searchDraft} onChange={(event) => setSearchDraft(event.target.value)} placeholder="Search title and content" />
        <Button size="sm" type="submit">Search</Button>
      </form>
      {list.isLoading && <p className="text-sm text-fg-muted">Loading Paperless documents…</p>}
      {list.error && <p role="alert" className="text-sm text-danger">Paperless search failed. Check the connection and try again.</p>}
      {!list.isLoading && !list.error && list.data?.count === 0 && <p className="text-sm text-fg-muted">No Paperless documents found.</p>}
      {!list.error && <div className="divide-y divide-border rounded-lg border border-border">
        {(list.data?.results ?? []).map((document) => {
          const isSelected = selected.has(document.id);
          const latestVersion = document.versions.at(-1);
          const alreadyAttached = !!latestVersion && attachedKeys.has(`${document.id}:${latestVersion.id}:original`);
          return <div key={document.id} className="flex items-start gap-3 p-3">
            <input aria-label={`Select ${document.title}`} type="checkbox" className="mt-1 size-4 accent-primary"
              checked={isSelected} disabled={loadingDocumentId !== null}
              onChange={() => void toggleDocument(document)} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="font-medium text-fg">{document.title}</span>
                <span className="text-xs text-fg-muted">#{document.id}</span>
                {alreadyAttached && <span className="text-xs text-success">Already attached</span>}
              </div>
              <div className="mt-1 grid gap-x-4 gap-y-1 text-xs text-fg-muted sm:grid-cols-2">
                <span className="truncate" title={document.original_file_name ?? "Original file"}>File: {document.original_file_name ?? "Original file"}</span>
                <span>{document.versions.length} version(s){latestVersion ? ` · latest ${latestVersion.version_label || `#${latestVersion.id}`} · ${new Date(latestVersion.added).toLocaleDateString()}` : ""}</span>
              </div>
              {loadingDocumentId === document.id && <p className="mt-1 text-xs text-fg-muted">Loading version details…</p>}
            </div>
          </div>;
        })}
      </div>}
      {list.data && <div className="flex items-center justify-between text-xs text-fg-muted">
        <Button size="sm" variant="outline" disabled={!list.data.previous_page} onClick={() => setPage(list.data!.previous_page!)}>Previous</Button>
        <span>Page {page} · {list.data.count} document(s)</span>
        <Button size="sm" variant="outline" disabled={!list.data.next_page} onClick={() => setPage(list.data!.next_page!)}>Next</Button>
      </div>}
      {selectedRows.length > 0 && <section className="space-y-3 rounded-lg border border-border p-4" aria-label="Selected Paperless documents">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><h3 className="font-semibold text-fg">Selected files <span className="text-fg-muted">({selectedRows.length})</span></h3>
            <p className="text-xs text-fg-muted">Choose a version and file for each document before attaching.</p></div>
          <Button size="sm" disabled={attaching || selectedRows.every((item) => attachedKeys.has(`${item.detail.document.id}:${item.detail.version_id}:${item.variant}`)
            || !item.detail[item.variant]?.selectable)} onClick={() => void attachSelected()}>
            {attaching ? "Attaching…" : `Attach selected (${selectedRows.length})`}
          </Button>
        </div>
        {selectedRows.map(({ detail, variant }) => {
          const selectedVariant = detail[variant];
          const attached = attachedKeys.has(`${detail.document.id}:${detail.version_id}:${variant}`);
          return <article key={detail.document.id} className="grid gap-3 rounded-md bg-bg-subtle p-3 lg:grid-cols-[minmax(0,1fr)_12rem_11rem]">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-fg" title={detail.document.title}>{detail.document.title}</div>
              <div className="mt-1 break-all text-xs text-fg-muted">{selectedVariant?.filename} · {selectedVariant?.media_type} · {selectedVariant?.size_bytes.toLocaleString()} bytes</div>
              {selectedVariant && <div className="mt-1 break-all font-mono text-[10px] text-fg-subtle">SHA-256 {selectedVariant.checksum}</div>}
              {attached && <p className="mt-1 text-xs text-success">This exact version and file are already attached.</p>}
              {selectedVariant && !selectedVariant.selectable && <p className="mt-1 text-xs text-danger">{selectedVariant.reason}</p>}
            </div>
            <select aria-label={`Version for ${detail.document.title}`} value={detail.version_id} disabled={loadingDocumentId === detail.document.id}
              onChange={(event) => void changeVersion(detail.document.id, Number(event.target.value))} className="rounded border border-border bg-bg p-2 text-sm">
              {detail.document.versions.map((version) => <option key={version.id} value={version.id}>Version {version.id}{version.version_label ? ` · ${version.version_label}` : ""} · {new Date(version.added).toLocaleDateString()}</option>)}
            </select>
            <select aria-label={`File variant for ${detail.document.title}`} value={variant}
              onChange={(event) => setSelected((current) => { const next = new Map(current); next.set(detail.document.id, { detail, variant: event.target.value as "original" | "archive" }); return next; })}
              className="rounded border border-border bg-bg p-2 text-sm">
              <option value="original">Original file</option>{detail.archive && <option value="archive">Archive PDF</option>}
            </select>
          </article>;
        })}
        {conflict && <p role="alert" className="text-sm text-danger">{conflict}</p>}
      </section>}
    </>}
  </section>;
}

import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { DownloadIcon, LinkIcon, TrashIcon, UploadIcon } from "lucide-react";
import { useApi, getActiveTenantId } from "../lib/api";
import { toast } from "sonner";
import { DataTable, type ColumnDef } from "../components/DataTable";
import { FacetedFilter } from "../components/FacetedFilter";
import { FilterChip } from "../components/FilterChip";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { useApiQuery, useInfiniteApiQuery } from "../lib/useApiQuery";
import { PopoverContent } from "@/components/ui/popover";
import type { FileRecord as ApiFileRecord } from "@open-managed-agents/api-types";
import { ResourceVisibilityControl } from "../components/ResourceVisibilityControl";
import { useResourcePermissions, type ResourceAccessFields } from "../hooks/useResourcePermissions";
type FileRecord = ApiFileRecord & ResourceAccessFields;
import type { SessionRecord as Session } from "../types/session";

interface ListResponse {
  data: FileRecord[];
  has_more?: boolean;
  first_id?: string;
  last_id?: string;
}

const ALL_SCOPE = "";

export function FilesList() {
  const permissions = useResourcePermissions();
  const { api } = useApi();
  // Server-driven scope filter — `""` is the "All sessions" sentinel
  // (FacetedFilter requires a value, server treats undefined as no
  // filter), any other value is a real session id passed through as
  // `scope_id`.
  const [scopeId, setScopeId] = useState<string>(ALL_SCOPE);
  const [search, setSearch] = useState("");
  const [uploadVisibility, setUploadVisibility] = useState<"private" | "workspace">("private");
  const uploadRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [attachFile, setAttachFile] = useState<FileRecord | null>(null);
  const [attachSessionId, setAttachSessionId] = useState("");
  const [attaching, setAttaching] = useState(false);

  const handleUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !permissions.canCreate("file")) return;
    setUploading(true);
    let uploaded = 0;
    try {
      for (const file of Array.from(fileList)) {
        const fd = new FormData();
        fd.append("file", file);
        if (scopeId) fd.append("scope_id", scopeId);
        fd.append("downloadable", "true");
        fd.append("visibility", uploadVisibility);
        await api(`/v1/files`, { method: "POST", body: fd });
        uploaded++;
      }
      toast.success(`Uploaded ${uploaded} file${uploaded > 1 ? "s" : ""}`);
      refreshFiles();
    } catch {
      if (uploaded > 0) {
        toast.warning(`Uploaded ${uploaded} file(s), but some failed`);
        refreshFiles();
      }
    } finally {
      setUploading(false);
      if (uploadRef.current) uploadRef.current.value = "";
    }
  };

  // Files endpoint follows the Anthropic Files API shape — `before_id`
  // for the cursor param and `last_id` (only when `has_more` is true) for
  // the next-page cursor — instead of OMA's standard `cursor` /
  // `next_cursor`. useInfiniteApiQuery accepts adapter overrides for both.
  const filesParams = useMemo(
    () => ({ scope_id: scopeId || undefined, q: search.trim() || undefined }),
    [scopeId, search],
  );
  const {
    items,
    isLoading: loading,
    hasMore,
    isLoadingMore,
    loadMore,
    refresh: refreshFiles,
  } = useInfiniteApiQuery<FileRecord>("/v1/files", {
    limit: 20,
    params: filesParams,
    cursorParam: "before_id",
    getNextCursor: (res) => {
      const r = res as ListResponse;
      return r.has_more ? r.data[r.data.length - 1]?.id : undefined;
    },
  });

  // Sessions for the Scope chip's option list. One-shot fetch of the
  // top 200 sessions visible to the user — same approach AgentsList
  // takes for its callable-agents dropdown. Sessions beyond the cap
  // aren't listed; users with a long tail still have the search box
  // inside the FacetedFilter (cmdk type-ahead) to find what they need
  // by id substring.
  const { data: sessionsRes } = useApiQuery<{ data: Session[] }>(
    "/v1/sessions",
    { limit: "200" },
  );
  const sessions = sessionsRes?.data ?? [];

  // Scope option list — "All" maps to no filter, every other option
  // carries the real session id and labels with the session title (or
  // the id when the title is blank).
  const scopeOptions = useMemo(
    () => [
      { value: ALL_SCOPE, label: "All sessions" },
      ...sessions.map((s) => ({
        value: s.id,
        label: s.title?.trim() ? `${s.title} (${s.id})` : s.id,
      })),
    ],
    [sessions],
  );

  // Pretty label for the active chip — falls back to the bare id when
  // the session isn't in our cached list (e.g. user landed via deep
  // link to a session beyond the 200-row cap).
  const scopeDisplay = useMemo(() => {
    if (!scopeId) return undefined;
    const hit = sessions.find((s) => s.id === scopeId);
    return hit?.title?.trim() ? hit.title : scopeId;
  }, [scopeId, sessions]);

  // Direct fetch for binary download — api() always parses JSON, and we need
  // the raw blob. Mirror its tenant-pin header so downloads honor the active
  // workspace, not the user's default tenant.
  const download = async (f: FileRecord) => {
    try {
      const activeTenant = getActiveTenantId();
      const res = await fetch(`/v1/files/${f.id}/content`, {
        credentials: "include",
        headers: activeTenant ? { "x-active-tenant": activeTenant } : {},
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const message = (body as { error?: string }).error || `HTTP ${res.status}`;
        toast.error(`Download failed: ${message}`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = f.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(`Download failed: ${e instanceof Error ? e.message : "network error"}`);
    }
  };

  const remove = async (f: FileRecord) => {
    if (!permissions.canDelete("file", f)) return;
    if (!confirm(`Delete "${f.filename}"? The R2 object and metadata both go. This cannot be undone.`)) return;
    try {
      await api(`/v1/files/${f.id}`, { method: "DELETE" });
      // Invalidate every /v1/files query (any scope filter) so the page
      // refetches — useInfiniteApiQuery exposes refresh() which bounces
      // back to page 0. Cheaper than maintaining a local optimistic
      // copy; the next refetch lands fresh server truth.
      refreshFiles();
    } catch {
      // toasted
    }
  };

  const addToSession = async () => {
    if (!attachFile || !attachSessionId || !permissions.canUse("file", attachFile)
      || !permissions.canUpdate("session", sessions.find(session => session.id === attachSessionId))) return;
    setAttaching(true);
    try {
      await api(`/v1/sessions/${attachSessionId}/resources`, {
        method: "POST",
        body: JSON.stringify({ type: "file", file_id: attachFile.id }),
      });
      toast.success(`Added \"${attachFile.filename}\" to this session`);
      setAttachFile(null);
      setAttachSessionId("");
    } catch {
      // api surfaces the error toast
    } finally {
      setAttaching(false);
    }
  };

  const columns = useMemo<ColumnDef<FileRecord>[]>(
    () => [
      { id: "visibility", header: "Visibility", cell: ({ row }) => <ResourceVisibilityControl resource={row.original} /> },
      {
        id: "filename",
        accessorKey: "filename",
        header: "Filename",
        cell: ({ row }) => (
          <span title={row.original.filename} className="font-medium text-fg truncate inline-block max-w-[280px] align-bottom">
            {row.original.filename}
          </span>
        ),
        enableHiding: false,
      },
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
        id: "media_type",
        accessorKey: "media_type",
        header: "Type",
        cell: ({ row }) => (
          <span className="text-fg-muted text-xs">{row.original.media_type}</span>
        ),
      },
      {
        id: "size",
        accessorFn: (f) => f.size_bytes,
        header: "Size",
        cell: ({ row }) => (
          <span className="text-fg-muted text-xs tabular-nums">
            {formatBytes(row.original.size_bytes)}
          </span>
        ),
      },
      {
        id: "scope",
        accessorFn: (f) => f.scope_id ?? "",
        header: "Scope",
        cell: ({ row }) =>
          row.original.scope_id ? (
            <Link
              to={`/sessions/${row.original.scope_id}`}
              onClick={(e) => e.stopPropagation()}
              className="text-brand hover:underline text-xs font-mono"
            >
              {row.original.scope_id}
            </Link>
          ) : (
            <span className="text-fg-subtle text-xs">—</span>
          ),
      },
      {
        id: "created",
        accessorFn: (f) => f.created_at,
        header: "Created",
        cell: ({ row }) => (
          <span className="text-fg-muted text-xs whitespace-nowrap">
            {new Date(row.original.created_at).toLocaleString()}
          </span>
        ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => {
          const f = row.original;
          return (
            <RowActionsMenu
              label={`Actions for ${f.filename}`}
              actions={[
                ...(f.downloadable
                  ? [
                      {
                        label: "Download",
                        icon: <DownloadIcon className="size-4" />,
                        onSelect: () => {
                          void download(f);
                        },
                      },
                    ]
                  : []),
                ...(!f.scope_id
                  ? [{
                      label: "Add to session…",
                      disabled: !permissions.canUse("file", f),
                      icon: <LinkIcon className="size-4" />,
                      onSelect: () => {
                        setAttachFile(f);
                        setAttachSessionId("");
                      },
                    }]
                  : []),
                {
                  label: "Delete",
                  icon: <TrashIcon className="size-4" />,
                  destructive: true,
                  disabled: !permissions.canDelete("file", f),
                  onSelect: () => {
                    void remove(f);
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
    [permissions, api, refreshFiles],
  );

  const filters = (
    <FilterChip
      label="Scope"
      active={scopeId !== ALL_SCOPE}
      display={scopeDisplay}
      onClear={() => setScopeId(ALL_SCOPE)}
    >
      <PopoverContent
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className="w-80 p-0"
      >
        <FacetedFilter
          options={scopeOptions}
          value={scopeId}
          onValueChange={(v) => setScopeId(v)}
          searchPlaceholder="Session id or title..."
        />
      </PopoverContent>
    </FilterChip>
  );

  return (
    <>
      <input
        ref={uploadRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => void handleUpload(e.target.files)}
      />
      <DataTable<FileRecord>
        searchPlaceholder="Search files by name…"
        searchValue={search}
        onSearchChange={setSearch}
        filters={filters}
        headerActions={<>
          <label className="inline-flex flex-col items-start gap-0.5 text-xs text-fg-muted">
            <span>New files visibility</span>
            <select aria-label="New files visibility" value={uploadVisibility} onChange={(event) => setUploadVisibility(event.target.value as "private" | "workspace")} disabled={uploading || !permissions.canCreate("file")} className="rounded-md border border-border bg-bg px-2 py-1 text-xs text-fg">
              <option value="private">Private</option>
              <option value="workspace">Workspace</option>
            </select>
            <span className="text-[11px] text-fg-subtle">Set at upload; admins and owners change it later in Permissions.</span>
          </label>
          <button
            onClick={() => uploadRef.current?.click()}
            disabled={uploading || !permissions.canCreate("file")}
            className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand/90 disabled:opacity-50 transition-colors"
          >
            <UploadIcon className="size-3.5" />
            {uploading ? "Uploading…" : "Upload"}
          </button>
        </>}
        data={items}
        loading={loading}
        getRowId={(f) => f.id}
        hasMore={hasMore}
        loadingMore={isLoadingMore}
        onLoadMore={loadMore}
        emptyTitle={search.trim() ? "No matching files" : scopeId ? "No files in this scope" : "No files yet"}
        emptyKind="file"
        emptySubtitle={
          search.trim()
            ? "Try a different filename or clear the search."
            : scopeId
            ? "Try clearing the scope filter, or check the session id."
            : <>Click <strong>Upload</strong> above, or use <code className="text-xs">POST /v1/files</code> / the AMA SDK.</>
        }
        columns={columns}
      />
      {attachFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4" role="dialog" aria-modal="true" aria-labelledby="attach-workspace-file-title">
          <div className="w-full max-w-lg rounded-xl border border-border bg-bg shadow-xl">
            <div className="border-b border-border px-5 py-4">
              <h2 id="attach-workspace-file-title" className="text-base font-semibold text-fg">Add to session</h2>
              <p className="mt-1 text-sm text-fg-muted">
                <span className="font-medium text-fg">{attachFile.filename}</span> will be available only to the session you select. The original workspace file will not be copied or deleted.
              </p>
            </div>
            <div className="space-y-2 px-5 py-4">
              <label className="text-xs font-medium text-fg-muted" htmlFor="workspace-file-session">Session</label>
              <select
                id="workspace-file-session"
                value={attachSessionId}
                onChange={(event) => setAttachSessionId(event.currentTarget.value)}
                className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm text-fg"
              >
                <option value="">Choose a session…</option>
                {sessions.filter(session => permissions.canUpdate("session", session)).map((session) => (
                  <option key={session.id} value={session.id}>
                    {session.title?.trim() ? `${session.title} (${session.id})` : session.id}
                  </option>
                ))}
              </select>
              <p className="text-xs text-fg-subtle">Agents can access this file in the selected session only.</p>
            </div>
            <div className="flex justify-end gap-2 border-t border-border px-5 py-3">
              <button type="button" onClick={() => setAttachFile(null)} disabled={attaching} className="rounded-md px-3 py-2 text-sm text-fg-muted hover:bg-bg-surface">Cancel</button>
              <button type="button" onClick={() => void addToSession()} disabled={!attachSessionId || attaching} className="rounded-md bg-brand px-3 py-2 text-sm font-medium text-white hover:bg-brand/90 disabled:opacity-50">
                {attaching ? "Adding…" : "Add to session"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

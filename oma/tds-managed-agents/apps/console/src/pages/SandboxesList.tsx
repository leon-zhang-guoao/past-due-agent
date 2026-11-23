import { useState, useEffect, useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";
import {
  RefreshCw,
  Box,
  Activity,
  XCircle,
  CheckCircle,
  Clock,
  Trash2,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { useApi } from "../lib/api";

type SandboxStatus = "spawning" | "running" | "exited" | "failed";

interface SandboxRecord {
  id: string;
  name: string;
  session_id: string;
  status: SandboxStatus;
  created_at: string;
  observed_at?: string;
  exited_at?: string;
  exit_code?: number;
  provider: string;
  image: string;
}

type SandboxSortField = "name" | "session_id" | "status" | "provider" | "image" | "created_at";
type SandboxSortDirection = "asc" | "desc";

interface SandboxSortState {
  field: SandboxSortField;
  direction: SandboxSortDirection;
}

function StatusBadge({ status }: { status: SandboxStatus }) {
  const styles: Record<SandboxStatus, string> = {
    spawning: "bg-yellow-500/10 text-yellow-400 border-yellow-500/20",
    running: "bg-green-500/10 text-green-400 border-green-500/20",
    exited: "bg-zinc-500/10 text-zinc-400 border-zinc-500/20",
    failed: "bg-red-500/10 text-red-400 border-red-500/20",
  };
  const icons: Record<SandboxStatus, typeof Activity> = {
    spawning: Clock,
    running: Activity,
    exited: CheckCircle,
    failed: XCircle,
  };
  const Icon = icons[status];
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full border ${styles[status]}`}>
      <Icon className="h-3 w-3" />
      {status}
    </span>
  );
}

function StatCard({ label, value, accent }: { label: string; value: number; accent?: string }) {
  return (
    <div className="rounded-lg border border-border bg-bg-surface px-4 py-3">
      <div className="text-xs text-fg-muted uppercase tracking-wider mb-1">{label}</div>
      <div className={`text-2xl font-bold ${accent ?? "text-fg"}`}>{value}</div>
    </div>
  );
}

function isDeletable(status: SandboxStatus) {
  return status === "exited" || status === "failed";
}

const STATUS_ORDER: Record<SandboxStatus, number> = {
  spawning: 0,
  running: 1,
  exited: 2,
  failed: 3,
};

function compareValue(a: string, b: string) {
  return a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
}

function sortSandboxes(a: SandboxRecord, b: SandboxRecord, sort: SandboxSortState) {
  let result = 0;
  switch (sort.field) {
    case "name":
    case "session_id":
    case "provider":
    case "image":
      result = compareValue(a[sort.field], b[sort.field]);
      break;
    case "status":
      result = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      break;
    case "created_at":
      result = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      break;
  }
  if (result === 0) {
    result = compareValue(a.id, b.id);
  }
  return sort.direction === "asc" ? result : -result;
}

function SortableHeader({
  label,
  active,
  direction,
  onClick,
}: {
  label: string;
  active: boolean;
  direction: SandboxSortDirection;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 text-left text-xs text-fg-muted font-medium hover:text-fg transition-colors"
    >
      <span>{label}</span>
      {active ? (
        direction === "asc" ? (
          <ArrowUp className="h-3.5 w-3.5" />
        ) : (
          <ArrowDown className="h-3.5 w-3.5" />
        )
      ) : (
        <ArrowUpDown className="h-3.5 w-3.5 opacity-60" />
      )}
    </button>
  );
}

export function SandboxesList() {
  const { api } = useApi();
  const [searchParams] = useSearchParams();
  const highlightedSandboxId = searchParams.get("sandbox");
  const [sandboxes, setSandboxes] = useState<SandboxRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [sort, setSort] = useState<SandboxSortState>({
    field: "created_at",
    direction: "desc",
  });

  const fetchSandboxes = useCallback(async () => {
    try {
      const data = await api<{ data?: SandboxRecord[] }>("/v1/sandboxes");
      const rows = data.data ?? [];
      setSandboxes(rows);
      setSelected((current) => {
        const liveIds = new Set(rows.map((sb) => sb.id));
        return new Set([...current].filter((id) => liveIds.has(id)));
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load sandboxes");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    fetchSandboxes();
    const interval = setInterval(fetchSandboxes, 5000);
    return () => clearInterval(interval);
  }, [fetchSandboxes]);

  const stats = {
    total: sandboxes.length,
    running: sandboxes.filter((s) => s.status === "running" || s.status === "spawning").length,
    exited: sandboxes.filter((s) => s.status === "exited").length,
    failed: sandboxes.filter((s) => s.status === "failed").length,
  };

  const deletableIds = new Set(sandboxes.filter((s) => isDeletable(s.status)).map((s) => s.id));
  const selectedDeletable = [...selected].filter((id) => deletableIds.has(id));
  const allDeletableSelected = deletableIds.size > 0 &&
    [...deletableIds].every((id) => selected.has(id));

  const toggleSelected = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllDeletable = () => {
    setSelected((current) => {
      const next = new Set(current);
      if (allDeletableSelected) {
        for (const id of deletableIds) next.delete(id);
      } else {
        for (const id of deletableIds) next.add(id);
      }
      return next;
    });
  };

  const deleteSandboxes = async (ids: string[]) => {
    if (ids.length === 0) return;
    setDeleting(true);
    try {
      await api("/v1/sandboxes/delete", {
        method: "POST",
        body: JSON.stringify({ ids }),
      });
      setSelected((current) => {
        const next = new Set(current);
        for (const id of ids) next.delete(id);
        return next;
      });
      await fetchSandboxes();
    } finally {
      setDeleting(false);
    }
  };

  const sortedSandboxes = useMemo(
    () => [...sandboxes].sort((a, b) => sortSandboxes(a, b, sort)),
    [sandboxes, sort],
  );

  const toggleSort = (field: SandboxSortField) => {
    setSort((current) =>
      current.field === field
        ? { field, direction: current.direction === "asc" ? "desc" : "asc" }
        : { field, direction: field === "created_at" ? "desc" : "asc" },
    );
  };

  return (
    <div className="p-6 max-w-6xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-semibold text-fg">Sandboxes</h1>
          <p className="text-sm text-fg-muted mt-0.5">
            Container sandboxes for agent tool execution. Auto-created per session.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => deleteSandboxes(selectedDeletable)}
            disabled={selectedDeletable.length === 0 || deleting}
            className="gap-1.5"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete selected
          </Button>
          <Button variant="outline" size="sm" onClick={fetchSandboxes} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-4 gap-3 mb-6">
        <StatCard label="Total" value={stats.total} />
        <StatCard label="Running" value={stats.running} accent="text-green-400" />
        <StatCard label="Exited" value={stats.exited} />
        <StatCard label="Failed" value={stats.failed} accent="text-red-400" />
      </div>

      {loading ? (
        <div className="text-sm text-fg-muted py-12 text-center">Loading...</div>
      ) : error ? (
        <div className="text-sm text-red-400 py-12 text-center">{error}</div>
      ) : sandboxes.length === 0 ? (
        <div className="border border-border rounded-lg py-16 text-center">
          <Box className="h-10 w-10 mx-auto text-fg-muted mb-3 opacity-50" />
          <p className="text-sm text-fg-muted mb-1">No sandboxes</p>
          <p className="text-xs text-fg-muted/70">
            Sandboxes are created automatically when sessions execute.
            <br />
            External workers report sandbox lifecycle observations back to OMA.
          </p>
        </div>
      ) : (
        <div className="border border-border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-bg-surface border-b border-border">
              <tr>
                <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium w-10">
                  <input
                    type="checkbox"
                    className="h-3.5 w-3.5 rounded border-border bg-bg"
                    checked={allDeletableSelected}
                    disabled={deletableIds.size === 0}
                    onChange={toggleAllDeletable}
                    aria-label="Select exited or failed sandboxes"
                  />
                </th>
                <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium">
                  <SortableHeader
                    label="Name"
                    active={sort.field === "name"}
                    direction={sort.direction}
                    onClick={() => toggleSort("name")}
                  />
                </th>
                <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium">
                  <SortableHeader
                    label="Session"
                    active={sort.field === "session_id"}
                    direction={sort.direction}
                    onClick={() => toggleSort("session_id")}
                  />
                </th>
                <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium">
                  <SortableHeader
                    label="Status"
                    active={sort.field === "status"}
                    direction={sort.direction}
                    onClick={() => toggleSort("status")}
                  />
                </th>
                <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium">
                  <SortableHeader
                    label="Provider"
                    active={sort.field === "provider"}
                    direction={sort.direction}
                    onClick={() => toggleSort("provider")}
                  />
                </th>
                <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium">
                  <SortableHeader
                    label="Image"
                    active={sort.field === "image"}
                    direction={sort.direction}
                    onClick={() => toggleSort("image")}
                  />
                </th>
                <th className="text-left px-4 py-2 text-xs text-fg-muted font-medium">
                  <SortableHeader
                    label="Created"
                    active={sort.field === "created_at"}
                    direction={sort.direction}
                    onClick={() => toggleSort("created_at")}
                  />
                </th>
                <th className="text-right px-4 py-2 text-xs text-fg-muted font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {sortedSandboxes.map((sb) => {
                const canDelete = isDeletable(sb.status);
                return (
                  <tr
                    key={sb.id}
                    className={`hover:bg-bg-surface/50 ${
                      sb.id === highlightedSandboxId ? "bg-info-subtle/40" : ""
                    }`}
                  >
                    <td className="px-4 py-2.5">
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 rounded border-border bg-bg"
                        checked={selected.has(sb.id)}
                        disabled={!canDelete}
                        onChange={() => toggleSelected(sb.id)}
                        aria-label={`Select ${sb.name}`}
                      />
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-fg">{sb.name}</td>
                    <td className="px-4 py-2.5">
                      <a href={`/sessions/${sb.session_id}`} className="text-xs text-blue-400 hover:underline font-mono">
                        {sb.session_id.slice(0, 12)}...
                      </a>
                    </td>
                    <td className="px-4 py-2.5"><StatusBadge status={sb.status} /></td>
                    <td className="px-4 py-2.5 text-xs text-fg-muted font-mono">{sb.provider}</td>
                    <td className="px-4 py-2.5 text-xs text-fg-muted">{sb.image}</td>
                    <td className="px-4 py-2.5 text-xs text-fg-muted">
                      {new Date(sb.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => deleteSandboxes([sb.id])}
                        disabled={!canDelete || deleting}
                        className="gap-1.5"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

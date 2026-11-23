import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { ArchiveIcon, PencilIcon, PlayIcon, TrashIcon } from "lucide-react";

import { useApi } from "../lib/api";
import { useResourcePermissions } from "../hooks/useResourcePermissions";
import { useWorkspaceRole } from "../hooks/useWorkspaceRole";
import { ResourceVisibilityControl } from "../components/ResourceVisibilityControl";
import { formatLocalDateTime } from "../lib/format";
import { useInfiniteApiQuery } from "../lib/useApiQuery";
import { DataTable, type ColumnDef } from "../components/DataTable";
import { FacetedFilter } from "../components/FacetedFilter";
import { FilterChip, CreatedFilterChip } from "../components/FilterChip";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { Button } from "@/components/ui/button";
import { PopoverContent } from "@/components/ui/popover";
import type { ModelCard } from "@open-managed-agents/api-types";
import type { AgentRecord as Agent } from "../types/agent";
import { AgentFormDialog, type AskOmaBuilderHandoff } from "./agents/AgentFormDialog";
import { resolveHarnessManifest } from "../lib/harnesses";

type Runtime = {
  id: string;
  hostname: string;
  status: string;
  agents: Array<{ id: string }>;
  /** Skills daemon detected locally on the user's machine, keyed by acp
   *  agent id. Source for the blocklist multi-select that appears when
   *  the user picks an acp agent. */
  local_skills?: Record<
    string,
    Array<{
      id: string;
      name?: string;
      description?: string;
      source?: string;
      source_label?: string;
    }>
  >;
};

type EnvironmentLite = {
  id: string;
  name: string;
};

type AppLite = {
  id: string;
  name: string;
};

type StatusValue = "any" | "active" | "archived";

const STATUS_OPTIONS: { value: StatusValue; label: string }[] = [
  { value: "any", label: "All" },
  { value: "active", label: "Active" },
  { value: "archived", label: "Archived" },
];

function harnessId(agent: Agent): string {
  return agent.harness ?? agent._oma?.harness ?? "default";
}

function modelId(agent: Agent): string {
  return typeof agent.model === "string" ? agent.model : agent.model.id;
}

function hasResponseRenderers(agent: Agent): boolean {
  return (agent.presentation?.renderers?.length ?? agent.presentation?.capabilities?.length ?? 0) > 0;
}

export function AgentsList() {
  const permissions = useResourcePermissions();
  const workspaceRole = useWorkspaceRole();
  const { api } = useApi();
  const nav = useNavigate();
  const location = useLocation();
  const [allAgents, setAllAgents] = useState<Agent[]>([]);
  const [customSkills, setCustomSkills] = useState<
    Array<{ id: string; name: string; description: string; latest_version?: string; retired?: boolean }>
  >([]);
  const [modelCards, setModelCards] = useState<ModelCard[]>([]);
  const [runtimes, setRuntimes] = useState<Runtime[]>([]);
  const [envs, setEnvs] = useState<EnvironmentLite[]>([]);
  const [apps, setApps] = useState<AppLite[]>([]);
  const [, setAuxLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [builderHandoff, setBuilderHandoff] = useState<AskOmaBuilderHandoff | null>(null);
  // Edit dialog state — separate from showCreate so the two flows can't
  // clobber each other. When set, the same AgentFormDialog opens in
  // edit mode (skips template step, pre-fills form, PUTs on save).
  const [editAgent, setEditAgent] = useState<Agent | null>(null);

  useEffect(() => {
    const state = location.state as { askOmaBuilderHandoff?: AskOmaBuilderHandoff } | null;
    const token = new URLSearchParams(location.search).get("ask_oma_handoff");
    let handoff = state?.askOmaBuilderHandoff;
    if (token) {
      const key = `oma:ask-oma-builder-handoff:${token}`;
      try {
        const raw = localStorage.getItem(key);
        localStorage.removeItem(key);
        const parsed = raw ? JSON.parse(raw) as AskOmaBuilderHandoff & { created_at?: unknown } : null;
        if (parsed && typeof parsed.created_at === "number" && Date.now() - parsed.created_at < 5 * 60 * 1000) {
          handoff = parsed;
        }
      } catch { /* Ignore malformed or unavailable transient handoffs. */ }
    }
    if (token) {
      const nextSearch = new URLSearchParams(location.search);
      nextSearch.delete("ask_oma_handoff");
      nav(`${location.pathname}${nextSearch.size ? `?${nextSearch}` : ""}`, { replace: true, state: null });
    }
    if (!handoff || typeof handoff.message !== "string" || !Array.isArray(handoff.file_ids) || !Array.isArray(handoff.files)) return;
    if (permissions.canCreate("agent")) {
      setBuilderHandoff(handoff);
      setShowCreate(true);
    }
    if (!token) nav(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.key, location.pathname, location.search, location.state, nav, permissions]);

  // Server-driven filter state. Each piece flows into agentsParams below
  // → useInfiniteApiQuery resets to page 1 on params change → the list
  // reflects exactly what the server returned (no client-side faking).
  const [status, setStatus] = useState<StatusValue>("active");
  const [harness, setHarness] = useState("any");
  const [model, setModel] = useState("any");
  const [created, setCreated] = useState<{ after?: number; before?: number }>({});
  const [search, setSearch] = useState("");
  const [selectedAgentIds, setSelectedAgentIds] = useState<Set<string>>(new Set());

  // Main agents table — paginated. Any change to these params resets to
  // page 0 automatically (paramsKey is part of the query key).
  const agentsParams = useMemo(
    () => ({
      status,
      ...(harness !== "any" ? { harness } : {}),
      ...(model !== "any" ? { model } : {}),
      ...(created.after !== undefined
        ? { created_after: new Date(created.after).toISOString() }
        : {}),
      ...(created.before !== undefined
        ? { created_before: new Date(created.before).toISOString() }
        : {}),
      ...(search ? { q: search } : {}),
    }),
    [status, harness, model, created.after, created.before, search],
  );
  const {
    items: agents,
    isLoading: loading,
    hasMore,
    isLoadingMore,
    loadMore,
    refresh: refreshAgents,
  } = useInfiniteApiQuery<Agent>("/v1/agents", { limit: 20, params: agentsParams });
  const deleteSelectedAgents = useCallback(async (selected: Agent[]) => {
    if (!selected.every(agent => permissions.canDelete("agent", agent))) return;
    if (!confirm(`Delete ${selected.length} agents? This can't be undone.`)) return;
    await Promise.all(selected.map((agent) => api(`/v1/agents/${agent.id}`, { method: "DELETE" })));
    setSelectedAgentIds(new Set());
    refreshAgents();
  }, [api, refreshAgents, permissions]);

  // Aux fetches that aren't paginated UI surfaces — refreshed on mount and
  // after agent CRUD. Pull all agents (for the callable-agents dropdown)
  // separately so it isn't constrained by the main list's page size.
  //
  // Failures of the secondary fetches (skills / model cards / runtimes) are
  // tolerated and logged: missing data degrades a dropdown but shouldn't
  // block agent CRUD. Failures of the primary `/v1/agents` call surface
  // via the toast that `useApi` raises automatically; setting `auxLoading`
  // back to false in `finally` keeps the spinner from getting stuck.
  const loadAux = async () => {
    setAuxLoading(true);
    try {
      const all = await api<{ data: Agent[] }>("/v1/agents?limit=200&status=any");
      setAllAgents(all.data);
      const auxiliaryRequests = [
        (async () => {
          const sk = await api<{
            data: Array<{ id: string; name: string; description: string; latest_version?: string; retired?: boolean }>;
          }>("/v1/skills");
          setCustomSkills(sk.data);
        })().catch((e) => console.warn("[AgentsList] /v1/skills aux fetch failed", e)),
        (async () => {
          const mc = await api<{ data: ModelCard[] }>("/v1/model_cards?limit=200");
          setModelCards(mc.data);
        })().catch((e) => console.warn("[AgentsList] /v1/model_cards aux fetch failed", e)),
        (async () => {
          const env = await api<{ data: EnvironmentLite[] }>("/v1/environments?limit=200");
          setEnvs(env.data);
        })().catch((e) => console.warn("[AgentsList] /v1/environments aux fetch failed", e)),
      ];
      if (workspaceRole.canManage) auxiliaryRequests.push(
        (async () => {
          const result = await api<{ data: AppLite[] }>("/v1/apps");
          setApps(result.data);
        })().catch((e) => console.warn("[AgentsList] /v1/apps aux fetch failed", e)),
        (async () => {
          const rt = await api<{ runtimes: Runtime[] }>("/v1/runtimes");
          setRuntimes(rt.runtimes);
        })().catch((e) => console.warn("[AgentsList] /v1/runtimes aux fetch failed", e)),
      );
      await Promise.allSettled(auxiliaryRequests);
    } finally {
      setAuxLoading(false);
    }
  };

  useEffect(() => {
    if (!workspaceRole.isLoading) void loadAux();
  }, [workspaceRole.isLoading, workspaceRole.canManage]);

  const startSession = useCallback((agent: Agent) => {
    if (!permissions.canUse("agent", agent)) return;
    nav(`/sessions?new=1&agent_id=${encodeURIComponent(agent.id)}`);
  }, [nav, permissions]);

  // TanStack column defs. Order, filtering, and search all flow through
  // server params now — no per-column sort/filter UI. Required columns
  // Name remains required so the table always identifies its rows. Agent ID
  // is intentionally opt-in: operators can reveal it from Columns when they
  // need to correlate an API call, but it does not crowd the default view.
  const columns = useMemo<ColumnDef<Agent>[]>(
    () => [
      { id: "visibility", header: "Visibility", cell: ({ row }) => <ResourceVisibilityControl resource={row.original} /> },
      {
        id: "name",
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => <span className="font-medium text-fg">{row.original.name}</span>,
        enableHiding: false,
      },
      {
        id: "id",
        accessorKey: "id",
        header: "Agent ID",
        cell: ({ row }) => (
          <span title={row.original.id} className="font-mono text-xs text-fg-muted">
            {row.original.id}
          </span>
        ),
      },
      {
        id: "purpose",
        accessorFn: (a) => a.description ?? "",
        header: "Business purpose",
        cell: ({ row }) => (
          <span className="block max-w-md truncate text-fg-muted">
            {row.original.description || "No business purpose added yet"}
          </span>
        ),
      },
      {
        id: "harness",
        accessorFn: harnessId,
        header: "Harness",
        cell: ({ row }) => (
          <span className="block max-w-40 truncate text-fg-muted" title={harnessId(row.original)}>
            {resolveHarnessManifest(undefined, harnessId(row.original)).display_name}
          </span>
        ),
      },
      {
        id: "model",
        accessorFn: modelId,
        header: "Model",
        cell: ({ row }) => (
          <span className="block max-w-48 truncate text-fg-muted" title={modelId(row.original)}>
            {modelId(row.original)}
          </span>
        ),
      },
      {
        id: "status",
        accessorFn: (a) => (a.archived_at ? "archived" : "active"),
        header: "Status",
        cell: ({ row }) => (
          <span
            className={`inline-flex items-center text-xs px-2 py-0.5 rounded-full ${
              row.original.archived_at
                ? "bg-bg-surface text-fg-subtle"
                : "bg-success-subtle text-success"
            }`}
          >
            {row.original.archived_at ? "archived" : "active"}
          </span>
        ),
      },
      {
        id: "responseRendering",
        accessorFn: hasResponseRenderers,
        header: "Response rendering",
        cell: ({ row }) => {
          const enabled = hasResponseRenderers(row.original);
          return (
            <span
              className={`inline-flex items-center text-xs px-2 py-0.5 rounded-full ${
                enabled ? "bg-success-subtle text-success" : "bg-bg-surface text-fg-subtle"
              }`}
            >
              {enabled ? "enabled" : "not configured"}
            </span>
          );
        },
      },
      {
        id: "createdBy",
        accessorFn: (a) => creatorLabel(a, apps),
        header: "Created by",
        cell: ({ row }) => (
          <span className="block max-w-48 truncate text-fg-muted" title={creatorLabel(row.original, apps)}>
            {creatorLabel(row.original, apps)}
          </span>
        ),
      },
      {
        id: "created",
        accessorFn: (a) => a.created_at,
        header: "Created",
        cell: ({ row }) => (
          <span className="text-fg-muted">
            {formatLocalDateTime(row.original.created_at)}
          </span>
        ),
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => {
          const a = row.original;
          const archived = !!a.archived_at;
          return (
            <RowActionsMenu
              label={`Actions for ${a.name}`}
              actions={[
                {
                  label: "Start Session",
                  icon: <PlayIcon className="size-4" />,
                  disabled: archived || !permissions.canUse("agent", a),
                  onSelect: () => startSession(a),
                },
                {
                  label: "Edit",
                  icon: <PencilIcon className="size-4" />,
                  disabled: archived || !permissions.canUpdate("agent", a),
                  onSelect: () => setEditAgent(a),
                },
                {
                  label: archived ? "Unarchive" : "Archive",
                  icon: <ArchiveIcon className="size-4" />,
                  disabled: archived || !permissions.canUpdate("agent", a),
                  onSelect: async () => {
                    try {
                      await api(`/v1/agents/${a.id}/archive`, {
                        method: "POST",
                        body: "{}",
                      });
                      refreshAgents();
                    } catch {}
                  },
                },
                {
                  label: "Delete",
                  icon: <TrashIcon className="size-4" />,
                  destructive: true,
                  disabled: !permissions.canDelete("agent", a),
                  onSelect: async () => {
                    if (!confirm(`Delete ${a.name}? This can't be undone.`)) return;
                    try {
                      await api(`/v1/agents/${a.id}`, { method: "DELETE" });
                      refreshAgents();
                    } catch {}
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
    [api, apps, refreshAgents, startSession, permissions],
  );

  // Active-filter chip displays — kept null when matching the default so
  // the chip reads "Status ▾" rather than "Status: All ▾". The clear-X
  // only renders when the chip is in non-default state.
  const statusDisplay =
    status === "any" ? undefined : STATUS_OPTIONS.find((o) => o.value === status)?.label;
  const filterAgents = useMemo(() => [...allAgents, ...agents], [allAgents, agents]);
  const harnessOptions = useMemo(
    () => filterOptions(filterAgents, harnessId, (value) => resolveHarnessManifest(undefined, value).display_name),
    [filterAgents],
  );
  const modelOptions = useMemo(() => filterOptions(filterAgents, modelId), [filterAgents]);
  const harnessDisplay =
    harness === "any" ? undefined : resolveHarnessManifest(undefined, harness).display_name;
  const modelDisplay = model === "any" ? undefined : model;

  const filters = (
    <>
      <FilterChip
        label="Status"
        active={status !== "any"}
        display={statusDisplay}
        onClear={() => setStatus("any")}
      >
        {/* Status uses the shadcn faceted-filter pattern (Command
            inside Popover). The Command primitive gives type-ahead
            search even for 3 options — pays off the moment a page
            picks an enum with 10+ values. */}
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

      <FilterChip
        label="Harness"
        active={harness !== "any"}
        display={harnessDisplay}
        onClear={() => setHarness("any")}
      >
        <PopoverContent align="start" sideOffset={4} collisionPadding={8} className="w-56 p-0">
          <FacetedFilter
            options={harnessOptions}
            value={harness}
            onValueChange={setHarness}
            searchPlaceholder="Harness..."
          />
        </PopoverContent>
      </FilterChip>

      <FilterChip
        label="Model"
        active={model !== "any"}
        display={modelDisplay}
        onClear={() => setModel("any")}
      >
        <PopoverContent align="start" sideOffset={4} collisionPadding={8} className="w-64 p-0">
          <FacetedFilter
            options={modelOptions}
            value={model}
            onValueChange={setModel}
            searchPlaceholder="Model..."
          />
        </PopoverContent>
      </FilterChip>

      <CreatedFilterChip value={created} onChange={setCreated} />
    </>
  );

  return (
    <DataTable<Agent>
      createLabel="+ New agent"
      onCreate={permissions.canCreate("agent") ? () => setShowCreate(true) : undefined}
      searchPlaceholder="Search agents..."
      searchValue={search}
      onSearchChange={setSearch}
      filters={filters}
      data={agents}
      loading={loading}
      getRowId={(a) => a.id}
      onRowClick={(a) => nav(`/agents/${a.id}`)}
      hasMore={hasMore}
      loadingMore={isLoadingMore}
      onLoadMore={loadMore}
      emptyTitle={search ? "No matching agents" : "No agents yet"}
      emptyKind="agent"
      emptyAction={
        !search && permissions.canCreate("agent") && <Button onClick={() => setShowCreate(true)}>+ New agent</Button>
      }
      emptySubtitle={
        search ? (
          "Try a different search term."
        ) : (
          <>
            <p>Create your first agent to get started.</p>
            <button
              onClick={() => nav("/")}
              className="inline-flex items-center min-h-11 sm:min-h-0 mt-3 text-sm text-brand hover:underline"
            >
              Get started with the quickstart guide →
            </button>
          </>
        )
      }
      columns={columns}
      initialColumnVisibility={{ id: false }}
      selection={{ selectedIds: selectedAgentIds, onChange: setSelectedAgentIds, actions: (selected) => <Button variant="destructive" disabled={!selected.every(agent => permissions.canDelete("agent", agent))} onClick={() => void deleteSelectedAgents(selected)}>Delete selected</Button> }}
    >
      <AgentFormDialog
        open={showCreate && permissions.canCreate("agent")}
        onClose={() => { setShowCreate(false); setBuilderHandoff(null); }}
        onCreated={refreshAgents}
        allAgents={allAgents}
        customSkills={customSkills}
        modelCards={modelCards}
        runtimes={runtimes}
        initialBuilderHandoff={builderHandoff}
      />
      {/* Edit dialog — separate mount so the two flows can't clobber
          each other's state. editAgent drives the form pre-fill; PUT
          on save; parent refreshes the list to pick up the version bump. */}
      <AgentFormDialog
        open={!!editAgent && permissions.canUpdate("agent", editAgent)}
        onClose={() => setEditAgent(null)}
        onCreated={refreshAgents}
        editAgent={editAgent}
        allAgents={allAgents}
        customSkills={customSkills}
        modelCards={modelCards}
        runtimes={runtimes}
      />
    </DataTable>
  );
}

function filterOptions(
  agents: Agent[],
  select: (agent: Agent) => string,
  labelForValue: (value: string) => string = (value) => value,
) {
  const values = Array.from(new Set(agents.map(select).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b),
  );
  return [
    { value: "any", label: "All" },
    ...values.map((value) => ({ value, label: labelForValue(value) })),
  ];
}

function creatorLabel(agent: Agent, apps: AppLite[]): string {
  const creator = agent.created_by;
  if (!creator) return "Unknown";
  if (creator.type === "app") {
    return apps.find((app) => app.id === creator.id)?.name ?? creator.name ?? creator.id;
  }
  if (creator.type === "api_key") return creator.name;
  return creator.name?.trim() || creator.email?.trim() || creator.id;
}

import { AgentVersionSelector, type VersionedAgent } from "./agents/AgentVersionSelector";
import { toast } from "sonner";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { Controller, useFieldArray, useForm, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { ArchiveIcon, FilterIcon, TrashIcon } from "lucide-react";
import { useApi, ApiError, getActiveTenantId } from "../lib/api";
import { useWorkspaceRole } from "../hooks/useWorkspaceRole";
import { formatLocalDateTime } from "../lib/format";
import { useInfiniteApiQuery } from "../lib/useApiQuery";
import { deleteSessionsBatch } from "../lib/session-deletion";
import { Modal } from "../components/Modal";
import { Button } from "@/components/ui/button";
import { PopoverContent } from "@/components/ui/popover";
import { Combobox } from "../components/Combobox";
import type { ImageCapabilities } from "./environment-runtime-capabilities";
import { DataTable, type ColumnDef } from "../components/DataTable";
import { FacetedFilter } from "../components/FacetedFilter";
import { FilterChip, CreatedFilterChip } from "../components/FilterChip";
import { RowActionsMenu } from "../components/RowActionsMenu";

import type { SessionRecord as Session } from "../types/session";

interface Vault { id: string; name: string; }
interface FilePick { id: string; filename: string; size_bytes: number; }
interface MemoryStorePick { id: string; name: string; }
interface McpRequirement {
  host: string;
  requires_vault: boolean;
  covered: boolean;
  sources: Array<{ agent_id: string; agent_name: string; server_name: string }>;
}
interface RuntimeLite {
  id: string;
  hostname: string;
  status: "online" | "offline";
}

type AgentLite = {
  id: string;
  name: string;
  version?: number;
  archived_at?: string | null;
  // Present iff the agent is bound to a user-registered runtime
  // (acp-proxy harness). The New Session dialog reads this to decide
  // whether to show the Environment picker — local-runtime sessions
  // don't run a sandbox container so there's nothing to pick.
  runtime_binding?: { runtime_id: string; acp_agent_id: string };
  _oma?: {
    harness?: string;
    runtime_binding?: { runtime_id: string; acp_agent_id: string };
  };
};

function runtimeBindingForAgent(agent?: AgentLite | null) {
  return agent?._oma?.runtime_binding ?? agent?.runtime_binding;
}

// Session status options for the toolbar status chip. "any" maps to no
// server filter; the other four match the SessionStatus union in
// @open-managed-agents/api-types (idle | running | rescheduling | terminated).
type StatusValue = "any" | "idle" | "running" | "rescheduling" | "terminated";

const UNAVAILABLE_TRIAL_AGENT = "This Agent is no longer available to try. Select another Agent.";

const STATUS_OPTIONS: { value: StatusValue; label: string }[] = [
  { value: "any", label: "All" },
  { value: "idle", label: "Idle" },
  { value: "running", label: "Running" },
  { value: "rescheduling", label: "Rescheduling" },
  { value: "terminated", label: "Terminated" },
];

// ────────────────────────────────────────────────────────────────────────
// Form schema (zod)
// ────────────────────────────────────────────────────────────────────────

/** GitHub repo resource. URL + token are required; the rest are optional
 *  knobs that submit() either passes through or computes a sensible
 *  default for (mount_path → /workspace/<repo-name>). */
const GithubResourceSchema = z.object({
  kind: z.literal("github"),
  url: z.string().min(1, "Repository URL is required"),
  token: z.string().min(1, "Authorization token is required"),
  checkout_type: z.enum(["none", "branch", "commit"]),
  checkout_name: z.string(),
  mount_path: z.string(),
});

const FileResourceSchema = z.object({
  kind: z.literal("file"),
  file_id: z.string(),
  mount_path: z.string(),
});

const MemoryStoreResourceSchema = z.object({
  kind: z.literal("memory_store"),
  memory_store_id: z.string(),
  mount_path: z.string(),
  access: z.enum(["read_write", "read_only"]),
});

const EnvResourceSchema = z.object({
  kind: z.literal("env"),
  name: z.string(),
  value: z.string(),
});

/** Discriminated union — `kind` selects which fields apply. Mapped to the
 *  wire `{type, ...}` resource object at submit time (see `onSubmit`). */
const ResourceSchema = z.discriminatedUnion("kind", [
  GithubResourceSchema,
  FileResourceSchema,
  MemoryStoreResourceSchema,
  EnvResourceSchema,
]);

/** Base form schema. `environment_id` is conditionally required at runtime
 *  (only when the picked agent is NOT a local-runtime agent) — see the
 *  superRefine wired up in the component, which reads a ref kept in sync
 *  with the live `isLocalRuntime` derivation. */
const FormSchema = z.object({
  agent: z.string().min(1, "Select an agent"),
  environment_id: z.string(),
  title: z.string(),
  vault_ids: z.array(z.string()),
  resources: z.array(ResourceSchema),
});

type FormValues = z.infer<typeof FormSchema>;
type ResourceRow = z.infer<typeof ResourceSchema>;

const INITIAL_FORM_VALUES: FormValues = {
  agent: "",
  environment_id: "",
  title: "",
  vault_ids: [],
  resources: [],
};

function blankResource(kind: ResourceRow["kind"]): ResourceRow {
  switch (kind) {
    case "github": return { kind, url: "", token: "", checkout_type: "none", checkout_name: "", mount_path: "" };
    case "file": return { kind, file_id: "", mount_path: "" };
    case "memory_store": return { kind, memory_store_id: "", mount_path: "", access: "read_write" };
    case "env": return { kind, name: "", value: "" };
  }
}

interface ImportedEnvVar { name: string; value: string; }

function parseEnvironmentFile(filename: string, source: string): ImportedEnvVar[] {
  const text = source.replace(/^\uFEFF/, "");
  const extension = filename.split(".").pop()?.toLowerCase();
  const parsed: ImportedEnvVar[] = [];
  const add = (name: string, value: unknown) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || value === null || value === undefined) return;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return;
    const normalized = String(value);
    if (!normalized) return;
    parsed.push({ name, value: normalized });
  };

  if (extension === "json" || /^\s*\{/.test(text)) {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("JSON import must be an object of environment variable names and values.");
    }
    for (const [name, item] of Object.entries(value)) add(name, item);
  } else {
    const lines = text.replace(/\\\r?\n/g, "").split(/\r?\n/);
    for (const rawLine of lines) {
      let line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith("!")) continue;
      if (extension !== "properties") line = line.replace(/^export\s+/, "");
      let separator = -1;
      let escaped = false;
      for (let index = 0; index < line.length; index += 1) {
        const char = line[index];
        if (escaped) { escaped = false; continue; }
        if (char === "\\") { escaped = true; continue; }
        if (char === "=" || char === ":" || (extension === "properties" && /\s/.test(char))) {
          separator = index;
          break;
        }
      }
      if (separator <= 0) continue;
      const name = line.slice(0, separator).trim();
      let value = line.slice(separator + 1).trim();
      if (extension === "properties") {
        value = value.replace(/^\s*[=:]\s*/, "").replace(/\\([\\:=#! ])/g, "$1").replace(/\\t/g, "\t").replace(/\\n/g, "\n").replace(/\\r/g, "\r");
        value = value.replace(/\\u([\da-f]{4})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
      } else if (value.startsWith("'") || value.startsWith('"')) {
        const quote = value[0];
        const closingQuote = value.lastIndexOf(quote);
        const trailing = value.slice(closingQuote + 1).trim();
        if (closingQuote > 0 && (!trailing || trailing.startsWith("#"))) {
          value = value.slice(1, closingQuote);
          if (quote === '"') value = value.replace(/\\([\\"$`])/g, "$1").replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\t/g, "\t");
        } else {
          value = value.replace(/\s+#.*$/, "").trimEnd();
        }
      } else {
        value = value.replace(/\s+#.*$/, "").trimEnd();
      }
      add(name, value);
    }
  }
  if (!parsed.length) throw new Error("No valid environment variables were found in this file.");
  return [...new Map<string, ImportedEnvVar>(parsed.map((entry): [string, ImportedEnvVar] => [entry.name, entry])).values()];
}

function kindLabel(kind: ResourceRow["kind"]): string {
  switch (kind) {
    case "github": return "GitHub repository";
    case "file": return "File";
    case "memory_store": return "Memory store";
    case "env": return "Environment variable";
  }
}

/** Best-effort `<repo-name>` extraction from GitHub URL forms. Used to
 *  derive the default mount path /workspace/<repo-name>. Returns null when
 *  the URL doesn't look like GitHub (caller falls back to /workspace). */
function parseGitHubRepoName(url: string): string | null {
  const trimmed = url.trim().replace(/\.git$/, "");
  if (!trimmed) return null;
  // Full URL: https://github.com/owner/repo
  try {
    const u = new URL(trimmed);
    if (u.hostname !== "github.com" && u.hostname !== "www.github.com") return null;
    const parts = u.pathname.replace(/^\/+/, "").split("/").filter(Boolean);
    return parts[1] || null;
  } catch {
    // SSH: git@github.com:owner/repo
    const ssh = trimmed.match(/^git@github\.com:[^/]+\/([^/]+)$/);
    if (ssh) return ssh[1];
    // Bare: owner/repo
    const bare = trimmed.match(/^[^/]+\/([^/]+)$/);
    if (bare) return bare[1];
    return null;
  }
}

function defaultMountPath(githubUrl: string): string {
  const name = parseGitHubRepoName(githubUrl);
  return name ? `/workspace/${name}` : "/workspace";
}

/** Tiny "🔗 Linear" pill shown when a session was triggered by a Linear webhook. */
function LinearBadge({ metadata }: { metadata?: Record<string, unknown> }) {
  const linear = metadata?.linear as
    | { issueIdentifier?: string; issueId?: string; workspaceId?: string }
    | undefined;
  if (!linear || (!linear.issueId && !linear.issueIdentifier)) return null;
  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-info-subtle text-info"
      title={`Linear issue ${linear.issueIdentifier ?? linear.issueId}`}
    >
      🔗 {linear.issueIdentifier ?? "Linear"}
    </span>
  );
}

/** Tiny "💬 Slack" pill shown when a session was triggered by a Slack event. */
function SlackBadge({ metadata }: { metadata?: Record<string, unknown> }) {
  const slack = metadata?.slack as
    | { channelId?: string; threadTs?: string; workspaceId?: string }
    | undefined;
  if (!slack || (!slack.channelId && !slack.threadTs)) return null;
  const label = slack.channelId
    ? slack.channelId.startsWith("D")
      ? "DM"
      : slack.channelId
    : "Slack";
  return (
    <span
      className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-accent-violet-subtle text-accent-violet"
      title={`Slack channel ${slack.channelId}${slack.threadTs ? ` thread ${slack.threadTs}` : ""}`}
    >
      💬 {label}
    </span>
  );
}

/** Tiny "🧪 Eval" pill shown when a session was spawned by an eval-runner trial. */
function EvalBadge({ metadata }: { metadata?: Record<string, unknown> }) {
  const ev = metadata?.eval as { run_id?: string; task_id?: string } | undefined;
  if (!ev?.run_id) return null;
  return (
    <a
      href={`/evals/${ev.run_id}`}
      onClick={(e) => e.stopPropagation()}
      className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-info-subtle text-info hover:opacity-80 transition-opacity"
      title={`Eval run ${ev.run_id}${ev.task_id ? ` · task ${ev.task_id}` : ""}`}
    >
      🧪 {ev.task_id ?? "Eval"}
    </a>
  );
}

function AskOmaBadge({ metadata }: { metadata?: Record<string, unknown> }) {
  if (metadata?.internal !== true) return null;
  const label = metadata.ask_oma_diagnostic === true ? "Ask OMA diagnosis"
    : metadata.ask_oma_builder === true ? "Ask OMA draft"
      : metadata.ask_oma_read === "inspect" ? "Ask OMA inspection"
        : metadata.ask_oma_read === "explain" ? "Ask OMA explanation" : null;
  return label ? <span className="inline-flex items-center rounded bg-muted px-1.5 py-0.5 text-[11px] text-fg-muted">{label}</span> : null;
}

function isAskOmaSession(metadata?: Record<string, unknown>) {
  return metadata?.internal === true && (metadata.ask_oma_diagnostic === true || metadata.ask_oma_builder === true || metadata.ask_oma_read === "explain" || metadata.ask_oma_read === "inspect");
}

function creatorLabel(session: Session) {
  const creator = session.created_by;
  return creator?.name?.trim() || creator?.email?.trim() || creator?.id || "Unknown";
}

export function SessionsList() {
  const { api } = useApi();
  const workspaceRole = useWorkspaceRole();
  const nav = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [agents, setAgents] = useState<AgentLite[]>([]);
  // Set by the agent Combobox when the user picks an agent. Carries the
  // full row so we can read `runtime_binding` without keeping every agent
  // preloaded in `agents[]`.
  const [selectedAgentDetail, setSelectedAgentDetail] = useState<AgentLite | null>(null);
  const [selectedAgentVersion, setSelectedAgentVersion] = useState<number>();
  const selectAgentVersion = useCallback((agent: VersionedAgent) => {
    setSelectedAgentVersion(agent.version);
    setSelectedAgentDetail(agent);
  }, []);
  // Server-resolved transitive MCP requirements include callable agents. The
  // response exposes only safe coverage booleans, never credential metadata.
  const [agentMcpRequirements, setAgentMcpRequirements] = useState<McpRequirement[]>([]);
  const [envs, setEnvs] = useState<Array<{ id: string; name: string }>>([]);
  const environmentNames = useMemo(() => new Map(envs.map((env) => [env.id, env.name])), [envs]);
  const [runtimes, setRuntimes] = useState<RuntimeLite[]>([]);
  const [vaults, setVaults] = useState<Vault[]>([]);
  const [files, setFiles] = useState<FilePick[]>([]);
  const [memoryStores, setMemoryStores] = useState<MemoryStorePick[]>([]);
  const [auxLoading, setAuxLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [isAgentTrial, setIsAgentTrial] = useState(false);
  const [compositionTrialPrompt, setCompositionTrialPrompt] = useState<string | null>(null);
  const [trialError, setTrialError] = useState("");
  const [selectedEnvFileId, setSelectedEnvFileId] = useState("");
  const [importedEnvVars, setImportedEnvVars] = useState<ImportedEnvVar[] | null>(null);
  const [envImportError, setEnvImportError] = useState<string | null>(null);
  const [envImportNotice, setEnvImportNotice] = useState<string | null>(null);
  const [envImportLoading, setEnvImportLoading] = useState(false);
  const [revealImportedEnv, setRevealImportedEnv] = useState(false);
  // Per-field reveal toggle for any masked input (env value, github token).
  // Keyed by `${idx}:${field}`. We intentionally don't try to keep stale
  // entries valid across resource list mutations — adding/removing a row
  // just clears the set, which costs at worst one re-click.
  const [revealedSecrets, setRevealedSecrets] = useState<Set<string>>(new Set());
  const toggleReveal = (key: string) => setRevealedSecrets((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const inputCls = "w-full border border-border rounded-md px-3 py-2 min-h-11 sm:min-h-0 text-sm bg-bg text-fg outline-none focus:border-brand transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] placeholder:text-fg-subtle";

  // Server-driven filter state. Each piece flows into sessionsParams below
  // → useInfiniteApiQuery resets to page 1 on params change → the list
  // reflects exactly what the server returned (no client-side faking).
  const search = searchParams.get("q") ?? "";
  const filterAgentIds = [...new Set([
    ...(searchParams.get("agent_ids") ?? "").split(","),
    ...(!searchParams.get("agent_ids") && searchParams.get("agent_id") ? [searchParams.get("agent_id")!] : []),
  ].map((id) => id.trim()).filter(Boolean))];
  const rawStatus = searchParams.get("status");
  const status: StatusValue = STATUS_OPTIONS.some((option) => option.value === rawStatus)
    ? rawStatus as StatusValue
    : "any";
  const parseDateParam = (key: string) => {
    const value = searchParams.get(key);
    if (!value) return undefined;
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? timestamp : undefined;
  };
  const created = { after: parseDateParam("created_after"), before: parseDateParam("created_before") };
  const rawAskOmaView = searchParams.get("ask_oma_sessions");
  const askOmaSessionView: "hidden" | "included" | "only" = rawAskOmaView === "included" || rawAskOmaView === "only"
    ? rawAskOmaView
    : "hidden";
  const setFilterParam = (key: string, value: string | undefined) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    }, { replace: true });
  };
  const setSearch = (value: string) => setFilterParam("q", value || undefined);
  const setFilterAgents = (values: string[]) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("agent_id");
      next.delete("agent_version");
      const unique = [...new Set(values)];
      if (unique.length) next.set("agent_ids", unique.join(","));
      else next.delete("agent_ids");
      return next;
    }, { replace: true });
  };
  const toggleAgentFilter = useCallback((agentId: string) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      const values = new Set((next.get("agent_ids") ?? (next.get("agent_id") ?? "")).split(",").filter(Boolean));
      if (values.has(agentId)) values.delete(agentId);
      else values.add(agentId);
      next.delete("agent_id");
      next.delete("agent_version");
      if (values.size) next.set("agent_ids", [...values].join(","));
      else next.delete("agent_ids");
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  const setStatus = (value: StatusValue) => setFilterParam("status", value === "any" ? undefined : value);
  const setAskOmaSessionView = (value: "hidden" | "included" | "only") =>
    setFilterParam("ask_oma_sessions", value === "hidden" ? undefined : value);
  const setCreated = (value: { after?: number; before?: number }) => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (value.after !== undefined) next.set("created_after", new Date(value.after).toISOString());
      else next.delete("created_after");
      if (value.before !== undefined) next.set("created_before", new Date(value.before).toISOString());
      else next.delete("created_before");
      return next;
    }, { replace: true });
  };
  const resetFilters = () => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      ["q", "agent_id", "agent_ids", "status", "created_after", "created_before", "ask_oma_sessions"].forEach((key) => next.delete(key));
      return next;
    }, { replace: true });
  };
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(new Set());

  // Sessions table — cursor-paginated, server-side filtered. Any change to
  // these params resets to page 0 automatically (paramsKey is part of the
  // query key).
  const sessionsParams = useMemo(
    () => ({
      ...(filterAgentIds.length ? { agent_ids: filterAgentIds.join(",") } : {}),
      ...(status !== "any" ? { status } : {}),
      ...(search ? { q: search } : {}),
      ...(created.after !== undefined
        ? { created_after: new Date(created.after).toISOString() }
        : {}),
      ...(created.before !== undefined
        ? { created_before: new Date(created.before).toISOString() }
        : {}),
      ...(askOmaSessionView === "included" && workspaceRole.canManage ? { include_ask_oma: "true" } : {}),
      ...(askOmaSessionView === "only" && workspaceRole.canManage ? { ask_oma_only: "true" } : {}),
    }),
    [filterAgentIds.join(","), status, search, created.after, created.before, askOmaSessionView, workspaceRole.canManage],
  );
  const {
    items: sessions,
    isLoading: loading,
    hasMore,
    isLoadingMore,
    loadMore,
    refresh: refreshSessions,
  } = useInfiniteApiQuery<Session>("/v1/sessions", { limit: 20, params: sessionsParams });
  const deleteSelectedSessions = useCallback(async (selected: Session[]) => {
    const deletable = selected.filter((session) => !session.read_only && !isAskOmaSession(session.metadata));
    if (selected.some((session) => isAskOmaSession(session.metadata))) alert("Ask OMA sessions are preserved as diagnostic evidence. Archive the related Ask OMA activity instead.");
    if (!deletable.length || !confirm(`Delete ${deletable.length} sessions? This can't be undone.`)) return;
    const outcome = await deleteSessionsBatch(deletable.map((session) => session.id), (id) =>
      api(`/v1/sessions/${id}`, { method: "DELETE", quiet: true }),
    );
    setSelectedSessionIds(new Set());
    refreshSessions();
    if (outcome.failed > 0) {
      toast.error(`Deleted ${outcome.deleted} sessions. Could not delete ${outcome.failed}; check workspace permissions and retry.`);
    }
  }, [api, refreshSessions]);

  // ── Form (react-hook-form + zod) ──
  // The schema's `environment_id` requirement depends on whether the
  // currently picked agent is a local-runtime agent — a runtime fact the
  // schema can't see on its own. We close over a ref that the component
  // keeps in sync with the live `isLocalRuntime` derivation (see below).
  // Stable resolver = stable useForm config; we call `trigger()` from a
  // useEffect when isLocalRuntime flips to refresh the conditional error.
  const resolver = useMemo(
    () =>
      // Cast addresses a workspace zod version skew: the resolver's bundled
      // .d.ts resolves `zod/v4/core` to the root install (currently 4.3.x,
      // version.minor=3) while console's own zod is 4.4.x (minor=4). Both
      // are wire-compatible at runtime; only the structural type guard on
      // _zod.version trips. No behavior change.
      zodResolver(FormSchema as never) as Resolver<FormValues>,
    [],
  );

  const form = useForm<FormValues>({
    resolver,
    defaultValues: INITIAL_FORM_VALUES,
    mode: "onChange",
  });
  const {
    control,
    register,
    handleSubmit,
    getValues,
    setValue,
    reset,
    trigger,
    watch,
    formState,
  } = form;

  // useFieldArray manages the dynamic resources list (append/remove/etc.).
  // Each `field` carries an `id` we use as React key — never index, since
  // remove() shifts indices and would break input identity otherwise.
  const {
    fields: resourceFields,
    append: appendResource,
    remove: removeResourceAt,
  } = useFieldArray({ control, name: "resources" });

  // ── Watch form values that drive side-effects / conditional UI ──
  const watchedAgentId = watch("agent");
  const watchedVaultIds = watch("vault_ids");
  const watchedResources = watch("resources");

  // Resolve the selected Agent's complete callable-agent MCP topology. Vault
  // selections are supplied solely for a safe covered/not-covered preflight.
  useEffect(() => {
    if (!watchedAgentId) {
      setAgentMcpRequirements([]);
      return;
    }
    let cancelled = false;
    const query = new URLSearchParams();
    for (const vaultId of watchedVaultIds) query.append("vault_id", vaultId);
    if (selectedAgentVersion) query.set("version", String(selectedAgentVersion));
    api<{ data: McpRequirement[] }>(`/v1/agents/${watchedAgentId}/mcp-requirements?${query}`)
      .then((row) => {
        if (cancelled) return;
        setAgentMcpRequirements(row.data);
      })
      .catch(() => {
        if (!cancelled) setAgentMcpRequirements([]);
      });
    return () => { cancelled = true; };
  }, [watchedAgentId, watchedVaultIds, selectedAgentVersion, api]);

  // Safe server-side preflight reports the topology endpoints not covered by
  // the current selected Vault set; no credential metadata reaches the UI.
  const unauthedMcpServers = useMemo(() => {
    return agentMcpRequirements.filter((requirement) => requirement.requires_vault && !requirement.covered);
  }, [agentMcpRequirements]);

  // Computed: which agent is selected, and is it bound to a local runtime?
  // The Environment picker, the schema's env_id requirement, and the
  // request body all key off this single source of truth.
  // Prefer the full row captured by the Combobox onValueChange callback,
  // but only when its id matches the form's current value (otherwise we'd
  // hold a stale row across resets / programmatic agent changes). Fall
  // back to the preloaded `agents` array, then to undefined while either
  // resolves.
  const selectedAgent = useMemo(() => {
    if (selectedAgentDetail && selectedAgentDetail.id === watchedAgentId) {
      return selectedAgentDetail;
    }
    return agents.find((a) => a.id === watchedAgentId);
  }, [selectedAgentDetail, agents, watchedAgentId]);
  const selectedRuntimeBinding = runtimeBindingForAgent(selectedAgent);
  const isLocalRuntime = !!selectedRuntimeBinding;
  const selectedRuntime = useMemo(() => {
    const runtimeId = selectedRuntimeBinding?.runtime_id;
    return runtimeId ? runtimes.find((r) => r.id === runtimeId) : undefined;
  }, [runtimes, selectedRuntimeBinding?.runtime_id]);
  const selectedRuntimeLabel = selectedRuntime
    ? `${selectedRuntime.hostname} (${selectedRuntime.id})`
    : selectedRuntimeBinding?.runtime_id;

  useEffect(() => {
    if (isLocalRuntime) {
      setValue("environment_id", "", { shouldValidate: true, shouldDirty: true });
    }
    void trigger();
  }, [isLocalRuntime, setValue, trigger]);

  const loadAux = async () => {
    setAuxLoading(true);
    try {
      const [a, e, v, f, m, r] = await Promise.all([
        api<{ data: AgentLite[] }>("/v1/agents?limit=200&status=any"),
        api<{ data: Array<{ id: string; name: string }> }>("/v1/environments?limit=200"),
        api<{ data: Vault[] }>("/v1/vaults?limit=200&session_attachable=true").catch(() => ({ data: [] })),
        api<{ data: FilePick[] }>("/v1/files?limit=200&scope=workspace").catch(() => ({ data: [] })),
        api<{ data: MemoryStorePick[] }>("/v1/memory_stores").catch(() => ({ data: [] })),
        workspaceRole.canManage
          ? api<{ runtimes: RuntimeLite[] }>("/v1/runtimes").catch(() => ({ runtimes: [] }))
          : Promise.resolve({ runtimes: [] }),
      ]);
      setAgents(a.data);
      setEnvs(e.data);
      setVaults(v.data);
      setFiles(f.data);
      setMemoryStores(m.data);
      setRuntimes(r.runtimes);
    } catch { /* surfaced by the api wrapper as a toast */ }
    setAuxLoading(false);
  };

  useEffect(() => { if (!workspaceRole.isLoading) void loadAux(); }, [workspaceRole.isLoading, workspaceRole.canManage]);

  // Reset the form to its initial state and clear modal-scoped derived
  // state (agent detail / MCP URLs / vault cred cache / reveal toggles).
  // Called from Modal onClose (X button, click-away, Esc, Cancel).
  const closeModal = useCallback(() => {
    setShowCreate(false);
    setIsAgentTrial(false);
    setCompositionTrialPrompt(null);
    setTrialError("");
    reset(INITIAL_FORM_VALUES);
    setSelectedAgentDetail(null);
    setSelectedAgentVersion(undefined);
    setAgentMcpRequirements([]);
    setRevealedSecrets(new Set());
    setSelectedEnvFileId("");
    setImportedEnvVars(null);
    setEnvImportError(null);
    setEnvImportNotice(null);
    setRevealImportedEnv(false);
  }, [reset]);

  // Open the modal with sensible defaults populated. Reset first so any
  // residual state from a prior open (e.g. a successful create that closed
  // the modal) doesn't leak across opens.
  const openModal = useCallback((preferredAgentId?: string) => {
    const preferredAgent = preferredAgentId
      ? agents.find((agent) => agent.id === preferredAgentId)
      : undefined;
    const selectedAgent = preferredAgentId ? preferredAgent : agents[0];
    reset({
      ...INITIAL_FORM_VALUES,
      agent: preferredAgentId ?? selectedAgent?.id ?? "",
      environment_id: envs[0]?.id ?? "",
    });
    setSelectedAgentDetail(selectedAgent ?? null);
    setSelectedAgentVersion(undefined);
    setAgentMcpRequirements([]);
    setRevealedSecrets(new Set());
    setSelectedEnvFileId("");
    setImportedEnvVars(null);
    setEnvImportError(null);
    setEnvImportNotice(null);
    setRevealImportedEnv(false);
    setShowCreate(true);
  }, [reset, agents, envs]);

  // Builder can hand off a published Agent or recommendation to the standard
  // Session flow. Clear only the one-shot request parameters so
  // closing the modal never reopens it on a later render.
  useEffect(() => {
    if (auxLoading || searchParams.get("new") !== "1" || showCreate) return;
    openModal(searchParams.get("agent_id") ?? undefined);
    const trial = searchParams.get("trial");
    setIsAgentTrial(trial === "1" || trial === "composition");
    if (trial === "composition") setCompositionTrialPrompt("");
    const requestedVersion = Number(searchParams.get("agent_version"));
    if (Number.isInteger(requestedVersion) && requestedVersion > 0) setSelectedAgentVersion(requestedVersion);
    const next = new URLSearchParams(searchParams);
    next.delete("new");
    next.delete("agent_id");
    next.delete("agent_version");
    next.delete("trial");
    setSearchParams(next, { replace: true });
  }, [auxLoading, openModal, searchParams, setSearchParams, showCreate]);

  const onSubmit = async (data: FormValues) => {
    if (compositionTrialPrompt !== null && !compositionTrialPrompt.trim()) return;
    if (importedEnvVars) {
      setEnvImportError("Choose Add to session or Cancel for the environment variable preview before creating the session.");
      return;
    }
    if (!selectedAgentVersion || selectedAgentDetail?.id !== data.agent || selectedAgentDetail.version !== selectedAgentVersion) {
      toast.error("Select an Agent version before creating a session.");
      return;
    }
    setTrialError("");
    try {
      const resources: Array<Record<string, unknown>> = [];
      for (const r of data.resources) {
        if (r.kind === "github") {
          // Token is required — schema gates the Create button on this,
          // but we double-check so a stale row from a previous validation
          // pass can't slip through.
          if (!r.url || !r.token) continue;
          const res: Record<string, unknown> = {
            type: "github_repository",
            url: r.url,
            authorization_token: r.token,
            // Always send mount_path: derive /workspace/<repo-name> from the
            // URL when the user left it blank. Mirrors the in-form preview.
            mount_path: r.mount_path || defaultMountPath(r.url),
          };
          if (r.checkout_type === "branch" && r.checkout_name) {
            res.checkout = { type: "branch", name: r.checkout_name };
          } else if (r.checkout_type === "commit" && r.checkout_name) {
            res.checkout = { type: "commit", sha: r.checkout_name };
          }
          resources.push(res);
        } else if (r.kind === "file") {
          if (!r.file_id) continue;
          const res: Record<string, unknown> = { type: "file", file_id: r.file_id };
          if (r.mount_path) res.mount_path = r.mount_path;
          resources.push(res);
        } else if (r.kind === "memory_store") {
          if (!r.memory_store_id) continue;
          const res: Record<string, unknown> = {
            type: "memory_store",
            memory_store_id: r.memory_store_id,
            access: r.access,
          };
          if (r.mount_path) res.mount_path = r.mount_path;
          resources.push(res);
        } else if (r.kind === "env") {
          if (!r.name || !r.value) continue;
          // type=env (was env_secret pre-rename). Server still accepts the
          // legacy alias so older console builds keep working — see
          // sessions.ts:262.
          resources.push({ type: "env", name: r.name, value: r.value });
        }
      }

      const body: Record<string, unknown> = {
        agent: { id: data.agent, version: selectedAgentVersion },
        ...(isAgentTrial ? { require_active_agent: true } : {}),
        title: data.title.trim() || undefined,
      };
      // Only sandbox-backed agents send environment_id. ACP Proxy agents
      // execute on their runtime_binding machine, not an isolated sandbox.
      if (!isLocalRuntime && data.environment_id) body.environment_id = data.environment_id;
      if (data.vault_ids.length > 0) body.vault_ids = data.vault_ids;
      if (resources.length > 0) body.resources = resources;

      const session = await api<Session>("/v1/sessions", {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (compositionTrialPrompt !== null) {
        try {
          await api(`/v1/sessions/${encodeURIComponent(session.id)}/events`, {
            method: "POST",
            body: JSON.stringify({
              events: [{
                type: "user.message",
                content: [{
                  type: "text",
                  text: [
                    compositionTrialPrompt.trim(),
                    "Use only the sample input and the approved handoffs. Do not make external changes. Summarize the outcome, each callable Agent's contribution, and any failed or skipped handoffs.",
                  ].join("\n\n"),
                }],
              }],
            }),
          });
        } catch {
          toast.error("Session created. Send the sample task from the Session to retry the trial.");
        }
      }
      closeModal();
      nav(`/sessions/${session.id}`);
    } catch (err) {
      // 402 = no balance for cloud sandbox. Toast with the server's
      // "Insufficient balance" message has already shown; close the
      // modal and surface the Billing page so the user can top up
      // without hunting in the sidebar.
      if (err instanceof ApiError && err.status === 402) {
        closeModal();
        nav("/billing");
      }
      if (isAgentTrial && err instanceof ApiError) {
        if (err.code === "agent_archived") {
          setTrialError(UNAVAILABLE_TRIAL_AGENT);
        } else if (err.status === 403 || err.status === 404) {
          try {
            const agent = await api<AgentLite>(`/v1/agents/${encodeURIComponent(data.agent)}?version=${selectedAgentVersion}`, { quiet: true });
            if (agent.archived_at) setTrialError(UNAVAILABLE_TRIAL_AGENT);
          } catch (agentError) {
            if (agentError instanceof ApiError && (agentError.status === 403 || agentError.status === 404)) {
              setTrialError(UNAVAILABLE_TRIAL_AGENT);
            }
          }
        }
      }
      // Other failures: leave modal open so the user can adjust + retry.
    }
  };

  const toggleVault = (id: string) => {
    const current = getValues("vault_ids");
    const next = current.includes(id)
      ? current.filter((v) => v !== id)
      : [...current, id];
    setValue("vault_ids", next, { shouldValidate: true, shouldDirty: true });
  };

  const addResource = (kind: ResourceRow["kind"]) => {
    appendResource(blankResource(kind));
    setRevealedSecrets(new Set());
  };

  const environmentConfigFiles = files.filter((file) => /\.env(?:\.[^/]*)?$|\.properties$|\.json$/i.test(file.filename));

  const previewEnvironmentFile = async () => {
    const file = environmentConfigFiles.find((candidate) => candidate.id === selectedEnvFileId);
    if (!file) return;
    setEnvImportLoading(true);
    setEnvImportError(null);
    setEnvImportNotice(null);
    setImportedEnvVars(null);
    try {
      if (file.size_bytes > 1_000_000) throw new Error("Choose an environment file smaller than 1 MB.");
      const activeTenant = getActiveTenantId();
      const response = await fetch(`/v1/files/${encodeURIComponent(file.id)}/content`, {
        credentials: "include",
        headers: activeTenant ? { "x-active-tenant": activeTenant } : {},
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || `Could not read the selected file (HTTP ${response.status}).`);
      }
      const contentLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > 1_000_000) throw new Error("Choose an environment file smaller than 1 MB.");
      const content = await response.text();
      if (content.length > 1_000_000) throw new Error("Choose an environment file smaller than 1 MB.");
      const parsed = parseEnvironmentFile(file.filename, content);
      setImportedEnvVars(parsed);
    } catch (error) {
      setEnvImportError(error instanceof Error ? error.message : "Could not parse the selected file.");
    } finally {
      setEnvImportLoading(false);
    }
  };

  const addImportedEnvironmentVariables = () => {
    if (!importedEnvVars) return;
    const existing = new Set(
      getValues("resources")
        .filter((resource): resource is Extract<ResourceRow, { kind: "env" }> => resource.kind === "env")
        .map((resource) => resource.name.trim())
        .filter(Boolean),
    );
    const additions = importedEnvVars.filter((entry) => !existing.has(entry.name));
    const skipped = importedEnvVars.length - additions.length;
    if (additions.length) {
      appendResource(additions.map(({ name, value }) => ({ kind: "env", name, value })));
    }
    setRevealedSecrets(new Set());
    setEnvImportError(null);
    setEnvImportNotice(`Added ${additions.length} variable${additions.length === 1 ? "" : "s"}${skipped ? `; skipped ${skipped} duplicate${skipped === 1 ? "" : "s"}` : ""}.`);
    setImportedEnvVars(null);
  };

  const removeResource = (idx: number) => {
    removeResourceAt(idx);
    setRevealedSecrets(new Set());
  };

  const statusCls = (status?: string) => {
    switch (status) {
      case "idle": return "bg-success-subtle text-success";
      case "running": return "bg-info-subtle text-info";
      case "queued": return "bg-warning-subtle text-warning";
      default: return "bg-bg-surface text-fg-muted";
    }
  };

  const displayed = sessions;

  // Active-filter chip displays — kept undefined when matching the
  // default so the chip reads "Status ▾" rather than "Status: All ▾".
  // The clear-X only renders when the chip is in non-default state.
  const statusDisplay =
    status === "any" ? undefined : STATUS_OPTIONS.find((o) => o.value === status)?.label;

  // Agent picker — preloaded options from the same /v1/agents fetch the
  // create-modal Combobox uses (aux loadAux above). Multi-select uses OR
  // semantics via `agent_ids` query param.
  const agentOptions = useMemo(
    () =>
      agents.map((a) => ({
        value: a.id,
        label: `${a.name} (${a.id})`,
      })),
    [agents],
  );
  const agentDisplay = filterAgentIds.length === 1
    ? agentOptions.find((o) => o.value === filterAgentIds[0])?.label ?? filterAgentIds[0]
    : filterAgentIds.length > 1 ? `${filterAgentIds.length} selected` : undefined;
  const hasActiveFilter = !!search || filterAgentIds.length > 0 || status !== "any" || created.after !== undefined || created.before !== undefined || askOmaSessionView !== "hidden";

  const filters = (
    <>
      <FilterChip
        label="Agent"
        active={filterAgentIds.length > 0}
        display={agentDisplay}
        onClear={() => setFilterAgents([])}
      >
        <PopoverContent
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="w-72 p-0"
        >
          <FacetedFilter
            options={agentOptions}
            value=""
            onValueChange={(v) => setFilterAgents([v])}
            selectedValues={filterAgentIds}
            onToggleValue={toggleAgentFilter}
            searchPlaceholder="Agent..."
          />
        </PopoverContent>
      </FilterChip>

      <FilterChip
        label="Status"
        active={status !== "any"}
        display={statusDisplay}
        onClear={() => setStatus("any")}
      >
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

      <CreatedFilterChip value={created} onChange={setCreated} />
      {hasActiveFilter && <Button size="sm" variant="ghost" onClick={resetFilters}>Reset filters</Button>}
    </>
  );

  // First github row index + total count, computed once per render so the
  // "primary" pill on the first GitHub row stays in sync with reorders.
  // The proxy resolver uses the first declared github_repository's token
  // for any request whose URL doesn't carry an owner/repo slug (graphql,
  // /user, /search, …). Only show the hint when there are 2+ github
  // resources — for a single repo the "first" semantics aren't meaningful.
  const githubIdxs = resourceFields
    .map((r, i) => (r.kind === "github" ? i : -1))
    .filter((i) => i >= 0);
  const firstGithubIdx = githubIdxs[0] ?? -1;
  const showPrimaryHint = githubIdxs.length > 1;

  // Show validation errors only after the field has been touched (or after
  // submit), so the form doesn't render with errors visible on first open.
  const showError = (touched: boolean | undefined, msg: string | undefined) =>
    msg && (touched || formState.isSubmitted) ? msg : undefined;

  // Resource row error / touched lookups. The schema's discriminated union
  // means TypeScript narrows `formState.errors.resources[i]` to the
  // intersection of all variants — i.e. nothing — so accessing per-kind
  // fields like `.url` requires a runtime-friendly cast. Same for
  // touchedFields. Both helpers return undefined when nothing matches so
  // callers can compose with `showError` cleanly.
  const resourceFieldError = (idx: number, key: string): string | undefined => {
    const row = formState.errors.resources?.[idx] as
      | Record<string, { message?: string } | undefined>
      | undefined;
    return row?.[key]?.message;
  };
  const resourceFieldTouched = (idx: number, key: string): boolean => {
    const row = formState.touchedFields.resources?.[idx] as
      | Record<string, boolean | undefined>
      | undefined;
    return !!row?.[key];
  };

  // TanStack column defs. Order, filtering, and search all flow through
  // server params now — no per-column sort/filter UI. Required columns
  // ID and name are required so the table always identifies its rows. The
  // operational context columns below are intentionally opt-in through
  // Columns; this keeps the default sessions list compact.
  const columns = useMemo<ColumnDef<Session>[]>(
    () => [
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
        id: "name",
        accessorFn: (s) => s.title ?? "",
        header: "Name",
        size: 280,
        cell: ({ row }) => (
          <span className="inline-flex items-center gap-2 font-medium text-fg">
            {row.original.title || "Untitled"}
            <LinearBadge metadata={row.original.metadata} />
            <SlackBadge metadata={row.original.metadata} />
            <EvalBadge metadata={row.original.metadata} />
            <AskOmaBadge metadata={row.original.metadata} />
          </span>
        ),
        enableHiding: false,
      },
      {
        id: "status",
        accessorFn: (s) => s.is_queued && s.status === "idle" ? "queued" : s.status ?? "idle",
        header: "Status",
        cell: ({ row }) => (
          <span
            className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full ${statusCls(row.original.is_queued && row.original.status === "idle" ? "queued" : row.original.status)}`}
          >
            {row.original.is_queued && row.original.status === "idle" ? "queued" : row.original.status || "idle"}
          </span>
        ),
      },
      {
        id: "agent",
        accessorFn: (s) => s.agent.id,
        header: "Agent",
        cell: ({ row }) => (
          <span className="inline-flex items-center gap-1.5 text-fg-muted font-mono text-xs">
            {row.original.agent.id}
            <button type="button" className="rounded p-1 text-fg-subtle hover:text-brand" title="Toggle this agent filter" aria-label={`${filterAgentIds.includes(row.original.agent.id) ? "Remove" : "Add"} ${row.original.agent.name || row.original.agent.id} ${filterAgentIds.includes(row.original.agent.id) ? "from" : "to"} Agent filter`} onClick={(event) => { event.stopPropagation(); toggleAgentFilter(row.original.agent.id); }}>
              <FilterIcon className="size-3.5" />
            </button>
          </span>
        ),
      },
      {
        id: "agentName",
        accessorFn: (s) => s.agent.name ?? "",
        header: "Agent name",
        cell: ({ row }) => (
          <span className="inline-flex items-center gap-1.5 text-fg-muted">
            {row.original.agent.name || "—"}
            <button type="button" className="rounded p-1 text-fg-subtle hover:text-brand" title="Toggle this agent filter" aria-label={`${filterAgentIds.includes(row.original.agent.id) ? "Remove" : "Add"} ${row.original.agent.name || row.original.agent.id} ${filterAgentIds.includes(row.original.agent.id) ? "from" : "to"} Agent filter`} onClick={(event) => { event.stopPropagation(); toggleAgentFilter(row.original.agent.id); }}>
              <FilterIcon className="size-3.5" />
            </button>
          </span>
        ),
      },
      {
        id: "agentVersion",
        accessorFn: (s) => s.agent.version,
        header: "Agent version",
        cell: ({ row }) => <span className="font-mono text-xs text-fg-muted">v{row.original.agent.version}</span>,
      },
      {
        id: "harness",
        accessorFn: (s) => s.agent.harness ?? "default",
        header: "Harness",
        cell: ({ row }) => <span className="font-mono text-xs text-fg-muted">{row.original.agent.harness ?? "default"}</span>,
      },
      {
        id: "model",
        accessorFn: (s) => s.agent.model?.id ?? "",
        header: "Model",
        cell: ({ row }) => <span className="block max-w-48 truncate font-mono text-xs text-fg-muted" title={row.original.agent.model?.id}>{row.original.agent.model?.id || "—"}</span>,
      },
      {
        id: "environment",
        accessorFn: (s) => environmentNames.get(s.environment_id) || s.environment_id || "",
        header: "Environment",
        cell: ({ row }) => {
          const id = row.original.environment_id;
          const name = environmentNames.get(id);
          return <div className="max-w-48 text-fg-muted" title={name ? `${name} (${id})` : id}>
            {name && <span className="block truncate text-sm">{name}</span>}
            <span className="block truncate font-mono text-xs">{id || "—"}</span>
          </div>;
        },
      },
      {
        id: "created",
        accessorFn: (s) => s.created_at,
        header: "Created",
        cell: ({ row }) => (
          <span className="text-fg-muted">
            {formatLocalDateTime(row.original.created_at)}
          </span>
        ),
      },
      {
        id: "createdBy",
        accessorFn: (s) => creatorLabel(s),
        header: "Created by",
        cell: ({ row }) => (
          <span className="block max-w-48 truncate text-fg-muted" title={creatorLabel(row.original)}>
            {creatorLabel(row.original)}
          </span>
        ),
      },
      {
        id: "updated",
        accessorFn: (s) => s.updated_at ?? s.created_at,
        header: "Last updated",
        cell: ({ row }) => <span className="text-fg-muted">{formatLocalDateTime(row.original.updated_at ?? row.original.created_at)}</span>,
      },
      {
        id: "archived",
        accessorFn: (s) => Boolean(s.archived_at),
        header: "Archive status",
        cell: ({ row }) => <span className={row.original.archived_at ? "text-fg-muted" : "text-success"}>{row.original.archived_at ? "archived" : "active"}</span>,
      },
      {
        id: "visibility",
        header: "Visibility",
        cell: ({ row }) => row.original.visibility === "workspace" ? "Workspace"
          : row.original.visibility === "private" ? "Private" : "—",
      },
      {
        id: "actions",
        header: "",
        cell: ({ row }) => {
          const s = row.original;
          if (s.read_only) return <span className="text-xs text-fg-muted">Read only</span>;
          if (isAskOmaSession(s.metadata)) return <span className="text-xs text-fg-muted">Preserved evidence</span>;
          const archived = !!s.archived_at;
          const label = s.title?.trim() || s.id;
          return (
            <RowActionsMenu
              label={`Actions for ${label}`}
              actions={[
                {
                  label: archived ? "Unarchive" : "Archive",
                  icon: <ArchiveIcon className="size-4" />,
                  disabled: archived,
                  onSelect: async () => {
                    try {
                      await api(`/v1/sessions/${s.id}/archive`, {
                        method: "POST",
                        body: "{}",
                      });
                      refreshSessions();
                    } catch {}
                  },
                },
                {
                  label: "Delete",
                  icon: <TrashIcon className="size-4" />,
                  destructive: true,
                  onSelect: async () => {
                    if (!confirm(`Delete session "${label}"? This can't be undone.`)) return;
                    try {
                      await api(`/v1/sessions/${s.id}`, { method: "DELETE" });
                      refreshSessions();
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
    [api, refreshSessions, filterAgentIds.join(","), toggleAgentFilter, environmentNames],
  );

  return (
    <DataTable<Session>
      createLabel="+ New session"
      onCreate={() => openModal()}
      searchPlaceholder="Search sessions..."
      searchValue={search}
      onSearchChange={setSearch}
      filters={<>{filters}{workspaceRole.canManage ? <label className="ml-2 inline-flex items-center gap-2 text-sm text-fg-muted">Ask OMA sessions<select aria-label="Ask OMA session visibility" className="h-9 rounded-md border bg-bg px-2 text-sm text-fg" onChange={(event) => setAskOmaSessionView(event.target.value as "hidden" | "included" | "only")} value={askOmaSessionView}><option value="hidden">Hide</option><option value="included">Include</option><option value="only">Only Ask OMA</option></select></label> : null}</>}
      data={displayed}
      loading={loading}
      getRowId={(s) => s.id}
      onRowClick={(s) => nav(`/sessions/${s.id}${location.search}`)}
      hasMore={hasMore}
      loadingMore={isLoadingMore}
      onLoadMore={loadMore}
      emptyTitle={hasActiveFilter ? "No matching sessions" : "No sessions yet"}
      emptyKind="session"
      emptyAction={!hasActiveFilter && (
        <Button onClick={() => openModal()}>+ New session</Button>
      )}
      emptySubtitle={
        hasActiveFilter
          ? "Try different filters."
          : "Sessions will appear here once created through the API."
      }
      columns={columns}
      initialColumnVisibility={{
        agentName: false,
        agentVersion: false,
        harness: false,
        model: false,
        environment: true,
        updated: false,
        archived: false,
        createdBy: false,
      }}
      selection={{ selectedIds: selectedSessionIds, onChange: setSelectedSessionIds, actions: (selected) => selected.some((session) => !session.read_only) && <Button variant="destructive" onClick={() => void deleteSelectedSessions(selected)}>Delete selected</Button> }}
    >
      <Modal
        open={showCreate}
        onClose={closeModal}
        title={compositionTrialPrompt !== null ? "Try composition" : "New Session"}
        subtitle={compositionTrialPrompt !== null ? "Run one sample task on the published coordinator version." : "Start a conversation with an agent."}
        maxWidth="max-w-2xl"
        footer={
          <>
            <Button variant="ghost" onClick={closeModal}>Cancel</Button>
            <Button
              onClick={handleSubmit(onSubmit)}
              disabled={!formState.isValid || formState.isSubmitting || (compositionTrialPrompt !== null && !compositionTrialPrompt.trim())}
              loading={formState.isSubmitting}
            >
              {compositionTrialPrompt !== null ? "Run trial" : "Create"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {trialError && <p role="alert" className="text-sm text-danger">{trialError}</p>}
          {compositionTrialPrompt !== null && <label className="block text-sm text-fg-muted">Sample task
            <textarea
              className="input mt-1 min-h-24 w-full"
              value={compositionTrialPrompt}
              onChange={(event) => setCompositionTrialPrompt(event.target.value)}
              placeholder="Use sample data and describe the task that should trigger a handoff."
              maxLength={12000}
            />
            <span className="mt-1 block text-xs">This runs in a normal Session with the published tools. The trial prompt asks the Agent to avoid external changes.</span>
          </label>}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-sm text-fg-muted">Agent</label>
              <a href="/agents" className="text-xs text-brand hover:underline">Manage agents →</a>
            </div>
            <Controller
              control={control}
              name="agent"
              render={({ field, fieldState }) => (
                <>
                  <Combobox<AgentLite>
                    value={field.value}
                    onValueChange={(v, item) => {
                      field.onChange(v);
                      setTrialError("");
                      if (item) setSelectedAgentDetail(item);
                      setSelectedAgentVersion(undefined);
                    }}
                    endpoint="/v1/agents"
                    disabled={compositionTrialPrompt !== null}
                    queryParams={{ status: "active" }}
                    getValue={(a) => a.id}
                    getLabel={(a) => (
                      <span>
                        {a.name} <span className="text-fg-subtle text-[12px]">({a.id})</span>
                      </span>
                    )}
                    getTextLabel={(a) => `${a.name} (${a.id})`}
                    placeholder="Select agent..."
                  />
                  {showError(fieldState.isTouched, fieldState.error?.message) && (
                    <p className="text-xs text-danger mt-1">{fieldState.error?.message}</p>
                  )}
                </>
              )}
            />
          </div>
          {watchedAgentId && <AgentVersionSelector key={watchedAgentId} agentId={watchedAgentId} version={selectedAgentVersion} locked={compositionTrialPrompt !== null} onSelect={selectAgentVersion} />}
          {/* Environment picker is for cloud sandbox lanes — local-runtime
              agents (acp-proxy harness) run on the user's daemon and
              never touch a cloud sandbox, so the picker is hidden in
              that mode. Server picks a tenant fallback when env_id is
              omitted; see sessions.ts:resolvedEnvId. */}
          <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-sm text-fg-muted">Environment</label>
                {!isLocalRuntime && (
                  <a href="/environments" className="text-xs text-brand hover:underline">Manage environments →</a>
                )}
              </div>
              {isLocalRuntime && (
                <div className="mb-2 rounded-lg border border-border bg-bg-surface px-3 py-2 text-xs text-fg-muted">
                  <div>
                    This ACP Proxy agent runs on local runtime{" "}
                    <span className="font-mono text-fg">{selectedRuntimeLabel ?? "unknown runtime"}</span>
                    {selectedRuntime?.status && (
                      <span className="ml-1 text-fg-subtle">({selectedRuntime.status})</span>
                    )}
                    .
                  </div>
                  <div className="mt-1">
                    ACP agent:{" "}
                    <span className="font-mono text-fg">
                      {selectedRuntimeBinding?.acp_agent_id ?? "unknown"}
                    </span>
                    . Isolated sandbox environments are not used for this session.
                  </div>
                </div>
              )}
              <Controller
                control={control}
                name="environment_id"
                render={({ field, fieldState }) => (
                  <>
                    <Combobox<{ id: string; name: string; description?: string; reported_image_capabilities?: ImageCapabilities; reported_image_capabilities_status?: "online" | "stale" }>
                      value={isLocalRuntime ? "" : field.value}
                      onValueChange={(v) => field.onChange(v)}
                      endpoint="/v1/environments"
                      getValue={(e) => e.id}
                      getLabel={(e) => (
                        <span>
                          {e.name} <span className="text-fg-subtle text-[12px]">({e.id})</span>
                          {(e.reported_image_capabilities || e.description) && (
                            <span className="block text-xs text-fg-muted">
                              {e.reported_image_capabilities
                                ? `${e.reported_image_capabilities_status === "online" ? "Declared" : "Stale report"}: ${[...e.reported_image_capabilities.runtimes, ...e.reported_image_capabilities.browser].join(" · ")}`
                                : e.description}
                            </span>
                          )}
                        </span>
                      )}
                      getTextLabel={(e) => `${e.name} (${e.id})${e.reported_image_capabilities ? ` · ${e.reported_image_capabilities.runtimes.join(", ")}` : ""}`}
                      placeholder={isLocalRuntime ? "Disabled: session runs on local runtime" : "Quick Start execution (default)"}
                      disabled={isLocalRuntime}
                    />
                    {showError(fieldState.isTouched, fieldState.error?.message) && (
                      <p className="text-xs text-danger mt-1">{fieldState.error?.message}</p>
                    )}
                  </>
                )}
              />
          </div>
          <div>
            <label htmlFor="session-title" className="text-sm text-fg-muted block mb-1">Title <span className="text-fg-subtle">(optional)</span></label>
            <input
              id="session-title"
              {...register("title")}
              className={inputCls}
              placeholder="My conversation"
              autoComplete="off"
            />
          </div>

          {vaults.length > 0 && (
            <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-sm text-fg-muted">Credential Vaults <span className="text-fg-subtle">(optional)</span></label>
              <a href="/vaults" className="text-xs text-brand hover:underline">Manage vaults →</a>
            </div>
              {agentMcpRequirements.length > 0 && (
                <p className="text-xs text-fg-subtle mb-2">
                  This Agent topology uses {agentMcpRequirements.length} MCP {agentMcpRequirements.length === 1 ? "service" : "services"}. Select the approved Vaults that provide their credentials.
                </p>
              )}
              <div className="space-y-1">
                {vaults.map((v) => (
                  <label key={v.id} className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      checked={watchedVaultIds.includes(v.id)}
                      onChange={() => toggleVault(v.id)}
                      className="rounded accent-brand"
                    />
                    <span className="text-fg">{v.name}</span>
                    <span className="text-fg-subtle font-mono text-xs">{v.id}</span>
                  </label>
                ))}
              </div>
              {unauthedMcpServers.length > 0 && (
                <div className="mt-2 px-3 py-2 rounded-md border border-warning/40 bg-warning/5 text-xs text-warning">
                  <div className="font-medium mb-1">
                    {unauthedMcpServers.length === 1
                      ? "1 MCP server has no matching credential in selected vaults:"
                      : `${unauthedMcpServers.length} MCP servers have no matching credentials in selected vaults:`}
                  </div>
                  <ul className="space-y-0.5 font-mono">
                    {unauthedMcpServers.map((s) => (
                      <li key={s.host}>
                        · {s.host} <span className="font-sans text-fg-muted">({s.sources.map((source) => source.agent_name).join(", ")})</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-1 text-fg-muted font-sans">
                    Select a Vault with a matching credential for each service, or the Agent will dial it unauthenticated.
                  </div>
                </div>
              )}
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-sm text-fg-muted">Resources <span className="text-fg-subtle">(optional)</span></label>
            </div>
            <p className="text-xs text-fg-subtle mb-2">
              Mount files, GitHub repositories, memory stores, or pass environment variables into the session.
            </p>
            <div className="mb-3 rounded-md border border-border bg-bg-surface p-3">
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-56 flex-1 text-xs text-fg-muted">
                  Import env vars from workspace file
                  <select
                    aria-label="Environment variable file"
                    className={`${inputCls} mt-1`}
                    onChange={(event) => {
                      setSelectedEnvFileId(event.target.value);
                      setImportedEnvVars(null);
                      setEnvImportError(null);
                      setEnvImportNotice(null);
                    }}
                    value={selectedEnvFileId}
                  >
                    <option value="">Select .env, .properties, or .json file...</option>
                    {environmentConfigFiles.map((file) => (
                      <option key={file.id} value={file.id}>{file.filename}</option>
                    ))}
                  </select>
                </label>
                <Button
                  disabled={!selectedEnvFileId || envImportLoading}
                  onClick={() => void previewEnvironmentFile()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {envImportLoading ? "Loading…" : "Preview"}
                </Button>
              </div>
              <p className="mt-1 text-[11px] text-fg-subtle">Values are read for this form only and stay masked in the preview.</p>
              {environmentConfigFiles.length === 0 && <p className="mt-1 text-xs text-fg-subtle">No supported workspace files found. Add one in <a className="text-brand hover:underline" href="/files" rel="noreferrer" target="_blank">Files</a>.</p>}
              {envImportError && <p className="mt-2 text-xs text-danger" role="alert">{envImportError}</p>}
              {envImportNotice && <p className="mt-2 text-xs text-success" role="status">{envImportNotice}</p>}
              {importedEnvVars && (
                <div className="mt-3 rounded border border-border bg-bg p-2">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium">Preview: {importedEnvVars.length} variable{importedEnvVars.length === 1 ? "" : "s"}</span>
                    <button className="text-xs text-brand hover:underline" onClick={() => setRevealImportedEnv((visible) => !visible)} type="button">
                      {revealImportedEnv ? "Hide values" : "Show values"}
                    </button>
                  </div>
                  <div className="max-h-40 space-y-1 overflow-auto">
                    {importedEnvVars.map(({ name, value }) => (
                      <div className="grid grid-cols-[minmax(8rem,0.7fr)_minmax(0,1.3fr)] gap-2 text-xs" key={name}>
                        <code className="truncate">{name}</code>
                        <code className="truncate text-fg-muted">{revealImportedEnv ? value || "(empty)" : "••••••••"}</code>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex gap-2">
                    <Button onClick={addImportedEnvironmentVariables} size="sm" type="button">Add to session</Button>
                    <Button onClick={() => { setImportedEnvVars(null); setEnvImportError(null); }} size="sm" type="button" variant="ghost">Cancel</Button>
                  </div>
                </div>
              )}
            </div>
            {resourceFields.length === 0 ? (
              <div className="text-xs text-fg-subtle border border-dashed border-border rounded-lg px-3 py-3 text-center">
                No resources added.
              </div>
            ) : (
              <div className="space-y-2">
                {resourceFields.map((field, i) => {
                  // Live values for the current row — register() drives
                  // input state, but conditional rendering (kind-specific
                  // blocks, mount-path placeholder, reveal toggles) reads
                  // the watched copy so changes reflect immediately.
                  const live = watchedResources[i];
                  if (!live) return null;
                  return (
                    <div key={field.id} className="border border-border rounded-lg bg-bg-surface p-3">
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-xs font-medium text-fg inline-flex items-center gap-2">
                          {kindLabel(live.kind)}
                          {showPrimaryHint && live.kind === "github" && i === firstGithubIdx && (
                            <span
                              className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-brand/10 border border-brand/30 text-brand"
                              title="This repo's token is used for GitHub API calls that don't target a specific repo (GraphQL, Search, /user, …)"
                            >
                              primary
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeResource(i)}
                          className="inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-0 sm:min-h-0 px-2 text-fg-subtle hover:text-danger text-xs"
                          aria-label="Remove resource"
                        >
                          Remove
                        </button>
                      </div>
                      {live.kind === "github" && (
                        <div className="space-y-2">
                          <div>
                            <label htmlFor={`session-resource-${i}-url`} className="text-xs text-fg-muted block mb-0.5">Repository URL <span className="text-danger">*</span></label>
                            <input
                              id={`session-resource-${i}-url`}
                              {...register(`resources.${i}.url`)}
                              className={inputCls}
                              placeholder="https://github.com/owner/repo"
                            />
                            {showError(
                              resourceFieldTouched(i, "url"),
                              resourceFieldError(i, "url"),
                            ) && (
                              <p className="text-xs text-danger mt-1">
                                {resourceFieldError(i, "url")}
                              </p>
                            )}
                          </div>
                          <div>
                            <label htmlFor={`session-resource-${i}-token`} className="text-xs text-fg-muted block mb-0.5">
                              Authorization Token <span className="text-danger">*</span>
                            </label>
                            <div className="relative">
                              <input
                                id={`session-resource-${i}-token`}
                                type={revealedSecrets.has(`${i}:token`) ? "text" : "password"}
                                {...register(`resources.${i}.token`)}
                                className={`${inputCls} pr-12`}
                                placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
                              />
                              {live.token && (
                                <button
                                  type="button"
                                  onClick={() => toggleReveal(`${i}:token`)}
                                  className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-0 sm:min-h-0 px-1 text-xs text-fg-subtle hover:text-fg"
                                  aria-label="Toggle token visibility"
                                >
                                  {revealedSecrets.has(`${i}:token`) ? "hide" : "show"}
                                </button>
                              )}
                            </div>
                            {showError(
                              resourceFieldTouched(i, "token"),
                              resourceFieldError(i, "token"),
                            ) && (
                              <p className="text-xs text-danger mt-1">
                                {resourceFieldError(i, "token")}
                              </p>
                            )}
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label htmlFor={`session-resource-${i}-checkout-type`} className="text-xs text-fg-muted block mb-0.5">Checkout</label>
                              <select
                                id={`session-resource-${i}-checkout-type`}
                                {...register(`resources.${i}.checkout_type`, {
                                  // Switching the checkout kind clears the
                                  // companion name so the placeholder hint
                                  // doesn't lie about commit-vs-branch.
                                  onChange: () => setValue(`resources.${i}.checkout_name`, ""),
                                })}
                                className={inputCls}
                              >
                                <option value="none">None</option>
                                <option value="branch">Branch</option>
                                <option value="commit">Commit</option>
                              </select>
                            </div>
                            <div>
                              <label htmlFor={`session-resource-${i}-checkout-name`} className="text-xs text-fg-muted block mb-0.5">
                                {live.checkout_type === "commit" ? "Commit SHA" : "Name"}
                              </label>
                              <input
                                id={`session-resource-${i}-checkout-name`}
                                {...register(`resources.${i}.checkout_name`)}
                                className={inputCls}
                                disabled={live.checkout_type === "none"}
                                placeholder={live.checkout_type === "commit" ? "abc123..." : "main"}
                              />
                            </div>
                          </div>
                          <div>
                            <label htmlFor={`session-resource-${i}-mount`} className="text-xs text-fg-muted block mb-0.5">Mount Path <span className="text-fg-subtle">(optional)</span></label>
                            <input
                              id={`session-resource-${i}-mount`}
                              {...register(`resources.${i}.mount_path`)}
                              className={inputCls}
                              placeholder={`${defaultMountPath(live.url)} (default)`}
                            />
                          </div>
                        </div>
                      )}
                      {live.kind === "file" && (
                        <div className="space-y-2">
                          <div>
                            <div className="flex items-center justify-between mb-0.5">
                              <label htmlFor={`session-resource-${i}-file`} className="text-xs text-fg-muted">File <span className="text-danger">*</span></label>
                              <a href="/files" className="inline-flex items-center min-h-11 sm:min-h-0 text-xs text-brand hover:underline">Manage files →</a>
                            </div>
                            <select
                              id={`session-resource-${i}-file`}
                              {...register(`resources.${i}.file_id`)}
                              className={inputCls}
                            >
                              <option value="">Select file...</option>
                              {files.map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.filename} ({f.id})
                                </option>
                              ))}
                            </select>
                            {files.length === 0 && (
                              <p className="text-xs text-fg-subtle mt-1">No files yet — upload via the AMA SDK or POST /v1/files.</p>
                            )}
                          </div>
                          <div>
                            <label htmlFor={`session-resource-${i}-file-mount`} className="text-xs text-fg-muted block mb-0.5">Mount Path <span className="text-fg-subtle">(optional)</span></label>
                            <input
                              id={`session-resource-${i}-file-mount`}
                              {...register(`resources.${i}.mount_path`)}
                              className={inputCls}
                              placeholder="/mnt/session/uploads/<file_id> (default)"
                            />
                          </div>
                        </div>
                      )}
                      {live.kind === "memory_store" && (
                        <div className="space-y-2">
                          <div>
                            <div className="flex items-center justify-between mb-0.5">
                              <label htmlFor={`session-resource-${i}-store`} className="text-xs text-fg-muted">Store <span className="text-danger">*</span></label>
                              <a href="/memory" className="inline-flex items-center min-h-11 sm:min-h-0 text-xs text-brand hover:underline">Manage stores →</a>
                            </div>
                            <select
                              id={`session-resource-${i}-store`}
                              {...register(`resources.${i}.memory_store_id`)}
                              className={inputCls}
                            >
                              <option value="">Select store...</option>
                              {memoryStores.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name} ({m.id})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label htmlFor={`session-resource-${i}-access`} className="text-xs text-fg-muted block mb-0.5">Access</label>
                              <select
                                id={`session-resource-${i}-access`}
                                {...register(`resources.${i}.access`)}
                                className={inputCls}
                              >
                                <option value="read_write">Read / Write</option>
                                <option value="read_only">Read only</option>
                              </select>
                            </div>
                            <div>
                              <label htmlFor={`session-resource-${i}-store-mount`} className="text-xs text-fg-muted block mb-0.5">Mount Path <span className="text-fg-subtle">(optional)</span></label>
                              <input
                                id={`session-resource-${i}-store-mount`}
                                {...register(`resources.${i}.mount_path`)}
                                className={inputCls}
                                placeholder="Leave empty for the provider default"
                              />
                            </div>
                          </div>
                          <p className="text-xs text-fg-subtle">
                            Quick Start exposes the mounted path through an <code>OMA_MEMORY_&lt;STORE_NAME&gt;</code> environment variable. Do not assume a global <code>/mnt/memory</code> path.
                          </p>
                        </div>
                      )}
                      {live.kind === "env" && (
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label htmlFor={`session-resource-${i}-env-name`} className="text-xs text-fg-muted block mb-0.5">Name <span className="text-danger">*</span></label>
                            <input
                              id={`session-resource-${i}-env-name`}
                              {...register(`resources.${i}.name`)}
                              className={inputCls}
                              placeholder="ENV_VAR_NAME"
                            />
                          </div>
                          <div>
                            <label htmlFor={`session-resource-${i}-env-value`} className="text-xs text-fg-muted block mb-0.5">Value <span className="text-danger">*</span></label>
                            <div className="relative">
                              <input
                                id={`session-resource-${i}-env-value`}
                                type={revealedSecrets.has(`${i}:value`) ? "text" : "password"}
                                {...register(`resources.${i}.value`)}
                                className={`${inputCls} pr-12`}
                                placeholder="value"
                              />
                              {live.value && (
                                <button
                                  type="button"
                                  onClick={() => toggleReveal(`${i}:value`)}
                                  className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-0 sm:min-h-0 px-1 text-xs text-fg-subtle hover:text-fg"
                                  aria-label="Toggle value visibility"
                                >
                                  {revealedSecrets.has(`${i}:value`) ? "hide" : "show"}
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <div className="flex flex-wrap gap-2 mt-2">
              <button type="button" onClick={() => addResource("github")} className="inline-flex items-center justify-center min-h-11 sm:min-h-0 text-xs px-2.5 py-1.5 border border-border rounded-md hover:bg-bg-surface text-fg-muted hover:text-fg">+ GitHub repo</button>
              <button type="button" onClick={() => addResource("file")} className="inline-flex items-center justify-center min-h-11 sm:min-h-0 text-xs px-2.5 py-1.5 border border-border rounded-md hover:bg-bg-surface text-fg-muted hover:text-fg">+ File</button>
              <button type="button" onClick={() => addResource("memory_store")} className="inline-flex items-center justify-center min-h-11 sm:min-h-0 text-xs px-2.5 py-1.5 border border-border rounded-md hover:bg-bg-surface text-fg-muted hover:text-fg">+ Memory store</button>
              <button type="button" onClick={() => addResource("env")} className="inline-flex items-center justify-center min-h-11 sm:min-h-0 text-xs px-2.5 py-1.5 border border-border rounded-md hover:bg-bg-surface text-fg-muted hover:text-fg">+ Env var</button>
            </div>
          </div>
        </div>
      </Modal>
    </DataTable>
  );
}

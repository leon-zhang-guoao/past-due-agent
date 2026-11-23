import type { SkillReferencesPage } from "@open-managed-agents/api-types";
import { useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { DownloadIcon, RefreshCwIcon, TrashIcon } from "lucide-react";
import { ApiError, getActiveTenantId, useApi } from "../lib/api";
import { formatLocalDateTime } from "../lib/format";
import { toast } from "sonner";
import { useApiQuery } from "../lib/useApiQuery";
import { Modal } from "../components/Modal";
import { GithubSkillImport } from "../components/GithubSkillImport";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PopoverContent } from "@/components/ui/popover";
import { DataTable, type ColumnDef } from "../components/DataTable";
import { FacetedFilter } from "../components/FacetedFilter";
import { FilterChip } from "../components/FilterChip";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { ResourceVisibilityControl } from "../components/ResourceVisibilityControl";
import { useResourcePermissions, type ResourceAccessFields } from "../hooks/useResourcePermissions";

/* ---------- types ---------- */

interface Skill extends ResourceAccessFields {
  id: string;
  display_title: string;
  name: string;
  description: string;
  source: "anthropic" | "custom";
  tags?: string[];
  retired?: boolean;
  latest_version: string;
  created_at: string;
  governance?: {
    status: "available" | "blocked";
    risk_tier: "BLOCK" | "T1" | "T2" | "T3";
    checksum: string;
    findings: GovernanceFinding[];
    eval_suite?: {
      status: "generated";
      test_cases: Array<{
        id: string;
        language: string;
        query: string;
        expected: "trigger" | "no_trigger" | "ambiguous";
      }>;
    };
  };
  created_by?: {
    type: "user" | "api_key" | "service" | "system";
    id: string;
    name?: string | null;
    email?: string | null;
  };
}

interface GovernanceFinding {
  severity: "critical" | "high" | "medium";
  file: string;
  line?: number;
  message: string;
  suggestion: string;
}

interface SkillFile {
  filename: string;
  content: string;
  encoding?: "utf8" | "base64";
}

interface VersionSummary {
  version: string;
  created_at: string;
}

interface VersionDetail {
  version: string;
  created_at: string;
  files: SkillFile[];
}

type SourceValue = "any" | "anthropic" | "custom";

const SOURCE_OPTIONS: { value: SourceValue; label: string }[] = [
  { value: "any", label: "All" },
  { value: "anthropic", label: "Anthropic" },
  { value: "custom", label: "Custom" },
];

const SUGGESTED_TAGS = ["Engineering", "Business", "Analysis", "Research", "Writing", "Design", "Productivity"];
const UNTAGGED = ""; // An empty string cannot be a saved tag.
const TAG_LIMIT = 10;
const TAG_STYLE = "rounded-full bg-bg-surface px-2 py-0.5 text-xs text-fg-muted break-all";

function SkillTagEditor({ tags, knownTags, onSave }: {
  tags: string[];
  knownTags: string[];
  onSave: (tags: string[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const suggested = new Map([...knownTags, ...SUGGESTED_TAGS].map((tag) => [tag.toLowerCase(), tag]));
  const typed = input.trim();
  const typedTag = suggested.get(typed.toLowerCase()) ?? typed;
  const canAdd = (tag: string) =>
    !!draft && draft.length < TAG_LIMIT && !!tag && !draft.some((item) => item.toLowerCase() === tag.toLowerCase());
  const addTag = (tag: string) => {
    if (draft && canAdd(tag)) setDraft([...draft, tag]);
    setInput("");
  };

  return (
    <section aria-label="Skill tags" className="space-y-2">
      <h3 className="text-xs text-fg-muted">Tags</h3>
      <div className="flex flex-wrap items-center gap-1.5">
        {(draft ?? tags).map((tag) => draft ? (
          <button key={tag} type="button" className={TAG_STYLE} aria-label={`Remove ${tag}`} disabled={saving}
            onClick={() => setDraft(draft.filter((item) => item !== tag))}>
            {tag} ×
          </button>
        ) : <span key={tag} className={TAG_STYLE}>{tag}</span>)}
        {!draft && tags.length === 0 && <span className="text-sm text-fg-muted">Untagged</span>}
        {!draft && <Button size="sm" variant="ghost" onClick={() => setDraft(tags)}>Edit tags</Button>}
      </div>
      {draft && (
        <>
          <div className="flex flex-wrap gap-1.5" aria-label="Suggested tags">
            {SUGGESTED_TAGS.map((tag) => (
              <Button key={tag} size="sm" variant="outline" disabled={saving || !canAdd(tag)} onClick={() => addTag(tag)}>
                + {tag}
              </Button>
            ))}
          </div>
          <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); addTag(typedTag); }}>
            <Input aria-label="Tag name" placeholder="Find or create a tag" list="skill-tag-suggestions"
              maxLength={32} value={input} onChange={(event) => setInput(event.target.value)}
              disabled={saving || draft.length >= TAG_LIMIT} />
            <datalist id="skill-tag-suggestions">
              {[...suggested.values()].filter(canAdd).map((tag) => <option key={tag} value={tag} />)}
            </datalist>
            <Button type="submit" size="sm" variant="outline" disabled={saving || !canAdd(typedTag)}>Add</Button>
          </form>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={saving} onClick={async () => {
              setSaving(true);
              try {
                await onSave(canAdd(typedTag) ? [...draft, typedTag] : draft);
                setDraft(null);
                setInput("");
              } catch {
                // The API surfaces the error. Keep the draft available to retry.
              } finally {
                setSaving(false);
              }
            }}>{saving ? "Saving…" : "Save tags"}</Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setDraft(null); setInput(""); }}>Cancel</Button>
            <span className="text-xs text-fg-muted">{draft.length}/{TAG_LIMIT} tags</span>
          </div>
        </>
      )}
    </section>
  );
}

/* ---------- constants ---------- */

// Mirrors the default UPLOAD_MAX_BYTES on the server (apps/main/src/quotas.ts).
// Self-hosters who raised the server limit will lose this client-side
// pre-rejection but the server will still enforce; that's an acceptable
// degradation for an unusual config.
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function isZipFile(file: File): boolean {
  const name = file.name.toLowerCase();
  return (
    name.endsWith(".zip") ||
    file.type === "application/zip" ||
    file.type === "application/x-zip-compressed"
  );
}

interface SkillEvalAgentTemplate {
  id: string;
  name: string;
  model: string | { id: string; speed?: string };
  system?: string | null;
  _oma?: {
    harness?: string;
    runtime_binding?: { runtime_id: string; acp_agent_id: string };
  };
  skills?: Array<{ skill_id?: string }>;
}

interface SkillEvalEnvironment {
  id: string;
  name: string;
  status?: string;
}

function creatorLabel(skill: Skill): string {
  const creator = skill.created_by;
  if (!creator) return skill.source === "anthropic" ? "Anthropic" : "Unknown";
  if (creator.type === "system" && creator.id === "anthropic") return "Anthropic";
  if (creator.type === "api_key") return creator.name?.trim() || "API key";
  if (creator.type === "service") return creator.name?.trim() || "Service";
  return creator.name?.trim() || creator.email?.trim() || creator.id;
}

const GOVERNANCE_GROUPS = [
  { severity: "critical" as const, label: "Must fix before upload", tier: "BLOCK" },
  { severity: "high" as const, label: "Upload allowed; security review recommended", tier: "T1" },
  { severity: "medium" as const, label: "Upload allowed; restrict access where possible", tier: "T2" },
];

interface UploadErrorDetails {
  message: string;
  findings?: GovernanceFinding[];
}

function uploadErrorDetails(error: unknown): UploadErrorDetails {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== "object") {
    return { message: error instanceof Error ? error.message : "Upload failed" };
  }

  const governance = (error.body as { governance?: { findings?: GovernanceFinding[] } }).governance;
  return { message: error.message, ...(governance?.findings?.length ? { findings: governance.findings } : {}) };
}

function UploadErrorPanel({ error }: { error: UploadErrorDetails }) {
  const [expanded, setExpanded] = useState<Record<GovernanceFinding["severity"], boolean>>({
    critical: true,
    high: false,
    medium: false,
  });

  if (!error.findings?.length) {
    return <div className="text-sm text-danger bg-danger-subtle border border-danger/30 rounded-lg px-3 py-2">{error.message}</div>;
  }

  return (
    <section className="text-sm text-danger bg-danger-subtle border border-danger/30 rounded-lg overflow-hidden">
      <div className="px-3 py-2 border-b border-danger/20 font-medium">{error.message}</div>
      <div className="divide-y divide-danger/20">
        {GOVERNANCE_GROUPS.map((group) => {
          const findings = error.findings!.filter((finding) => finding.severity === group.severity);
          if (findings.length === 0) return null;
          const isExpanded = expanded[group.severity];
          return (
            <section key={group.severity}>
              <button
                type="button"
                className="w-full px-3 py-2 flex items-center justify-between gap-3 text-left hover:bg-danger/5"
                onClick={() => setExpanded((current) => ({ ...current, [group.severity]: !current[group.severity] }))}
                aria-expanded={isExpanded}
              >
                <span className="font-medium">{group.tier} · {group.label} ({findings.length})</span>
                <span className="text-xs">{isExpanded ? "Collapse" : "Expand"}</span>
              </button>
              {isExpanded && (
                <ol className="px-3 pb-3 space-y-2 max-h-72 overflow-y-auto">
                  {findings.map((finding, index) => (
                    <li key={`${finding.file}-${finding.line ?? index}`} className="rounded border border-danger/20 bg-bg-surface px-2 py-2 grid grid-cols-[auto_1fr] gap-x-2">
                      <span className="font-mono text-xs text-fg-subtle">#{index + 1}</span>
                      <div className="min-w-0 space-y-1">
                        <p className="font-mono text-xs text-fg-muted break-all">{finding.file}{finding.line ? `:${finding.line}` : ""}</p>
                        <p>{finding.message}</p>
                        <p className="text-fg-muted">Recommendation: {finding.suggestion}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          );
        })}
      </div>
    </section>
  );
}

/* ---------- component ---------- */

function SkillReferencesDialog({ skill, blocked, onClose }: { skill: Skill; blocked: boolean; onClose: () => void }) {
  const [offset, setOffset] = useState(0);
  const { data, isFetching, error } = useApiQuery<SkillReferencesPage>(
    `/v1/skills/${encodeURIComponent(skill.id)}/references`,
    { offset: String(offset) },
    { quiet: true },
  );
  return (
    <Modal
      open
      onClose={onClose}
      title={`References to ${skill.display_title || skill.name}`}
      subtitle="Agent versions and Session snapshots that use this Skill"
      maxWidth="max-w-2xl"
    >
      <div className="space-y-4">
        {blocked && <p role="status" className="text-sm text-warning">
          This Skill is retained for pinned configurations. Replace or remove it in current Agent configurations and publish a new version. Historical configurations and Session snapshots keep their own versions.
        </p>}
        {error ? (
          <p role="alert" className="text-sm text-danger">{error.message}</p>
        ) : !data || isFetching ? (
          <p role="status" className="text-sm text-fg-muted">Loading references…</p>
        ) : data.data.length === 0 ? (
          <p className="text-sm text-fg-muted">
            {blocked
              ? "No references are visible. A configuration you cannot access may still reference this Skill."
              : "No Agent or Session references are visible."}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {data.data.map((reference) => {
              const id = encodeURIComponent(reference.id);
              const href = reference.kind === "agent"
                ? `/agents/${id}?skill_reference_version=${reference.agent_version}`
                : `/sessions/${id}`;
              const version = reference.agent_version === null ? "" : ` · Agent v${reference.agent_version}`;
              const state = reference.kind === "agent"
                ? reference.current ? "Current version" : "Historical version"
                : reference.status;
              return (
                <li key={`${reference.kind}:${reference.id}:${reference.agent_version}:${reference.skill_version}`} className="py-2 text-sm">
                  <Link to={href} className="font-medium text-info hover:underline">
                    {reference.name || reference.id}
                  </Link>
                  <p className="text-xs text-fg-muted">
                    {reference.kind === "agent" ? "Agent" : "Session"}{version} · {state}
                    {reference.archived && " · Archived"} · {reference.skill_version ? `Skill version ${reference.skill_version}` : "Skill version unavailable"}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        {!isFetching && !error && !!data?.unattributed_retained_versions?.length && (
          <p className="text-sm text-warning">
            Retained versions with no traceable configuration source: {data.unattributed_retained_versions.join(", ")}.
          </p>
        )}
        <div className="flex justify-end gap-2">
          {offset > 0 && <Button variant="outline" disabled={isFetching} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</Button>}
          {data?.next_offset != null && <Button variant="outline" disabled={isFetching} onClick={() => setOffset(data.next_offset!)}>Next</Button>}
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </div>
    </Modal>
  );
}

export function SkillsList() {
  const permissions = useResourcePermissions();
  const { api } = useApi();
  const navigate = useNavigate();

  /* Server-driven filter state. `source` flows into skillsParams below
   * → useApiQuery reruns when params change → list reflects exactly
   * what the server returned (no client-side split on s.source). */
  const [source, setSource] = useState<SourceValue>("any");
  const skillsParams = useMemo(
    () => (source !== "any" ? { source } : {}),
    [source],
  );

  /* list state — TQ owns the fetch lifecycle. `load()` becomes
   * `refetch`, which kicks off a background refetch that leaves
   * the prior items on screen until the new payload lands. */
  const {
    data: skillsRes,
    isLoading: loading,
    refetch: refetchSkills,
  } = useApiQuery<{ data: Skill[] }>("/v1/skills", skillsParams);
  const skills = skillsRes?.data ?? [];
  const [search, setSearch] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const catalogTags = new Map<string, string>();
  for (const tag of [...skills.flatMap((skill) => skill.tags ?? []), ...selectedTags]) {
    if (tag && !catalogTags.has(tag.toLowerCase())) catalogTags.set(tag.toLowerCase(), tag);
  }
  const tagOptions = [
    { value: UNTAGGED, label: "Untagged" },
    ...[...catalogTags].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
  const selectedTagKeys = selectedTags.map((tag) => tag.toLowerCase());
  const query = search.trim().toLowerCase();
  const visibleSkills = skills.filter((skill) => {
    const tags = skill.tags ?? [];
    const matchesTag = selectedTagKeys.length === 0 || (tags.length === 0
      ? selectedTagKeys.includes(UNTAGGED)
      : tags.some((tag) => selectedTagKeys.includes(tag.toLowerCase())));
    return matchesTag && (!query || [skill.display_title, skill.name, skill.description, ...tags]
      .some((field) => field?.toLowerCase().includes(query)));
  });
  const load = () => {
    void refetchSkills();
  };

  /* create dialog */
  const [showCreate, setShowCreate] = useState(false);
  const [showGithubImport, setShowGithubImport] = useState(false);
  const [githubImportSkillId, setGithubImportSkillId] = useState<string | undefined>();
  const [createTitle, setCreateTitle] = useState("");
  const [createVisibility, setCreateVisibility] = useState<"private" | "workspace">("private");
  const [createZip, setCreateZip] = useState<File | null>(null);
  const [createUploading, setCreateUploading] = useState(false);
  const [createDragOver, setCreateDragOver] = useState(false);
  const [createError, setCreateError] = useState<UploadErrorDetails | null>(null);
  const createInputRef = useRef<HTMLInputElement>(null);

  /* detail dialog */
  const [references, setReferences] = useState<{ skill: Skill; blocked: boolean } | null>(null);
  const [retirementSaving, setRetirementSaving] = useState(false);
  const [detail, setDetail] = useState<Skill | null>(null);
  const [detailFiles, setDetailFiles] = useState<SkillFile[]>([]);
  const [detailVersions, setDetailVersions] = useState<VersionSummary[]>([]);
  const [viewedVersion, setViewedVersion] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [downloadingVersion, setDownloadingVersion] = useState<string | null>(null);
  const [showSkillEval, setShowSkillEval] = useState(false);
  const [skillEvalMode, setSkillEvalMode] = useState<"isolation" | "coexistence">("isolation");
  const [skillEvalAgentId, setSkillEvalAgentId] = useState("");
  const [skillEvalEnvironmentId, setSkillEvalEnvironmentId] = useState("");
  const [skillEvalLaunching, setSkillEvalLaunching] = useState(false);
  const [skillEvalError, setSkillEvalError] = useState("");

  /* new version sub-form inside detail */
  const [showNewVersion, setShowNewVersion] = useState(false);
  const [nvZip, setNvZip] = useState<File | null>(null);
  const [nvUploading, setNvUploading] = useState(false);
  const [nvDragOver, setNvDragOver] = useState(false);
  const [nvError, setNvError] = useState<UploadErrorDetails | null>(null);
  const nvInputRef = useRef<HTMLInputElement>(null);

  const { data: skillEvalAgents } = useApiQuery<{ data: SkillEvalAgentTemplate[] }>(
    showSkillEval ? "/v1/agents" : null,
    { limit: "200", status: "active" },
  );
  const { data: skillEvalEnvironments } = useApiQuery<{ data: SkillEvalEnvironment[] }>(
    showSkillEval ? "/v1/environments" : null,
    { limit: "100", status: "active" },
  );

  /* ---- loaders ---- */

  /* ---- create ---- */

  const resetCreate = () => {
    setCreateTitle("");
    setCreateVisibility("private");
    setCreateZip(null);
    setCreateError(null);
    setCreateDragOver(false);
    if (createInputRef.current) createInputRef.current.value = "";
  };

  // Validate file synchronously and set state. Returns true on success
  // so callers can know whether to clear the surrounding drop-zone state.
  const acceptCreateZip = (file: File): boolean => {
    if (!isZipFile(file)) {
      setCreateError({ message: `"${file.name}" is not a .zip file` });
      return false;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setCreateError({ message: `Zip is ${formatBytes(file.size)}, exceeds the ${formatBytes(MAX_UPLOAD_BYTES)} upload limit` });
      return false;
    }
    setCreateError(null);
    setCreateZip(file);
    return true;
  };

  const doCreate = async () => {
    if (!createZip || !permissions.canCreate("skill")) return;
    setCreateError(null);
    setCreateUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", createZip);
      fd.append("visibility", createVisibility);
      // Empty string here would override the server-side fallback to the
      // SKILL.md frontmatter name; only send when the user actually typed
      // something.
      if (createTitle.trim()) fd.append("display_title", createTitle.trim());
      await api("/v1/skills/upload", { method: "POST", body: fd });
      setShowCreate(false);
      resetCreate();
      load();
    } catch (error) {
      setCreateError(uploadErrorDetails(error));
    } finally {
      setCreateUploading(false);
    }
  };

  /* ---- detail ---- */

  const openDetail = async (skill: Skill) => {
    setDetail(skill);
    setDetailLoading(true);
    setShowNewVersion(false);
    setNvError(null);
    setNvZip(null);
    try {
      const [versionDetail, versionsRes] = await Promise.all([
        api<VersionDetail>(
          `/v1/skills/${skill.id}/versions/${skill.latest_version}`
        ),
        api<{ data: VersionSummary[] }>(`/v1/skills/${skill.id}/versions`),
      ]);
      setDetailFiles(versionDetail.files || []);
      setDetailVersions(versionsRes.data || []);
      setViewedVersion(versionDetail.version);
    } catch {
      setDetailFiles([]);
      setDetailVersions([]);
      setViewedVersion(null);
    }
    setDetailLoading(false);
  };

  const closeDetail = () => {
    setDetail(null);
    setDetailFiles([]);
    setDetailVersions([]);
    setViewedVersion(null);
    setShowNewVersion(false);
    setShowSkillEval(false);
    setNvZip(null);
    setNvError(null);
  };

  const launchSkillEval = async () => {
    if (!permissions.canUse("skill", detail) || !permissions.canCreate("agent")) return;
    if (!detail?.governance?.eval_suite || !skillEvalAgentId || !skillEvalEnvironmentId) return;
    const template = (skillEvalAgents?.data ?? []).find((agent) => agent.id === skillEvalAgentId);
    if (!template) return;
    if (skillEvalMode === "coexistence" && !template.skills?.some((skill) => skill.skill_id === detail.id)) {
      setSkillEvalError(detail.retired
        ? "Choose an Agent that already uses this Skill."
        : "Coexistence testing requires the selected Agent to have this Skill attached. Choose an Agent that uses this Skill, or switch to isolation mode.");
      return;
    }

    setSkillEvalError("");
    setSkillEvalLaunching(true);
    let scenarioAgentId: string | undefined;
    try {
      let agentId = template.id;
      if (skillEvalMode === "isolation") {
        const scenario = await api<{ id: string }>("/v1/agents", {
          method: "POST",
          body: JSON.stringify({
            name: `OMA Skill Eval · ${detail.name} · ${new Date().toISOString()}`,
            model: template.model,
            system: template.system || `Follow the ${detail.name} Skill when it applies.`,
            ...(template._oma?.harness ? { harness: template._oma.harness } : {}),
            ...(template._oma?.runtime_binding ? { runtime_binding: template._oma.runtime_binding } : {}),
            // Isolation deliberately omits tools, MCP, callable agents, and Vault bindings.
            tools: [],
            skills: [{ skill_id: detail.id, type: "prompt" }],
            metadata: { evaluation: { ownership: "scenario_owned", kind: "skill_isolation", skill_id: detail.id } },
          }),
        });
        scenarioAgentId = scenario.id;
        agentId = scenario.id;
      }

      const result = await api<{ run_id: string }>("/v1/evals/runs", {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId,
          environment_id: skillEvalEnvironmentId,
          test_set: { name: `${detail.name} generated eval suite`, version: detail.latest_version, source: "oma-skill-governance" },
          metadata: {
            skill_eval: "true",
            skill_id: detail.id,
            skill_version: detail.latest_version,
            skill_eval_mode: skillEvalMode,
            evaluation_status: "executed_needs_assertion",
            ...(scenarioAgentId ? { scenario_owned_agent_id: scenarioAgentId } : {}),
          },
          tasks: detail.governance.eval_suite.test_cases.map((testCase) => ({
            id: `skill-${detail.id}-${testCase.id}`,
            tags: ["skill-eval", testCase.expected, skillEvalMode],
            messages: [testCase.query],
            trials: 1,
          })),
        }),
      });
      setShowSkillEval(false);
      toast.success(`Started ${detail.governance.eval_suite.test_cases.length} ${skillEvalMode} eval sessions`);
      navigate(`/evals/${result.run_id}`);
    } catch (error) {
      if (scenarioAgentId) {
        await api(`/v1/agents/${scenarioAgentId}/archive`, { method: "POST" }).catch(() => undefined);
      }
      setSkillEvalError(error instanceof Error ? error.message : "Unable to start Skill evaluation");
    } finally {
      setSkillEvalLaunching(false);
    }
  };

  const viewVersion = async (version: string) => {
    if (!detail || version === viewedVersion) return;
    setDetailLoading(true);
    try {
      const versionDetail = await api<VersionDetail>(
        `/v1/skills/${detail.id}/versions/${version}`,
      );
      setDetailFiles(versionDetail.files || []);
      setViewedVersion(versionDetail.version);
    } finally {
      setDetailLoading(false);
    }
  };

  const downloadVersion = async (version: string) => {
    if (!detail) return;
    setDownloadingVersion(version);
    try {
      const activeTenant = getActiveTenantId();
      const response = await fetch(
        `/v1/skills/${detail.id}/versions/${version}/download`,
        {
          credentials: "include",
          headers: activeTenant ? { "x-active-tenant": activeTenant } : {},
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        const message = (body as { error?: string }).error || `HTTP ${response.status}`;
        throw new Error(message);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${detail.name || detail.id}-v${version}.zip`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(
        `Download failed: ${error instanceof Error ? error.message : "network error"}`,
      );
    } finally {
      setDownloadingVersion(null);
    }
  };

  /* ---- new version ---- */

  const startNewVersion = () => {
    setNvError(null);
    setNvZip(null);
    setNvDragOver(false);
    if (nvInputRef.current) nvInputRef.current.value = "";
    setShowNewVersion(true);
  };

  const acceptNvZip = (file: File): boolean => {
    if (!isZipFile(file)) {
      setNvError({ message: `"${file.name}" is not a .zip file` });
      return false;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setNvError({ message: `Zip is ${formatBytes(file.size)}, exceeds the ${formatBytes(MAX_UPLOAD_BYTES)} upload limit` });
      return false;
    }
    setNvError(null);
    setNvZip(file);
    return true;
  };

  const doNewVersion = async () => {
    if (!detail || !nvZip || !permissions.canUpdate("skill", detail)) return;
    setNvError(null);
    setNvUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", nvZip);
      await api(`/v1/skills/${detail.id}/versions/upload`, {
        method: "POST",
        body: fd,
      });
      setShowNewVersion(false);
      setNvZip(null);
      /* refresh both the list and this detail */
      load();
      const refreshed = await api<Skill>(`/v1/skills/${detail.id}`);
      openDetail(refreshed);
    } catch (error) {
      setNvError(uploadErrorDetails(error));
    } finally {
      setNvUploading(false);
    }
  };

  const changeRetirement = async (skill: Skill) => {
    if (!permissions.canUpdate("skill", skill) || skill.source !== "custom") return;
    const retired = !skill.retired;
    setRetirementSaving(true);
    try {
      const saved = await api<{ retired: boolean }>(`/v1/skills/${encodeURIComponent(skill.id)}/retirement`, {
        method: "PUT",
        body: JSON.stringify({ retired }),
      });
      setDetail((current) => current?.id === skill.id ? { ...current, retired: saved.retired } : current);
      load();
    } catch {
      // useApi displays the server error.
    } finally {
      setRetirementSaving(false);
    }
  };

  /* ---- delete ---- */

  // Destructive lifecycle actions stay in the row action menu. Opening a
  // Skill itself is deliberately read-only.
  const deleteSkillById = async (skill: Skill) => {
    if (!permissions.canDelete("skill", skill) || skill.source === "anthropic") return;
    const name = skill.display_title || skill.name;
    if (!confirm(`Delete ${name}? Skills retained by pinned configurations cannot be deleted. This action cannot be undone.`)) return;
    try {
      await api(`/v1/skills/${encodeURIComponent(skill.id)}`, { method: "DELETE", quiet: true });
      load();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setReferences({ skill, blocked: true });
      } else {
        toast.error(error instanceof Error ? error.message : "Unable to delete Skill");
      }
    }
  };

  /* ---- helpers ---- */

  const inputCls =
    "w-full border border-border rounded-lg px-3 py-2 min-h-11 sm:min-h-0 text-sm outline-none focus:border-border-strong transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] bg-bg text-fg";

  // TanStack column defs. Single table for both Anthropic built-in + custom
  // skills; the Source column lets the user tell them apart at a glance.
  // No click sort / no per-column filter — Source filter chip drives the
  // server `source` param instead.
  const columns = useMemo<ColumnDef<Skill>[]>(
    () => [
      { id: "visibility", header: "Visibility", cell: ({ row }) => <ResourceVisibilityControl resource={row.original} /> },
      {
        id: "name",
        accessorKey: "display_title",
        header: "Name",
        cell: ({ row }) => (
          <div className="min-w-0">
            <div className="font-medium text-fg truncate">
              {row.original.display_title || row.original.name}
            </div>
            <div className="text-xs text-fg-subtle font-mono truncate">
              {row.original.source === "anthropic" ? row.original.name : row.original.id}
            </div>
            {row.original.retired && <span className="text-xs text-warning">Retired</span>}
            {!!row.original.tags?.length && (
              <div className="mt-1 flex flex-wrap gap-1">
                {row.original.tags.map((tag) => <span key={tag} className={TAG_STYLE}>{tag}</span>)}
              </div>
            )}
          </div>
        ),
        enableHiding: false,
      },
      {
        id: "description",
        accessorKey: "description",
        header: "Description",
        cell: ({ row }) => (
          <span className="text-fg-muted">{row.original.description}</span>
        ),
      },
      {
        id: "source",
        accessorKey: "source",
        header: "Source",
        cell: ({ row }) =>
          row.original.source === "anthropic" ? (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-warning-subtle text-warning">
              built-in
            </span>
          ) : (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-bg-surface text-fg-muted">
              custom
            </span>
          ),
      },
      {
        id: "version",
        accessorFn: (s) => s.latest_version,
        header: "Version",
        cell: ({ row }) => (
          <span className="text-fg-muted">v{row.original.latest_version}</span>
        ),
      },
      {
        id: "createdBy",
        accessorFn: (s) => creatorLabel(s),
        header: "Created by",
        cell: ({ row }) => (
          <span
            className="block max-w-48 truncate text-fg-muted"
            title={creatorLabel(row.original)}
          >
            {creatorLabel(row.original)}
          </span>
        ),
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
        id: "actions",
        header: "",
        cell: ({ row }) => {
          const s = row.original;
          // Anthropic built-in skills aren't user-editable; render the
          // item as disabled so the menu layout stays uniform across
          // rows but the user can't trigger a 4xx.
          const isBuiltIn = s.source === "anthropic";
          return (
            <RowActionsMenu
              label={`Actions for ${s.display_title || s.name}`}
              actions={[
                {
                  label: "Update skill",
                  icon: <RefreshCwIcon className="size-4" />,
                  disabled: isBuiltIn || !permissions.canUpdate("skill", s),
                  onSelect: () => {
                    void (async () => {
                      await openDetail(s);
                      startNewVersion();
                    })();
                  },
                },
                {
                  label: "Delete",
                  icon: <TrashIcon className="size-4" />,
                  destructive: true,
                  disabled: isBuiltIn || !permissions.canDelete("skill", s),
                  onSelect: () => {
                    void deleteSkillById(s);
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
    [permissions, api, load],
  );

  // Active-filter chip displays — kept undefined when matching the default
  // so the chip reads "Source ▾" rather than "Source: All ▾". The clear-X
  // only renders when the chip is in non-default state.
  const sourceDisplay =
    source === "any" ? undefined : SOURCE_OPTIONS.find((o) => o.value === source)?.label;

  const filters = (<>
    <FilterChip
      label="Source"
      active={source !== "any"}
      display={sourceDisplay}
      onClear={() => setSource("any")}
    >
      <PopoverContent
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className="w-48 p-0"
      >
        <FacetedFilter
          options={SOURCE_OPTIONS}
          value={source}
          onValueChange={(v) => setSource(v as SourceValue)}
          searchPlaceholder="Source..."
        />
      </PopoverContent>
    </FilterChip>
    <FilterChip
      label="Tags"
      active={selectedTags.length > 0}
      display={selectedTags.length > 1 ? `${selectedTags.length} selected` : selectedTags[0] === UNTAGGED ? "Untagged" : selectedTags[0]}
      onClear={() => setSelectedTags([])}
    >
      <PopoverContent align="start" sideOffset={4} collisionPadding={8} className="w-56 p-0">
        <FacetedFilter
          options={tagOptions}
          value=""
          onValueChange={() => {}}
          selectedValues={selectedTagKeys}
          onToggleValue={(key) => setSelectedTags((current) => current.some((tag) => tag.toLowerCase() === key)
            ? current.filter((tag) => tag.toLowerCase() !== key)
            : [...current, catalogTags.get(key) ?? key])}
          searchPlaceholder="Find a tag…"
        />
      </PopoverContent>
    </FilterChip>
  </>);

  // Built-in (anthropic) skills aren't user-editable; click on those rows
  // is a no-op so we don't open a half-empty detail dialog that would 404
  // on its version fetches.
  const handleRowClick = (s: Skill) => {
    if (s.source === "custom") openDetail(s);
  };

  /* ---- render ---- */

  return (
    <DataTable<Skill>
      subtitle="Manage pre-built and custom skills for your agents."
      createLabel="+ New skill"
      onCreate={permissions.canCreate("skill") ? () => setShowCreate(true) : undefined}
      filters={filters}
      searchPlaceholder="Search skills…"
      searchValue={search}
      onSearchChange={setSearch}
      data={visibleSkills}
      loading={loading}
      getRowId={(s) => s.id}
      onRowClick={handleRowClick}
      columns={columns}
      emptyTitle={query || selectedTags.length ? "No matching skills" : "No skills yet"}
      emptyKind="skill"
      emptySubtitle={query || selectedTags.length ? "Try a different search or clear the tag filter." : "Create a skill to give your agents domain expertise."}
      emptyAction={!query && !selectedTags.length && permissions.canCreate("skill") && <Button onClick={() => setShowCreate(true)}>+ New skill</Button>}
    >
      <GithubSkillImport open={showGithubImport} skillId={githubImportSkillId} onClose={() => { setShowGithubImport(false); setGithubImportSkillId(undefined); }} onInstalled={() => { load(); if (githubImportSkillId) void api<Skill>(`/v1/skills/${githubImportSkillId}`).then(openDetail); }} />
      {/* ===== Create Dialog ===== */}
      <Modal
        open={showCreate && permissions.canCreate("skill")}
        onClose={() => {
          if (createUploading) return;
          setShowCreate(false);
          resetCreate();
        }}
        title="Upload Custom Skill"
        subtitle="Upload an Anthropic-style skill folder packaged as a .zip."
        maxWidth="max-w-xl"
        footer={
          <>
            <Button variant="outline" disabled={createUploading} onClick={() => { setShowCreate(false); resetCreate(); setGithubImportSkillId(undefined); setShowGithubImport(true); }}>Install from GitHub</Button>
            <Button
              variant="ghost"
              disabled={createUploading}
              onClick={() => {
                setShowCreate(false);
                resetCreate();
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={doCreate}
              disabled={!createZip || createUploading}
              loading={createUploading}
              loadingLabel="Uploading..."
            >
              Upload
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {createError && (
            <UploadErrorPanel error={createError} />
          )}

          {/* Drop zone */}
          <DropZone
            file={createZip}
            dragOver={createDragOver}
            onDragOver={(over) => setCreateDragOver(over)}
            onFile={(f) => acceptCreateZip(f)}
            onClear={() => {
              setCreateZip(null);
              if (createInputRef.current) createInputRef.current.value = "";
            }}
            inputRef={createInputRef}
            disabled={createUploading}
          />

          {/* Display Title (optional override) */}
          <div>
            <label className="text-sm text-fg-muted block mb-1">
              Display Title{" "}
              <span className="text-fg-subtle">
                (optional — falls back to SKILL.md <code>name</code>)
              </span>
            </label>
            <input
              value={createTitle}
              onChange={(e) => setCreateTitle(e.target.value)}
              className={inputCls}
              placeholder="Leave blank to use the skill's own name"
              disabled={createUploading}
            />
          </div>

          <div>
            <label className="text-sm text-fg-muted block mb-1" htmlFor="new-skill-visibility">Visibility</label>
            <select id="new-skill-visibility" value={createVisibility} onChange={(event) => setCreateVisibility(event.target.value as "private" | "workspace")} disabled={createUploading} className={inputCls}>
              <option value="private">Private</option>
              <option value="workspace">Workspace</option>
            </select>
            <p className="mt-1 text-xs text-fg-subtle">Choose sharing when uploading. After creation, only a workspace admin or owner can change it in Permissions.</p>
          </div>

          <p className="text-xs text-fg-subtle">
            The zip must contain <code>SKILL.md</code> at the root, or one
            top-level folder containing it (the common case when you
            <code> zip -r my-skill.zip my-skill</code>).
          </p>
        </div>
      </Modal>

      {references && <SkillReferencesDialog key={references.skill.id} {...references} onClose={() => setReferences(null)} />}

      {/* ===== Detail Dialog ===== */}
      <Modal
        open={!!detail}
        onClose={closeDetail}
        title={detail?.display_title || detail?.name || ""}
        subtitle={
          detail ? `${detail.id} · v${viewedVersion ?? detail.latest_version}` : ""
        }
        maxWidth="max-w-2xl"
        footer={
          <>
            {detail?.source === "custom" && permissions.canUpdate("skill", detail) && (
              <Button variant="outline" disabled={retirementSaving} onClick={() => void changeRetirement(detail)}>
                {detail.retired ? "Restore skill" : "Retire skill"}
              </Button>
            )}
            {detail?.source === "custom" && (
              <Button variant="outline" onClick={() => setReferences({ skill: detail, blocked: false })}>View references</Button>
            )}
            <Button variant="ghost" onClick={closeDetail}>Close</Button>
          </>
        }
      >
        {detailLoading ? (
          <div className="text-fg-subtle text-sm py-8 text-center">
            Loading...
          </div>
        ) : detail ? (
          <div className="space-y-5">
            {detail.retired && <p role="status" className="text-sm text-warning">
              Retired. Existing Agent configurations and Sessions can still use their pinned versions.
            </p>}
            {/* Metadata */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-xs text-fg-muted block mb-0.5">
                  Display Title
                </label>
                <p className="text-sm font-medium">
                  {detail.display_title}
                </p>
              </div>
              <div>
                <label className="text-xs text-fg-muted block mb-0.5">
                  Name
                </label>
                <p className="text-sm font-mono">
                  {detail.name}
                </p>
              </div>
              <div>
                <label className="text-xs text-fg-muted block mb-0.5">
                  Description
                </label>
                <p className="text-sm text-fg-muted">
                  {detail.description}
                </p>
              </div>
              <div>
                <label className="text-xs text-fg-muted block mb-0.5">
                  Created
                </label>
                <p className="text-sm text-fg-muted">
                  {new Date(detail.created_at).toLocaleString()}
                </p>
                <label className="text-xs text-fg-muted block mt-3 mb-0.5">
                  Created by
                </label>
                <p className="text-sm text-fg-muted" title={creatorLabel(detail)}>
                  {creatorLabel(detail)}
                </p>
              </div>
            </div>

            {permissions.canUpdate("skill", detail) ? (
              <SkillTagEditor
                key={detail.id}
                tags={detail.tags ?? []}
                knownTags={[...catalogTags.values()]}
                onSave={async (tags) => {
                  const id = detail.id;
                  const saved = await api<{ tags: string[] }>(`/v1/skills/${encodeURIComponent(id)}/tags`, {
                    method: "PATCH",
                    body: JSON.stringify({ tags }),
                  });
                  setDetail((current) => current?.id === id ? { ...current, tags: saved.tags } : current);
                  load();
                }}
              />
            ) : (
              <section aria-label="Skill tags" className="space-y-2">
                <h3 className="text-xs text-fg-muted">Tags</h3>
                <div className="flex flex-wrap gap-1.5">
                  {detail.tags?.length ? detail.tags.map((tag) => <span key={tag} className={TAG_STYLE}>{tag}</span>)
                    : <span className="text-sm text-fg-muted">Untagged</span>}
                </div>
              </section>
            )}

            {detail.governance && (
              <section className="border border-border rounded-lg p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-medium text-fg">Upload checks</h3>
                  <span className="text-xs font-medium text-fg-muted">
                    {detail.governance.status} · {detail.governance.risk_tier}
                  </span>
                </div>
                <p className="text-xs text-fg-subtle font-mono break-all">
                  SHA-256: {detail.governance.checksum}
                </p>
                {detail.governance.findings.length > 0 && (
                  <div className="space-y-3 text-xs text-fg-muted">
                    {GOVERNANCE_GROUPS.map((group) => {
                      const findings = detail.governance!.findings.filter((finding) => finding.severity === group.severity);
                      if (findings.length === 0) return null;
                      return (
                        <div key={group.severity}>
                          <p className="font-medium text-fg-muted mb-1">{group.label} ({group.tier})</p>
                          <ul className="space-y-1">
                            {findings.map((finding, index) => (
                              <li key={`${finding.file}-${finding.line ?? index}`} className="rounded border border-border bg-bg-surface px-2 py-2 space-y-1">
                                <p>{finding.file}{finding.line ? `:${finding.line}` : ""}: {finding.message}</p>
                                <p className="text-fg-subtle">Review recommendation: {finding.suggestion}</p>
                              </li>
                            ))}
                          </ul>
                        </div>
                      );
                    })}
                  </div>
                )}
                {detail.governance.eval_suite && (
                  <div>
                    <div className="flex items-center justify-between gap-3 mb-2">
                      <p className="text-xs font-medium text-fg-muted">
                        Generated eval suite ({detail.governance.eval_suite.test_cases.length} cases)
                      </p>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={!permissions.canUse("skill", detail) || !permissions.canCreate("agent")}
                        onClick={() => {
                          setSkillEvalError("");
                          if (detail.retired) setSkillEvalMode("coexistence");
                          setShowSkillEval(true);
                        }}
                      >
                        Run Eval Suite
                      </Button>
                    </div>
                    <p className="text-xs text-fg-subtle mb-2">Each case runs in its own Session. Without author assertions, results show execution evidence rather than a quality pass/fail score.</p>
                    <ul className="space-y-1 text-xs text-fg-muted">
                      {detail.governance.eval_suite.test_cases.map((testCase) => (
                        <li key={testCase.id}>
                          [{testCase.expected}] {testCase.query}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            )}

            {/* Usage hint */}
            <div>
              <label className="text-xs text-fg-muted block mb-1">
                Usage in Agent Config
              </label>
              <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-all bg-bg-surface border border-border rounded-lg p-3 text-xs font-mono leading-relaxed text-fg-muted">
{`{
  "skills": [
    {
      "type": "custom",
      "skill_id": "${detail.id}",
      "version": "latest"
    }
  ]
}`}
              </pre>
            </div>

            {/* Files */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs text-fg-muted">
                  Files (v{viewedVersion ?? detail.latest_version})
                </label>
              </div>
              {detailFiles.length === 0 ? (
                <p className="text-xs text-fg-subtle">
                  No files in this version.
                </p>
              ) : (
                <div className="space-y-2">
                  {detailFiles.map((f, i) => (
                    <details
                      key={i}
                      className="border border-border rounded-lg overflow-hidden"
                    >
                      <summary className="cursor-pointer list-none bg-bg-surface px-3 py-2 text-xs font-mono text-fg-muted flex items-center justify-between hover:bg-bg-surface/70 [&::-webkit-details-marker]:hidden">
                        <span className="truncate">{f.filename}</span>
                        {f.encoding === "base64" && (
                          <span className="ml-2 text-[10px] uppercase tracking-wider text-fg-subtle">
                            binary
                          </span>
                        )}
                      </summary>
                      {f.encoding === "base64" ? (
                        <p className="px-3 py-2 text-xs italic text-fg-subtle">
                          Binary file — not previewed.
                        </p>
                      ) : (
                        <pre className="px-3 py-2 text-xs font-mono text-fg-muted whitespace-pre-wrap max-h-60 overflow-y-auto leading-relaxed">
                          {f.content}
                        </pre>
                      )}
                    </details>
                  ))}
                </div>
              )}
            </div>

            {/* New Version sub-form */}
            {showNewVersion && permissions.canUpdate("skill", detail) && (
              <div className="border border-border-strong rounded-lg p-4 bg-bg-surface/50 space-y-3">
                <h3 className="text-sm font-medium text-fg">
                  Update Skill
                </h3>
                <p className="text-xs text-fg-muted">
                  This creates a new version without changing the Skill ID, Agent references, or Visibility. A workspace admin or owner changes sharing in Permissions.
                </p>
                {nvError && (
                  <UploadErrorPanel error={nvError} />
                )}
                <DropZone
                  file={nvZip}
                  dragOver={nvDragOver}
                  onDragOver={(over) => setNvDragOver(over)}
                  onFile={(f) => acceptNvZip(f)}
                  onClear={() => {
                    setNvZip(null);
                    if (nvInputRef.current) nvInputRef.current.value = "";
                  }}
                  inputRef={nvInputRef}
                  disabled={nvUploading}
                />
                <div className="flex justify-end gap-2">
                  <Button variant="outline" disabled={nvUploading} onClick={() => { setGithubImportSkillId(detail.id); setShowGithubImport(true); }}>Update from GitHub</Button>
                  <Button
                    variant="ghost"
                    disabled={nvUploading}
                    onClick={() => {
                      setShowNewVersion(false);
                      setNvZip(null);
                      setNvError(null);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={doNewVersion}
                    disabled={!nvZip || nvUploading}
                    loading={nvUploading}
                    loadingLabel="Uploading..."
                  >
                    Publish update
                  </Button>
                </div>
              </div>
            )}

            {/* Versions list */}
            <div>
              <label className="text-xs text-fg-muted block mb-2">
                Version History
              </label>
              {detailVersions.length === 0 ? (
                <p className="text-xs text-fg-subtle">
                  No version history available.
                </p>
              ) : (
                <div className="border border-border rounded-lg overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-bg-surface/60 text-fg-muted text-xs uppercase tracking-wider">
                        <th className="text-left px-4 py-2">Version</th>
                        <th className="text-left px-4 py-2">Created</th>
                        <th className="px-4 py-2" aria-label="View version" />
                      </tr>
                    </thead>
                    <tbody>
                      {detailVersions.map((v) => (
                        <tr
                          key={v.version}
                          className="border-t border-border"
                        >
                          <td className="px-4 py-2 font-mono text-xs">
                            v{v.version}
                            {v.version === detail.latest_version && (
                              <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-success-subtle text-success">
                                latest
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2 text-fg-muted text-xs">
                            {new Date(v.created_at).toLocaleString()}
                          </td>
                          <td className="px-4 py-2 text-right">
                            <div className="flex justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void viewVersion(v.version)}
                                disabled={detailLoading || v.version === viewedVersion}
                              >
                                {v.version === viewedVersion ? "Viewing" : "View"}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void downloadVersion(v.version)}
                                disabled={downloadingVersion === v.version}
                                title={`Download v${v.version}`}
                              >
                                <DownloadIcon className="size-4" />
                                Download
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </Modal>

      <Modal
        open={showSkillEval}
        onClose={() => { if (!skillEvalLaunching) setShowSkillEval(false); }}
        title="Run Skill Eval Suite"
        subtitle="Every generated case runs in a separate Eval Session."
        maxWidth="max-w-xl"
        footer={
          <>
            <Button variant="ghost" disabled={skillEvalLaunching} onClick={() => setShowSkillEval(false)}>Cancel</Button>
            <Button onClick={() => void launchSkillEval()} disabled={!skillEvalAgentId || !skillEvalEnvironmentId || skillEvalLaunching} loading={skillEvalLaunching} loadingLabel="Starting...">Start Eval</Button>
          </>
        }
      >
        <div className="space-y-5">
          {skillEvalError && <div className="text-sm text-danger bg-danger-subtle border border-danger/30 rounded-lg px-3 py-2">{skillEvalError}</div>}
          <section className="space-y-2">
            <h3 className="text-sm font-medium text-fg">Evaluation mode</h3>
            <label className="flex gap-2 text-sm text-fg-muted">
              <input type="radio" disabled={detail?.retired} checked={skillEvalMode === "isolation"} onChange={() => setSkillEvalMode("isolation")} />
              <span><strong className="text-fg">Isolation</strong><br />{detail?.retired ? "Restore this Skill to run an isolation evaluation." : "OMA creates a temporary Agent with only this Skill, no MCP, no Vault, and no built-in tools."}</span>
            </label>
            <label className="flex gap-2 text-sm text-fg-muted">
              <input type="radio" checked={skillEvalMode === "coexistence"} onChange={() => setSkillEvalMode("coexistence")} />
              <span><strong className="text-fg">Coexistence</strong><br />Run against an existing Agent and its full configured Skill set.</span>
            </label>
          </section>
          <label className="grid gap-1.5 text-sm text-fg">
            Model template Agent
            <select value={skillEvalAgentId} onChange={(event) => setSkillEvalAgentId(event.target.value)} className="h-9 rounded-md border border-border bg-bg px-2 text-sm">
              <option value="">Select an active Agent...</option>
              {(skillEvalAgents?.data ?? []).map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select>
            <span className="text-xs text-fg-subtle">Isolation uses this Agent's model and harness only. Coexistence requires it already includes this Skill.</span>
          </label>
          <label className="grid gap-1.5 text-sm text-fg">
            Environment
            <select value={skillEvalEnvironmentId} onChange={(event) => setSkillEvalEnvironmentId(event.target.value)} className="h-9 rounded-md border border-border bg-bg px-2 text-sm">
              <option value="">Select a ready Environment...</option>
              {(skillEvalEnvironments?.data ?? []).filter((environment) => !environment.status || environment.status === "ready").map((environment) => <option key={environment.id} value={environment.id}>{environment.name}</option>)}
            </select>
          </label>
          <div className="rounded-lg border border-border bg-bg-surface p-3 text-xs text-fg-muted">
            This run records execution evidence and trajectories. Generated cases have no author assertions yet, so completion does not claim output quality or triggering accuracy has passed.
          </div>
        </div>
      </Modal>
    </DataTable>
  );
}

/* ---------- DropZone ---------- */

interface DropZoneProps {
  file: File | null;
  dragOver: boolean;
  onDragOver: (over: boolean) => void;
  onFile: (file: File) => boolean;
  onClear: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  disabled?: boolean;
}

function DropZone({
  file,
  dragOver,
  onDragOver,
  onFile,
  onClear,
  inputRef,
  disabled,
}: DropZoneProps) {
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    onDragOver(false);
    if (disabled) return;
    const f = e.dataTransfer.files?.[0];
    if (f) onFile(f);
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) onDragOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        onDragOver(false);
      }}
      onDrop={handleDrop}
      className={[
        "border-2 border-dashed rounded-lg px-4 py-6 text-center transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]",
        dragOver
          ? "border-brand bg-brand/5"
          : "border-border bg-bg-surface/30",
        disabled ? "opacity-60 pointer-events-none" : "",
      ].join(" ")}
    >
      <input
        ref={inputRef}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
        }}
      />
      {file ? (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0 text-left">
            <div className="text-sm font-medium text-fg truncate">{file.name}</div>
            <div className="text-xs text-fg-subtle">{formatBytes(file.size)}</div>
          </div>
          <div className="flex gap-2 shrink-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => inputRef.current?.click()}
            >
              Replace
            </Button>
            <Button variant="ghost" size="sm" onClick={onClear}>
              Remove
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="text-sm text-fg-muted">
            Drag &amp; drop a <code>.zip</code>, or
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => inputRef.current?.click()}
          >
            Choose file
          </Button>
        </div>
      )}
    </div>
  );
}

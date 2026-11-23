import { useEffect, useMemo, useState } from "react";
import { useParams, Link, useNavigate, useSearchParams } from "react-router";
import { useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";
import { GitHubIcon, LinearIcon, SlackIcon } from "../components/icons";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChevronDownIcon } from "lucide-react";
import type { ModelCard } from "@open-managed-agents/api-types";
import type { AgentRecord as Agent } from "../types/agent";
import { HarnessBadge } from "../components/HarnessBadge";
import {
  capabilitySupportClass,
  harnessIdForAgent,
  resolveHarnessManifest,
  type HarnessRegistryResponse,
} from "../lib/harnesses";
import { AgentFormDialog } from "./agents/AgentFormDialog";
import { ResourceVisibilityControl } from "../components/ResourceVisibilityControl";
import { useWorkspaceRole } from "../hooks/useWorkspaceRole";
import { useResourcePermissions } from "../hooks/useResourcePermissions";
import { EvalLaunchDialog } from "./evals/EvalLaunchDialog";
import { AgentSchedulesSection } from "./agent-schedules/AgentSchedulesSection";
import { AgentVersionHistory } from "./agents/AgentVersionHistory";
import { mergeAgentVersionHistory } from "./agents/agent-version-history";
import { AskOmaPanel, type AskOmaIntentSelection, type AskOmaModelInfo } from "./SessionDetail";

type Runtime = {
  id: string;
  hostname: string;
  status: string;
  agents: Array<{ id: string }>;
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

/** Shared publication shape across Linear / GitHub / Slack — they all
 *  expose the same id / status / mode / persona / workspace_name fields. */
interface Pub {
  id: string;
  status: string;
  mode: string;
  persona: { name: string; avatarUrl: string | null };
  workspace_name: string | null;
}

type EvalRunSummary = {
  id: string;
  status: "pending" | "running" | "completed" | "failed";
  started_at: string;
  completed_count: number;
  failed_count: number;
  summary?: { verdict?: "passed" | "failed" | "inconclusive" | "running" };
};

const OUTPUT_FORMAT_MARKER = "\n\nResponse format:\n";

function businessOverviewFor(agent: Agent): string {
  const instructions = agent.system?.split(OUTPUT_FORMAT_MARKER, 1)[0].trim() ?? "";
  const draftedGoal = instructions.match(/^Business goal:\s*(.+)$/m)?.[1]?.trim();
  if (draftedGoal) return draftedGoal;
  const firstParagraph = instructions.split(/\n\s*\n/)[0]?.replace(/^Operating rules:\s*/i, "").trim();
  return firstParagraph || agent.description || "Add a short business purpose so teammates know when to use this Agent.";
}

function skillLabel(skillId: string): string {
  return ({ xlsx: "Excel", pdf: "PDF", pptx: "PowerPoint", docx: "Word" } as Record<string, string>)[skillId] ?? skillId;
}

function outputFormatFor(system?: string): string {
  if (!system) return "";
  const index = system.lastIndexOf(OUTPUT_FORMAT_MARKER);
  return index < 0 ? "" : system.slice(index + OUTPUT_FORMAT_MARKER.length).trim();
}

function approvalLabel(agent: Agent): string {
  const toolset = (agent.tools ?? []).find((tool: any) => tool?.type === "agent_toolset_20260401") as any;
  return toolset?.default_config?.permission_policy?.type === "always_ask"
    ? "Required before actions"
    : "Actions run automatically";
}

export function AgentDetail() {
  const permissions = useResourcePermissions();
  const { canManage: canManageWorkspace } = useWorkspaceRole();
  const { id } = useParams();
  const { api } = useApi();
  const nav = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // Edit dialog state + aux data. Aux is fetched lazily on first
  // click of Edit — no cost when the user only reads the page. The
  // form dialog needs allAgents (for callable pickers), customSkills,
  // modelCards, and runtimes; each is best-effort so a stale/failing
  // dropdown never blocks editing the fields the user cares about.
  const [showEdit, setShowEdit] = useState(false);
  const [showGuidedEdit, setShowGuidedEdit] = useState(false);
  const [allAgents, setAllAgents] = useState<Agent[]>([]);
  const [customSkills, setCustomSkills] = useState<
    Array<{ id: string; name: string; description: string; latest_version?: string; retired?: boolean }>
  >([]);
  const [modelCards, setModelCards] = useState<ModelCard[]>([]);
  const [runtimes, setRuntimes] = useState<Runtime[]>([]);
  const [auxLoaded, setAuxLoaded] = useState(false);
  const [showEvaluationLaunch, setShowEvaluationLaunch] = useState(false);
  const [showAskOma, setShowAskOma] = useState(false);
  const [askOmaQuestion, setAskOmaQuestion] = useState("");
  const [askOmaAnswer, setAskOmaAnswer] = useState("");
  const [askOmaLoading, setAskOmaLoading] = useState(false);
  const [askOmaModel, setAskOmaModel] = useState<AskOmaModelInfo | null>(null);
  const [askOmaSelection, setAskOmaSelection] = useState<AskOmaIntentSelection | null>(null);

  useEffect(() => {
    if (searchParams.get("evaluate") !== "1") return;
    setShowEvaluationLaunch(true);
    setSearchParams((current) => {
      current.delete("evaluate");
      return current;
    }, { replace: true });
  }, [searchParams, setSearchParams]);

  // Single-resource fetches via TQ. `enabled: !!id` defers until the route
  // param is available; the publication queries inherit the same gate.
  // Each query runs independently — failures on the publication endpoints
  // (404 / not-installed) don't block the agent detail render, same as
  // the previous behavior where each had its own .catch.
  const enabled = !!id;
  const { data: agent, error: agentError, refetch: refetchAgent } = useApiQuery<Agent>(
    id ? `/v1/agents/${id}` : null,
    undefined,
    { enabled },
  );
  const { data: versionsRes, refetch: refetchVersions } = useApiQuery<{ data: Agent[] }>(
    id ? `/v1/agents/${id}/versions` : null,
    undefined,
    { enabled },
  );
  // Reverse-lookup publications per provider. Each endpoint exists thanks
  // to the /linear/agents/:id/publications + /slack/agents/:id/publications
  // + /github/agents/:id/publications routes added on the main worker.
  const { data: linearRes } = useApiQuery<{ data: Pub[] }>(
    id ? `/v1/integrations/linear/agents/${id}/publications` : null,
    undefined,
    { enabled: enabled && canManageWorkspace },
  );
  const { data: githubRes } = useApiQuery<{ data: Pub[] }>(
    id ? `/v1/integrations/github/agents/${id}/publications` : null,
    undefined,
    { enabled: enabled && canManageWorkspace },
  );
  const { data: slackRes } = useApiQuery<{ data: Pub[] }>(
    id ? `/v1/integrations/slack/agents/${id}/publications` : null,
    undefined,
    { enabled: enabled && canManageWorkspace },
  );
  const { data: harnessesRes } = useApiQuery<HarnessRegistryResponse>("/v1/harnesses");
  const { data: experimentalFeatures } = useApiQuery<{ features?: string[] }>(
    "/v1/oma/workspace/experimental-features",
    undefined,
    { quiet: true },
  );
  const { data: evalRunsRes } = useApiQuery<{ data: EvalRunSummary[] }>(
    id && canManageWorkspace ? "/v1/evals/runs" : null,
    id ? { agent_id: id, limit: "5" } : undefined,
    {
      refetchInterval: 5_000,
      enabled: !!canManageWorkspace && (experimentalFeatures?.features ?? []).includes("eval_runs"),
    },
  );

  const versions = useMemo(
    () => agent ? mergeAgentVersionHistory(versionsRes?.data ?? [], agent) : (versionsRes?.data ?? []),
    [agent, versionsRes?.data],
  );
  const latestEvalRun = evalRunsRes?.data[0];
  // Filter to live publications only — same predicate the old useEffect ran.
  const linearPubs = useMemo(
    () => (linearRes?.data ?? []).filter((p) => p.status === "live"),
    [linearRes],
  );
  const githubPubs = useMemo(
    () => (githubRes?.data ?? []).filter((p) => p.status === "live"),
    [githubRes],
  );
  const slackPubs = useMemo(
    () => (slackRes?.data ?? []).filter((p) => p.status === "live"),
    [slackRes],
  );
  const hasLiveIntegrations = linearPubs.length + githubPubs.length + slackPubs.length > 0;

  const error = agentError instanceof Error ? agentError.message : agentError ? String(agentError) : "";

  const modelStr = (m: Agent["model"]) => typeof m === "string" ? m : `${m?.id} (${m?.speed || "standard"})`;

  const archive = async () => {
    if (!permissions.canUpdate("agent", agent)) return;
    if (!confirm("Archive this agent?")) return;
    await api(`/v1/agents/${id}/archive`, { method: "POST", body: "{}" });
    nav("/agents");
  };

  const del = async () => {
    if (!permissions.canDelete("agent", agent)) return;
    if (!confirm("Delete this agent? This cannot be undone.")) return;
    await api(`/v1/agents/${id}`, { method: "DELETE" });
    nav("/agents");
  };

  const askOma = async (question?: string, selectedIntent?: string) => {
    if (!id || !(question ?? askOmaQuestion).trim() || askOmaLoading) return;
    const requestQuestion = (question ?? askOmaQuestion).trim();
    setAskOmaQuestion("");
    setAskOmaLoading(true);
    setAskOmaAnswer("");
    setAskOmaSelection(null);
    try {
      const response = await api<{
        status?: string;
        answer?: string;
        model?: AskOmaModelInfo;
        question?: string;
        result?: { route?: { reason?: AskOmaIntentSelection["reason"]; candidates?: AskOmaIntentSelection["candidates"] } };
      }>(`/v1/agents/${id}/ask_oma`, {
        method: "POST",
        body: JSON.stringify({ question: requestQuestion, selected_intent: selectedIntent }),
      });
      setAskOmaModel(response.model ?? null);
      if (response.status === "selection_required" && response.result?.route?.candidates) {
        setAskOmaSelection({
          question: response.question ?? requestQuestion,
          reason: response.result.route.reason ?? "needs_clarification",
          candidates: response.result.route.candidates,
        });
        return;
      }
      setAskOmaAnswer(response.answer ?? "Ask OMA did not return an answer.");
    } catch (error) {
      setAskOmaAnswer(error instanceof Error ? error.message : "Ask OMA inspection failed.");
    } finally {
      setAskOmaLoading(false);
    }
  };

  // Lazy-load the aux data the edit dialog needs: full agent roster (for
  // callable-agent picker), custom skills, model cards, runtimes. Each is
  // best-effort — a failing dropdown mustn't block editing the fields the
  // user cares about. Fires only the first time the user clicks Edit;
  // subsequent opens reuse the cached data.
  const openEdit = async (guided = false) => {
    if (!permissions.canUpdate("agent", agent)) return;
    if (!auxLoaded) {
      const requests = [
        (async () => {
          const all = await api<{ data: Agent[] }>("/v1/agents?limit=200&status=any");
          setAllAgents(all.data);
        })(),
        (async () => {
          const sk = await api<{
            data: Array<{ id: string; name: string; description: string; latest_version?: string; retired?: boolean }>;
          }>("/v1/skills");
          setCustomSkills(sk.data);
        })(),
        (async () => {
          const mc = await api<{ data: ModelCard[] }>("/v1/model_cards?limit=200");
          setModelCards(mc.data);
        })(),
      ];
      if (canManageWorkspace) requests.push((async () => {
        const rt = await api<{ runtimes: Runtime[] }>("/v1/runtimes");
        setRuntimes(rt.runtimes);
      })());
      await Promise.allSettled(requests);
      setAuxLoaded(true);
    }
    if (guided) setShowGuidedEdit(true);
    else setShowEdit(true);
  };

  // Explore can hand an Agent to the existing Business Agent Builder.
  // AgentDetail remains the permission boundary and the form keeps its
  // normal versioned update semantics.
  useEffect(() => {
    if (searchParams.get("edit") !== "builder" || !agent) return;
    const next = new URLSearchParams(searchParams);
    next.delete("edit");
    setSearchParams(next, { replace: true });
    if (permissions.canUpdate("agent", agent)) void openEdit();
  }, [agent, permissions, searchParams, setSearchParams]);

  if (error) return <div className="p-10 text-danger">Error: {error}</div>;
  if (!agent) return <div className="p-10 text-fg-subtle">Loading...</div>;
  const harness = resolveHarnessManifest(harnessesRes?.data, harnessIdForAgent(agent));

  return (
    <Page
      header={
        <PageHeader
          title={agent.name}
          subtitle={<ResourceVisibilityControl resource={agent} />}
          actions={
            <>
              <Button size="sm" disabled={!permissions.canUpdate("agent", agent)} onClick={() => void openEdit(true)}>
                Advanced configuration
              </Button>
              <Button variant="outline" size="sm" disabled={!permissions.canUpdate("agent", agent)} onClick={() => void openEdit()}>
                Open Business Agent Builder
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" aria-label="More agent actions">
                    More <ChevronDownIcon aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" collisionPadding={8} className="w-52">
                  <DropdownMenuLabel>Assist and configure</DropdownMenuLabel>
                  <DropdownMenuItem disabled={!permissions.canUse("agent", agent)} onSelect={() => {
                    setAskOmaAnswer("");
                    setAskOmaQuestion("");
                    setAskOmaSelection(null);
                    setShowAskOma(true);
                  }}>
                    Ask OMA
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={!canManageWorkspace || !permissions.canUse("agent", agent)} onSelect={() => setShowEvaluationLaunch(true)}>
                    Evaluate
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Agent lifecycle</DropdownMenuLabel>
                  <DropdownMenuItem disabled={!permissions.canUpdate("agent", agent)} onSelect={() => void archive()}>
                    Archive
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" disabled={!permissions.canDelete("agent", agent)} onSelect={() => void del()}>
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          }
        />
      }
    >
      <div className="space-y-6">
        {permissions.canUpdate("agent", agent) && <AgentSchedulesSection agent={agent} versions={versions} />}
        <section className="w-full rounded-lg border border-border bg-bg px-4 py-4">
          <h2 className="font-display text-base font-semibold text-fg">Business overview</h2>
          <p className="mt-1 text-sm text-fg-muted">{businessOverviewFor(agent)}</p>
          {agent.description && <p className="mt-1 text-xs text-fg-subtle">Designed for: {agent.description}</p>}
          <div className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
            <BusinessSummaryItem label="Business instructions" value={agent.system ? "Defined" : "Needs attention"} ready={!!agent.system} />
            <BusinessSummaryItem label="Capabilities" value={agent.skills?.length ? agent.skills.map((skill) => skillLabel(String((skill as { skill_id?: unknown } | null)?.skill_id ?? "Unknown skill"))).join(", ") : "None added"} ready={(agent.skills?.length ?? 0) > 0} />
            <BusinessSummaryItem label="Connected systems" value={agent.mcp_servers?.length ? agent.mcp_servers.map((server) => String((server as { name?: unknown } | null)?.name ?? "Unknown connection")).join(", ") : "None connected"} ready={(agent.mcp_servers?.length ?? 0) > 0} />
            <BusinessSummaryItem label="Action approvals" value={approvalLabel(agent)} ready={approvalLabel(agent).startsWith("Required")} />
            <BusinessSummaryItem label="Output format" value={outputFormatFor(agent.system) ? "Defined" : "Default response"} ready={!!outputFormatFor(agent.system)} />
          </div>
          {latestEvalRun && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
              <span>Latest evaluation:</span>
              <span className="rounded-full bg-bg-surface px-2 py-1 text-fg">{latestEvalRun.summary?.verdict ?? latestEvalRun.status}</span>
              <span>{latestEvalRun.completed_count} completed · {latestEvalRun.failed_count} failed</span>
              <Link className="text-brand hover:underline" to={`/evals/${latestEvalRun.id}`}>View results</Link>
            </div>
          )}
        </section>

        <details className="w-full rounded-lg border border-border bg-bg px-4 py-4">
          <summary className="cursor-pointer text-sm font-medium text-fg">Advanced information</summary>
          <div className="mt-4">
        <div className="grid grid-cols-[140px_1fr] gap-x-4 gap-y-2 text-sm">
          <span className="text-fg-muted">ID</span><span className="font-mono text-xs">{agent.id}</span>
          <span className="text-fg-muted">Model</span><span>{modelStr(agent.model)}</span>
          <span className="text-fg-muted">Harness</span><span><HarnessBadge manifest={harness} showStatus /></span>
          {agent._oma?.runtime_binding && (
            <>
              <span className="text-fg-muted">Local Runtime</span>
              <span className="text-xs">
                <span className="font-mono">{agent._oma.runtime_binding.runtime_id.slice(0, 8)}…</span>
                <span className="text-fg-subtle"> · ACP agent: </span>
                <span className="font-mono">{agent._oma.runtime_binding.acp_agent_id}</span>
              </span>
            </>
          )}
          <span className="text-fg-muted">Version</span><span>v{agent.version}</span>
          <span className="text-fg-muted">Tools</span>
          <span>{(agent.tools || []).map((t: any) => t.type === "custom" ? `Custom: ${t.name}` : t.type).join(", ") || "None"}</span>
          <span className="text-fg-muted">Created</span><span>{new Date(agent.created_at).toLocaleString()}</span>
          <span className="text-fg-muted">Updated</span><span>{new Date(agent.updated_at || agent.created_at).toLocaleString()}</span>
          {agent.archived_at && <><span className="text-fg-muted">Archived</span><span className="text-warning">{new Date(agent.archived_at).toLocaleString()}</span></>}
        </div>

        <section className="mt-6 rounded-lg border border-border bg-bg px-4 py-4">
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="font-display text-base font-semibold text-fg">Harness</h2>
              <p className="mt-1 text-sm text-fg-muted">{harness.description}</p>
            </div>
            <HarnessBadge manifest={harness} showStatus />
          </div>
          <div className="mt-4 grid grid-cols-[120px_1fr] gap-x-4 gap-y-1 text-sm">
            <span className="text-fg-muted">Provider</span>
            <span className="text-fg">{harness.provider}</span>
            <span className="text-fg-muted">Version</span>
            <span className="font-mono text-xs text-fg">{harness.version}</span>
          </div>
          {harness.capabilities.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {harness.capabilities.slice(0, 5).map((capability) => (
                <span
                  key={capability.key}
                  title={capability.description}
                  className={`rounded-full px-2 py-0.5 text-xs ${capabilitySupportClass(capability.support)}`}
                >
                  {capability.label}: {capability.support}
                </span>
              ))}
            </div>
          )}
          {harness.tools && harness.tools.length > 0 && (
            <div className="mt-4 border-t border-border pt-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                Native capabilities
              </h3>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {harness.tools.map((tool) => {
                  const enabled =
                    agent._oma?.harness_config?.[harness.id]?.tools?.[tool.key]
                    ?? tool.default_enabled;
                  return (
                    <div
                      key={tool.key}
                      className={`rounded-md border px-3 py-2 ${
                        enabled
                          ? "border-info/30 bg-info-subtle/30"
                          : "border-border bg-bg-surface/40 opacity-60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-medium text-fg">
                          {tool.key}
                        </span>
                        <span className={`text-[10px] ${enabled ? "text-success" : "text-fg-subtle"}`}>
                          {enabled ? "enabled" : "disabled"}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-fg-muted">{tool.description}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
          </div>
        </details>

      {/* Only show channels with an active publication. An Agent with no live
          publication has no integration state worth displaying. */}
      {hasLiveIntegrations && (
        <div className="mt-6 w-full">
          <h2 className="font-display text-base font-semibold mb-2">Integrations</h2>
          <div className="space-y-2">
            {linearPubs.length > 0 && (
              <IntegrationFold
                kind="linear"
                label="Linear"
                icon={<LinearIcon className="w-4 h-4" />}
                pubs={linearPubs}
                agentId={agent.id}
              />
            )}
            {githubPubs.length > 0 && (
              <IntegrationFold
                kind="github"
                label="GitHub"
                icon={<GitHubIcon className="w-4 h-4" />}
                pubs={githubPubs}
                agentId={agent.id}
              />
            )}
            {slackPubs.length > 0 && (
              <IntegrationFold
                kind="slack"
                label="Slack"
                icon={<SlackIcon className="w-4 h-4" />}
                pubs={slackPubs}
                agentId={agent.id}
              />
            )}
          </div>
        </div>
      )}

      {/* Business rules */}
      {agent.system && (
        <div className="mt-8 w-full">
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <h2 className="font-display text-base font-semibold">Business instructions</h2>
            <span className="text-xs text-fg-subtle">Goal, rules, and response guidance · read-only</span>
          </div>
          <pre className="max-h-[65vh] w-full overflow-auto rounded-lg border border-border bg-bg-surface p-5 font-mono text-sm leading-7 whitespace-pre-wrap text-fg-muted">
            {agent.system}
          </pre>
        </div>
      )}

      <AgentVersionHistory versions={versions} linkedVersion={Number(searchParams.get("skill_reference_version")) || undefined} />
      </div>
      <AgentFormDialog
        open={showEdit && permissions.canUpdate("agent", agent)}
        onClose={() => setShowEdit(false)}
        onCreated={() => {
          void refetchAgent();
          void refetchVersions();
        }}
        editAgent={agent}
        allAgents={allAgents}
        customSkills={customSkills}
        modelCards={modelCards}
        runtimes={runtimes}
      />
      <AgentFormDialog
        open={showGuidedEdit && permissions.canUpdate("agent", agent)}
        onClose={() => setShowGuidedEdit(false)}
        onCreated={() => {
          void refetchAgent();
          void refetchVersions();
        }}
        initialAdvanced
        editAgent={agent}
        allAgents={allAgents}
        customSkills={customSkills}
        modelCards={modelCards}
        runtimes={runtimes}
      />
      {canManageWorkspace && <EvalLaunchDialog
        open={showEvaluationLaunch && permissions.canUse("agent", agent)}
        onClose={() => setShowEvaluationLaunch(false)}
        initialAgentId={id}
      />}
      {showAskOma && (
        <AskOmaPanel
          answer={askOmaAnswer}
          action="custom"
          question={askOmaQuestion}
          loading={askOmaLoading}
          contextLabel="Read-only Agent configuration assistant"
          scope="agent"
          actions={[]}
          placeholder="Ask about this Agent's configuration..."
          loadingLabel="Ask OMA is inspecting this Agent…"
          model={askOmaModel}
          selection={askOmaSelection}
          onSelectIntent={(intent, question) => void askOma(question, intent)}
          onQuestionChange={setAskOmaQuestion}
          onAsk={(_action, question) => void askOma(question)}
          onClose={() => setShowAskOma(false)}
        />
      )}
    </Page>
  );
}

function BusinessSummaryItem({
  label,
  value,
  ready,
}: {
  label: string;
  value: string;
  ready: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-bg-surface/40 px-3 py-2">
      <span className="text-fg-muted">{label}</span>
      <span className={ready ? "text-xs text-success" : "text-xs text-warning"}>{value}</span>
    </div>
  );
}

/**
 * One foldable provider section. Default-open when there's a live
 * publication, default-closed otherwise — opening an empty section
 * just to find the "Publish to X" link is wasteful.
 */
function IntegrationFold({
  kind,
  label,
  icon,
  pubs,
  agentId,
}: {
  kind: "linear" | "github" | "slack";
  label: string;
  icon: React.ReactNode;
  pubs: Pub[];
  agentId: string;
}) {
  return (
    <details
      open={pubs.length > 0}
      className="border border-border rounded-lg bg-bg-surface/30 [&_summary::-webkit-details-marker]:hidden"
    >
      <summary className="px-4 py-2.5 min-h-11 sm:min-h-0 flex items-center gap-3 text-sm cursor-pointer hover:bg-bg-surface/60 list-none">
        <span className="text-fg-muted shrink-0">{icon}</span>
        <span className="font-medium text-fg">{label}</span>
        <span className="ml-auto text-xs text-fg-subtle">
          {pubs.length === 0 ? "Not published" : `${pubs.length} live`}
        </span>
      </summary>
      <div className="px-4 pb-3 pt-2 border-t border-border/40 space-y-1.5 text-sm">
        {pubs.length === 0 ? (
          <Link
            to={`/integrations/${kind}/publish?agent_id=${agentId}`}
            className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-0 text-brand hover:underline"
          >
            Publish to {label} →
          </Link>
        ) : (
          <>
            {pubs.map((p) => (
              <Link
                key={p.id}
                to={`/integrations/${kind}`}
                className="flex items-center gap-2 min-h-11 sm:min-h-0 text-fg-muted hover:text-fg"
              >
                <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-success-subtle text-success">
                  Live
                </span>
                <span>
                  as <strong>{p.persona.name}</strong> in {p.workspace_name ?? `${label} workspace`}
                </span>
                {p.mode === "full" && (
                  <span className="text-xs text-fg-subtle">(full identity)</span>
                )}
              </Link>
            ))}
            <Link
              to={`/integrations/${kind}/publish?agent_id=${agentId}`}
              className="inline-flex items-center min-h-11 sm:min-h-0 text-xs text-brand hover:underline pt-1"
            >
              + Publish to another workspace
            </Link>
          </>
        )}
      </div>
    </details>
  );
}

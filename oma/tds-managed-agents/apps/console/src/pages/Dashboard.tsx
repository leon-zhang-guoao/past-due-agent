import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, BookOpen, Bot, Cable, Database, FileText, Search, Wrench, Clock3, Paperclip, X } from "lucide-react";
import type { AskOmaBuilderAgentRecommendation, AskOmaBuilderSummary } from "@open-managed-agents/api-types";
import { toast } from "sonner";
import { ApiError, useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";
import { useResourcePermissions } from "../hooks/useResourcePermissions";
import { useWorkspaceRole } from "../hooks/useWorkspaceRole";
import type { AgentRecord } from "../types/agent";
import { AskOmaHistory } from "./AskOmaHistory";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type DirectoryItem = { id: string; name: string; description?: string; url?: string; type?: string };
type Environment = { id: string; name: string; status?: string; type?: string };
type Vault = { id: string; name: string };
type McpRequirement = { host: string; requires_vault: boolean; covered: boolean; sources: Array<{ agent_id: string; agent_name: string; server_name: string }> };
type Skill = { id: string; name?: string; display_title?: string; description?: string };
type Tool = { type?: string; name?: string; description?: string };
type McpBinding = { name?: string; url?: string; description?: string; allowed_tools?: string[] };
type UsageRecord = { id: string; name: string; count: number; measure?: "agent_bindings" | "session_usage_proxy" | "observed_calls"; sample_size?: number };
type ResourceUsage = { window: "7d" | "30d" | "90d" | "all"; starting_at: string | null; ending_at: string; sample_size: number; agents: UsageRecord[]; skills: UsageRecord[]; mcp: UsageRecord[]; custom_tools: UsageRecord[]; environments: UsageRecord[] };
type AgentUsage = { window: "30d"; starting_at: string; ending_at: string; sample_size: number; agents: Array<{ agent_id: string; session_count: number }> };
type SessionExample = { task_type: string; session_count: number; resources: { agent: boolean; skills: number; mcp_servers: number; mcp_calls: number; custom_tools: number; custom_tool_calls: number }; environment_category: string; output_type: string; result_signal: string; source_session_url?: string };
type SessionExamples = { window: ResourceUsage["window"]; sample_size: number; examples: SessionExample[] };
const ASK_OMA_DOCUMENT_ACCEPT = ".pdf,.docx,.xlsx,.pptx,.md,.markdown,.eml,.csv,.json,application/pdf,text/markdown,message/rfc822,text/csv,application/json,text/json,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation";
type AskOmaDestination = "workspace_resources" | "oma_knowledge";

function buildAskOmaHandoff(request: string, summary: AskOmaBuilderSummary): string {
  const context = [
    summary.business_goal ? `Business goal: ${summary.business_goal}` : "",
    summary.audience ? `Audience: ${summary.audience}` : "",
    summary.inputs.length ? `Inputs: ${summary.inputs.join("; ")}` : "",
    summary.outputs.length ? `Expected outputs: ${summary.outputs.join("; ")}` : "",
    summary.constraints.length ? `Constraints: ${summary.constraints.join("; ")}` : "",
    summary.open_questions.length ? `Open questions: ${summary.open_questions.join("; ")}` : "",
  ].filter(Boolean).join("\n");
  return `${request}${context ? `\n\nExplore summary:\n${context}` : ""}`;
}

const TASKS = [
  { id: "all", label: "All tasks", hint: "Browse available starting points", terms: [] as string[] },
  { id: "reporting", label: "Data & reporting", hint: "Summarize data and prepare reports", terms: ["data", "report", "spreadsheet", "analysis", "sales", "metrics", "csv", "excel", "finance"] },
  { id: "writing", label: "Research & writing", hint: "Research a topic or shape a clear draft", terms: ["research", "write", "writing", "content", "document", "summar", "draft", "knowledge"] },
  { id: "engineering", label: "Engineering & IT", hint: "Work with code, systems, or technical operations", terms: ["code", "software", "engineering", "developer", "repository", "debug", "technical", "it"] },
  { id: "operations", label: "Customer & operations", hint: "Support customers and organize recurring work", terms: ["customer", "support", "service", "operations", "workflow", "ticket", "email", "crm"] },
];

function plain(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function getAgentText(agent: AgentRecord, skills: Skill[], directory: DirectoryItem[]): string {
  const skillNames = (agent.skills ?? []).map((entry) => {
    const id = typeof entry === "object" && entry ? plain((entry as { skill_id?: unknown }).skill_id) : "";
    return skills.find((skill) => skill.id === id)?.display_title ?? skills.find((skill) => skill.id === id)?.name ?? id;
  });
  const connectorNames = (agent.mcp_servers ?? []).map((entry) => {
    const name = typeof entry === "object" && entry ? plain((entry as McpBinding).name) : "";
    const url = typeof entry === "object" && entry ? plain((entry as McpBinding).url) : "";
    const catalog = directory.find((item) => (name && item.name.toLowerCase() === name.toLowerCase()) || (url && item.url === url));
    return `${name} ${catalog?.description ?? ""}`;
  });
  const customTools = (agent.tools ?? []).map((entry) => typeof entry === "object" && entry ? `${plain((entry as Tool).name)} ${plain((entry as Tool).description)}` : "");
  return [agent.name, agent.description, ...skillNames, ...connectorNames, ...customTools].filter(Boolean).join(" ").toLowerCase();
}

function fitFor(agent: AgentRecord, taskTerms: string[], skills: Skill[], directory: DirectoryItem[]) {
  if (taskTerms.length === 0) return { score: 0, evidence: [] as string[] };
  const text = getAgentText(agent, skills, directory);
  const evidence = taskTerms.filter((term) => text.includes(term));
  return { score: evidence.length, evidence };
}

function isLocalAgent(agent: AgentRecord) {
  return !!(agent._oma?.runtime_binding || (agent as AgentRecord & { runtime_binding?: unknown }).runtime_binding);
}

export function Dashboard() {
  const { api } = useApi();
  const permissions = useResourcePermissions();
  const workspaceRole = useWorkspaceRole();
  const [taskId, setTaskId] = useState("all");
  const [search, setSearch] = useState("");
  const [showAllAgents, setShowAllAgents] = useState(false);
  const [agentSort, setAgentSort] = useState<"recommended" | "activity" | "name">("recommended");
  const [activitiesOpen, setActivitiesOpen] = useState(false);
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [vaultIds, setVaultIds] = useState<string[]>([]);
  const [mcpRequirements, setMcpRequirements] = useState<McpRequirement[]>([]);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");
  const [usageWindow, setUsageWindow] = useState<ResourceUsage["window"]>("30d");
  const [examplesWindow, setExamplesWindow] = useState<ResourceUsage["window"]>("30d");
  const [taskQuestion, setTaskQuestion] = useState("");
  const [askOmaBusy, setAskOmaBusy] = useState(false);
  const [askOmaError, setAskOmaError] = useState("");
  const [askOmaNeedsSetup, setAskOmaNeedsSetup] = useState(false);
  const [askOmaFile, setAskOmaFile] = useState<File | null>(null);
  const [askOmaClarification, setAskOmaClarification] = useState<{ question: string; fileIds: string[]; fileName?: string } | null>(null);
  const askOmaFileInput = useRef<HTMLInputElement>(null);
  const [askOmaResult, setAskOmaResult] = useState<
    | { mode: "discover"; sessionId: string; request: string; reply: string; summary: AskOmaBuilderSummary; fileIds: string[]; fileName?: string }
    | { mode: "knowledge"; sessionId: string; reply: string }
    | null
  >(null);

  const agentsQuery = useApiQuery<{ data: AgentRecord[] }>("/v1/agents", { status: "active", limit: "100" });
  const skillsQuery = useApiQuery<{ data: Skill[] }>("/v1/skills", undefined, { quiet: true });
  const directoryQuery = useApiQuery<{ data: DirectoryItem[] }>("/v1/mcp-registry", undefined, { quiet: true });
  const environmentsQuery = useApiQuery<{ data: Environment[] }>("/v1/environments", undefined, { quiet: true });
  const vaultsQuery = useApiQuery<{ data: Vault[] }>("/v1/vaults", { limit: "200", session_attachable: "true" }, { quiet: true });
  const canViewUsage = workspaceRole.data?.principal.type === "user" && (workspaceRole.data.role === "admin" || workspaceRole.data.role === "owner");
  const canViewAgentUsage = workspaceRole.data?.principal.type === "user";
  const usageQuery = useApiQuery<{ data: ResourceUsage; data_refreshed_at: string }>("/v1/oma/analytics/resource_usage", { window: usageWindow }, { enabled: !!canViewUsage, quiet: true });
  const agentUsageQuery = useApiQuery<{ data: AgentUsage; data_refreshed_at: string }>("/v1/oma/analytics/agent_usage", undefined, { enabled: !!canViewAgentUsage, quiet: true });
  const examplesQuery = useApiQuery<{ data: SessionExamples; data_refreshed_at: string }>("/v1/oma/analytics/session_examples", { window: examplesWindow }, { quiet: true });

  const skills = skillsQuery.data?.data ?? [];
  const directory = directoryQuery.data?.data ?? [];
  const environments = (environmentsQuery.data?.data ?? []).filter((environment) => environment.status !== "archived");
  const vaults = vaultsQuery.data?.data ?? [];
  const missingMcpCredentials = mcpRequirements.filter((requirement) => requirement.requires_vault && !requirement.covered);

  useEffect(() => {
    if (!activeAgentId) {
      setMcpRequirements([]);
      return;
    }
    let cancelled = false;
    const query = new URLSearchParams();
    for (const vaultId of vaultIds) query.append("vault_id", vaultId);
    const agent = (agentsQuery.data?.data ?? []).find((item) => item.id === activeAgentId);
    if (agent?.version) query.set("version", String(agent.version));
    api<{ data: McpRequirement[] }>(`/v1/agents/${encodeURIComponent(activeAgentId)}/mcp-requirements?${query}`)
      .then((result) => { if (!cancelled) setMcpRequirements(result.data); })
      .catch(() => { if (!cancelled) setMcpRequirements([]); });
    return () => { cancelled = true; };
  }, [activeAgentId, agentsQuery.data, api, vaultIds]);
  const task = TASKS.find((item) => item.id === taskId) ?? TASKS[0]!;
  const matched = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const activity = new Map((agentUsageQuery.data?.data.agents ?? []).map((item) => [item.agent_id, item.session_count]));
    return (agentsQuery.data?.data ?? [])
      .filter((agent) => permissions.canUse("agent", agent))
      .map((agent) => ({ agent, fit: fitFor(agent, task.terms, skills, directory) }))
      .filter(({ agent, fit }) => {
        if (task.terms.length && fit.score === 0) return false;
        return !needle || getAgentText(agent, skills, directory).includes(needle);
      })
      .sort((a, b) => {
        if (agentSort === "name") return a.agent.name.localeCompare(b.agent.name);
        const activityDelta = (activity.get(b.agent.id) ?? 0) - (activity.get(a.agent.id) ?? 0);
        if (agentSort === "activity") return activityDelta || a.agent.name.localeCompare(b.agent.name);
        return task.terms.length ? b.fit.score - a.fit.score || activityDelta || a.agent.name.localeCompare(b.agent.name)
          : activityDelta || a.agent.name.localeCompare(b.agent.name);
      });
  }, [agentsQuery.data, permissions, task.terms, skills, directory, search, agentUsageQuery.data, agentSort]);
  const visibleMatched = showAllAgents ? matched : matched.slice(0, 6);
  const activeAgent = (agentsQuery.data?.data ?? []).find((agent) => agent.id === activeAgentId) ?? null;
  const activeAgentBindings = (activeAgent?.mcp_servers ?? []).filter((item): item is McpBinding => !!item && typeof item === "object");

  const openTry = (agent: AgentRecord) => {
    setActiveAgentId(agent.id);
    setPrompt(`Help me ${task.id === "all" ? "with this task" : task.hint.toLowerCase()}. I will provide the relevant context and files.`);
    const readyEnvironment = environments.find((environment) => environment.status === "ready") ?? environments[0];
    setEnvironmentId(readyEnvironment?.id ?? "");
    setVaultIds([]);
    setMcpRequirements([]);
    setStartError("");
  };

  const continueInAgentBuilder = (handoff: { message: string; file_ids: string[]; files: Array<{ id: string; filename: string }> }) => {
    const token = crypto.randomUUID();
    try {
      localStorage.setItem(`oma:ask-oma-builder-handoff:${token}`, JSON.stringify({ ...handoff, created_at: Date.now() }));
    } catch {
      toast.error("Could not prepare the Agent Builder handoff in this browser.");
      return;
    }
    const tab = window.open(`/agents?ask_oma_handoff=${encodeURIComponent(token)}`, "_blank");
    if (!tab) {
      localStorage.removeItem(`oma:ask-oma-builder-handoff:${token}`);
      toast.error("Allow pop-ups for OMA to open Agent Builder in a new tab.");
    } else {
      tab.opener = null;
    }
  };

  const startSession = async (agent: AgentRecord) => {
    if (!permissions.canUse("agent", agent) || !permissions.canCreate("session") || starting) return;
    const starter = prompt.trim();
    if (!starter) { setStartError("Add a starter prompt before starting the Session."); return; }
    if (!isLocalAgent(agent) && !environmentId) { setStartError("Choose an available Environment, or configure one in Workspace Settings."); return; }
    // Open synchronously from the click so browser popup protection allows
    // the new tab even though Session creation is asynchronous.
    const sessionTab = window.open("about:blank", "_blank");
    if (!sessionTab) { setStartError("Allow pop-ups for OMA to open the new Session tab."); return; }
    sessionTab.opener = null;
    setStarting(true);
    setStartError("");
    try {
      const session = await api<{ id: string }>("/v1/sessions", {
        method: "POST",
        body: JSON.stringify({
          agent: { id: agent.id, version: agent.version },
          ...(isLocalAgent(agent) ? {} : { environment_id: environmentId }),
          ...(vaultIds.length ? { vault_ids: vaultIds } : {}),
          title: agent.name,
        }),
      });
      try {
        await api(`/v1/sessions/${encodeURIComponent(session.id)}/events`, {
          method: "POST",
          body: JSON.stringify({ events: [{ type: "user.message", content: [{ type: "text", text: starter }] }] }),
        });
      } catch {
        toast.error("Session created, but the starter message could not be sent. You can continue in the Session.");
        setActiveAgentId(null);
        sessionTab.opener = null;
        sessionTab.location.href = `/sessions/${encodeURIComponent(session.id)}`;
        return;
      }
      setActiveAgentId(null);
      sessionTab.opener = null;
      sessionTab.location.href = `/sessions/${encodeURIComponent(session.id)}`;
    } catch (error) {
      sessionTab.close();
      setStartError(error instanceof Error ? error.message : "Could not start this Session. Check your access and try again.");
    } finally {
      setStarting(false);
    }
  };

  const askOma = async () => {
    const message = taskQuestion.trim();
    if (!message || askOmaBusy) return;
    setAskOmaBusy(true);
    setAskOmaError("");
    setAskOmaNeedsSetup(false);
    setAskOmaResult(null);
    setAskOmaClarification(null);
    try {
      let fileId: string | undefined;
      if (askOmaFile) {
        const body = new FormData();
        body.append("file", askOmaFile);
        const uploaded = await api<{ id: string }>("/v1/files", { method: "POST", body });
        fileId = uploaded.id;
      }
      const fileIds = fileId ? [fileId] : [];
      const route = await api<{ status: "routed" | "clarification_required"; destination?: AskOmaDestination; candidates?: AskOmaDestination[] }>("/v1/ask_oma/route", {
        method: "POST",
        body: JSON.stringify({ question: message, ...(fileIds.length ? { file_ids: fileIds } : {}) }),
      });
      if (route.status === "clarification_required") {
        setAskOmaClarification({ question: message, fileIds, ...(askOmaFile ? { fileName: askOmaFile.name } : {}) });
      } else if (route.destination) {
        await dispatchAskOma(route.destination, message, fileIds, askOmaFile?.name);
      } else {
        throw new Error("Ask OMA could not choose a response path.");
      }
      setTaskQuestion("");
      setAskOmaFile(null);
      if (askOmaFileInput.current) askOmaFileInput.current.value = "";
    } catch (error) {
      setAskOmaError(error instanceof Error ? error.message : "Ask OMA is unavailable right now.");
      setAskOmaNeedsSetup(error instanceof ApiError && error.code === "ask_oma_configuration_required");
    } finally {
      setAskOmaBusy(false);
    }
  };

  const dispatchAskOma = async (destination: AskOmaDestination, message: string, fileIds: string[], fileName?: string) => {
    if (destination === "oma_knowledge") {
      const result = await api<{ status: string; session_id?: string; answer?: string; message?: string }>("/v1/ask_oma/read", {
        method: "POST",
        body: JSON.stringify({ question: message, intent: "explain" }),
      });
      if (result.status !== "completed" || !result.session_id) throw new Error(result.message ?? "Ask OMA could not answer this platform question.");
      setAskOmaResult({ mode: "knowledge", sessionId: result.session_id, reply: result.answer ?? "Ask OMA did not return an answer." });
      return;
    }
    const result = await api<{ session_id: string; reply: string; summary: AskOmaBuilderSummary }>("/v1/ask_oma/builder/conversations", {
      method: "POST",
      body: JSON.stringify({ message, ...(fileIds.length ? { file_ids: fileIds } : {}) }),
    });
    setAskOmaResult({ mode: "discover", sessionId: result.session_id, request: message, reply: result.reply, summary: result.summary, fileIds, ...(fileName ? { fileName } : {}) });
  };

  const chooseAskOmaRoute = async (destination: AskOmaDestination) => {
    if (!askOmaClarification || askOmaBusy) return;
    setAskOmaBusy(true);
    setAskOmaError("");
    setAskOmaNeedsSetup(false);
    try {
      await dispatchAskOma(destination, askOmaClarification.question, askOmaClarification.fileIds, askOmaClarification.fileName);
      setAskOmaClarification(null);
    } catch (error) {
      setAskOmaError(error instanceof Error ? error.message : "Ask OMA is unavailable right now.");
      setAskOmaNeedsSetup(error instanceof ApiError && error.code === "ask_oma_configuration_required");
    } finally {
      setAskOmaBusy(false);
    }
  };

  return (
    <main className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-7xl space-y-7 px-5 py-8 lg:px-8">
        <header className="border-b border-border pb-7">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-brand">Workspace discovery</p>
          <div className="mt-3">
            <div>
              <h1 className="font-display text-3xl font-semibold tracking-tight text-fg sm:text-4xl">Explore workspace capabilities</h1>
              <p className="mt-3 max-w-3xl text-base leading-7 text-fg-muted">Describe what you need, find an Agent your team can use, and start a Session. You can also browse the workspace’s existing examples and resources.</p>
            </div>
          </div>
        </header>

        <section aria-labelledby="ask-oma-explore-heading" className="rounded-md border border-brand/25 bg-brand/5 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><p className="text-xs font-medium uppercase tracking-widest text-brand">Workspace help</p><h2 id="ask-oma-explore-heading" className="mt-1 font-display text-xl font-semibold text-fg">Ask OMA</h2><p className="mt-1 max-w-2xl text-sm text-fg-muted">Ask a question or describe the work you need. OMA will choose whether to answer from platform knowledge or find relevant workspace resources.</p></div>
            <button type="button" onClick={() => setActivitiesOpen(true)} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-brand/25 bg-bg px-3 py-2 text-sm font-medium text-brand transition hover:border-brand/50 hover:bg-brand/5">
              <Clock3 className="size-4" aria-hidden="true" /> Ask OMA Activities
            </button>
          </div>
          <form className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(event) => { event.preventDefault(); void askOma(); }}>
            <label className="min-w-0 flex-1 text-sm font-medium" htmlFor="explore-ask-oma-question">What do you need help with?
              <textarea id="explore-ask-oma-question" className="mt-1 min-h-20 w-full resize-y rounded-md border border-border bg-bg px-3 py-2 text-sm font-normal outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" onChange={(event) => { setTaskQuestion(event.target.value); setAskOmaClarification(null); }} placeholder="For example: how do I create a Vault, or find an Agent to prepare a weekly sales report?" value={taskQuestion} />
            </label>
            <button type="submit" disabled={!taskQuestion.trim() || askOmaBusy} className="inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-md bg-brand px-3 py-2 text-sm font-semibold text-brand-fg hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50">{askOmaBusy ? "Ask OMA is responding…" : "Ask OMA"}<ArrowRight className="size-4" /></button>
          </form>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <input ref={askOmaFileInput} className="sr-only" type="file" accept={ASK_OMA_DOCUMENT_ACCEPT} aria-label="Attach a requirement document" onChange={(event) => { const next = event.currentTarget.files?.[0] ?? null; if (next && next.size > 25 * 1024 * 1024) { setAskOmaError("The document must be 25 MiB or smaller."); event.currentTarget.value = ""; return; } setAskOmaError(""); setAskOmaFile(next); }} />
            <button type="button" onClick={() => askOmaFileInput.current?.click()} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-border bg-bg px-3 py-2 text-sm font-medium text-fg hover:border-border-strong"><Paperclip className="size-4" />Attach requirement document</button>
            {askOmaFile && <span className="inline-flex max-w-full items-center gap-2 rounded-md bg-bg px-3 py-2 text-sm text-fg"><FileText className="size-4 shrink-0 text-fg-muted" /><span className="max-w-72 truncate">{askOmaFile.name}</span><button type="button" aria-label={`Remove ${askOmaFile.name}`} onClick={() => { setAskOmaFile(null); if (askOmaFileInput.current) askOmaFileInput.current.value = ""; }} className="rounded p-1 text-fg-muted hover:bg-bg-surface hover:text-fg"><X className="size-4" /></button></span>}
            <span className="text-xs text-fg-subtle">One requirement document, up to 25 MiB · PDF, Word, Excel, PowerPoint, Markdown, EML, CSV, or JSON</span>
          </div>
          {askOmaClarification && <div className="mt-3 rounded-md border border-border bg-bg p-3"><p className="text-sm font-medium text-fg">Which kind of help do you need?</p><p className="mt-1 text-xs text-fg-muted">Choose the closest option to continue. Your question and attached document will be kept.</p>{askOmaClarification.fileName && <p className="mt-2 text-xs text-fg-subtle">Attached: {askOmaClarification.fileName}</p>}<div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={askOmaBusy} onClick={() => void chooseAskOmaRoute("oma_knowledge")} className="min-h-10 rounded-md border border-border px-3 py-2 text-sm font-medium text-fg hover:bg-bg-surface disabled:opacity-50">Answer a question about OMA</button><button type="button" disabled={askOmaBusy} onClick={() => void chooseAskOmaRoute("workspace_resources")} className="min-h-10 rounded-md border border-border px-3 py-2 text-sm font-medium text-fg hover:bg-bg-surface disabled:opacity-50">Find workspace resources</button></div></div>}
          {askOmaError && <div role="status" className="mt-3 rounded-md border border-danger/30 bg-danger-subtle p-3 text-sm text-danger"><p>{askOmaError}</p>{askOmaNeedsSetup && workspaceRole.canManage && <Link to="/workspace/settings/ask-oma" className="mt-2 inline-block font-semibold underline">Open Ask OMA settings</Link>}</div>}
          {askOmaResult && <div className="mt-4 space-y-3 rounded-md border border-border bg-bg p-4" aria-label={askOmaResult.mode === "knowledge" ? "Ask OMA answer" : "Ask OMA task recommendations"}>
            <div><p className="text-xs font-medium uppercase tracking-wider text-fg-subtle">Ask OMA</p><p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-fg">{askOmaResult.reply}</p></div>
            {askOmaResult.mode === "discover" && <>
              {askOmaResult.fileName && <p className="text-xs text-fg-subtle">Based on {askOmaResult.fileName}</p>}
              {askOmaResult.summary.agent_recommendations.length ? askOmaResult.summary.agent_recommendations.map((recommendation) => <TaskRecommendation key={`${recommendation.agent_id}:${recommendation.version}`} recommendation={recommendation} />)
                : <div className="rounded-md bg-bg-surface p-3"><p className="text-sm text-fg-muted">No clear match was found among the currently available Agents. You can browse the workspace or continue in Agent Builder with this request.</p>{permissions.canCreate("agent") && <button type="button" onClick={() => continueInAgentBuilder({ message: buildAskOmaHandoff(askOmaResult.request, askOmaResult.summary), file_ids: askOmaResult.fileIds, files: askOmaResult.fileName && askOmaResult.fileIds[0] ? [{ id: askOmaResult.fileIds[0], filename: askOmaResult.fileName }] : [] })} className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-md bg-brand px-3 py-2 text-sm font-semibold text-brand-fg hover:bg-brand-hover">Continue in Agent Builder<ArrowRight className="size-4" /></button>}</div>}
              {askOmaResult.summary.skill_recommendations.length > 0 && <p className="text-xs text-fg-muted">Related Skills: {askOmaResult.summary.skill_recommendations.map((skill) => <a key={skill.skill_id} className="ml-1 text-brand underline" href="/skills">{skill.skill_id}</a>)}</p>}
              {askOmaResult.summary.connection_recommendations.length > 0 && <p className="text-xs text-fg-muted">Related Connectors: {askOmaResult.summary.connection_recommendations.map((connection) => <a key={connection.connection_id} className="ml-1 text-brand underline" href="/mcp-catalog">{connection.connection_id}</a>)}</p>}
              <p className="text-xs text-fg-subtle">Recommendations are starting points. Confirm listed prerequisites and conditions before use.</p>
            </>}
          </div>}
        </section>

        <section aria-labelledby="task-categories-heading">
          <div className="mb-3 flex items-end justify-between gap-3">
            <div><p className="text-xs font-medium uppercase tracking-widest text-fg-subtle">Browse by task</p><h2 id="task-categories-heading" className="mt-1 font-display text-xl font-semibold text-fg">What are you working on?</h2><p className="mt-1 text-sm text-fg-muted">Choose a task area to narrow the list. Matches use each Agent’s description and configured resources.</p></div>
          </div>
          <div className="flex flex-wrap gap-2">
            {TASKS.map((item) => {
              const selected = item.id === taskId;
              return <button key={item.id} type="button" onClick={() => { setTaskId(item.id); setAgentSort("recommended"); setActiveAgentId(null); setShowAllAgents(false); }} aria-pressed={selected} className={`min-h-10 rounded-full border px-4 py-2 text-sm font-medium transition-colors ${selected ? "border-brand bg-brand/5 text-brand ring-1 ring-brand/20" : "border-border bg-bg text-fg hover:border-border-strong hover:bg-bg-surface/40"}`}>
                {item.label}
              </button>;
            })}
          </div>
        </section>

        <section aria-labelledby="recommendations-heading">
          <div className="mb-3 flex items-end justify-between gap-3">
            <div><p className="text-xs font-medium uppercase tracking-widest text-fg-subtle">Available to try</p><h2 id="recommendations-heading" className="mt-1 font-display text-xl font-semibold text-fg">{task.id === "all" ? "Workspace Agents" : `Suggested for ${task.label}`}</h2></div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-sm text-fg-muted">Sort
                <select aria-label="Sort Agents" value={agentSort} onChange={(event) => setAgentSort(event.target.value as typeof agentSort)} className="ml-2 h-10 rounded-md border border-border bg-bg px-3 text-sm text-fg">
                  <option value="recommended">{task.id === "all" ? "Most active · 30 days" : "Best task match · then activity"}</option>
                  {task.id !== "all" && <option value="activity">Most active · 30 days</option>}
                  <option value="name">Name A–Z</option>
                </select>
              </label>
              <label className="relative block">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" aria-hidden="true" />
                <span className="sr-only">Filter available Agents</span>
                <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Filter Agents" className="h-10 w-56 max-w-full rounded-md border border-border bg-bg pl-9 pr-3 text-sm text-fg outline-none transition focus:border-brand focus:ring-2 focus:ring-brand/20" />
              </label>
              <a href="/agents" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-1 text-sm font-medium text-fg-muted hover:text-brand">All Agents <ArrowRight className="size-4" /></a>
            </div>
          </div>
          {agentsQuery.isLoading ? <div className="rounded-md border border-border p-5 text-sm text-fg-muted">Loading Agents available to you…</div>
            : agentsQuery.isError ? <div className="rounded-md border border-danger/30 bg-danger-subtle p-5 text-sm text-danger">Agents could not be loaded. Retry from the <a className="underline" href="/agents">Agents page</a>.</div>
            : matched.length === 0 ? <div className="rounded-md border border-border bg-bg-surface/30 p-6">
              <h3 className="font-semibold text-fg">No matching Agent is available yet</h3>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-fg-muted">Try another task category or change the Agent filter above. Agents appear here when they are active and your current Workspace access allows you to use them.</p>
              <div className="mt-4 flex flex-wrap gap-2"><a className="rounded-md border border-border px-3 py-2 text-sm font-medium text-fg hover:bg-bg-surface" href="/agents" target="_blank" rel="noopener noreferrer">Browse all Agents</a></div>
            </div>  : <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
              {visibleMatched.map(({ agent, fit }) => {
                const bindings = (agent.mcp_servers ?? []).filter((item): item is McpBinding => !!item && typeof item === "object");
                const boundSkills = (agent.skills ?? []).map((entry) => {
                  const id = entry && typeof entry === "object" ? plain((entry as { skill_id?: unknown }).skill_id) : "";
                  const version = entry && typeof entry === "object" ? plain((entry as { version?: unknown }).version) : "";
                  const name = skills.find((skill) => skill.id === id)?.display_title ?? skills.find((skill) => skill.id === id)?.name ?? id;
                  return version && name ? `${name} · v${version}` : name;
                }).filter(Boolean);
                const tools = (agent.tools ?? []).filter((item): item is Tool => !!item && typeof item === "object");
                const customTools = tools.filter((item) => item.type === "custom");
                const toolsets = tools.filter((item) => item.type !== "custom");
                const canReuse = permissions.canUpdate("agent", agent);
                const activeSessions = agentUsageQuery.data ? agentUsageQuery.data.data.agents.find((item) => item.agent_id === agent.id)?.session_count ?? 0 : null;
                const fitText = task.id === "all" ? "Available to your Workspace role" : fit.evidence.length ? `Suggested for ${task.label} based on this Agent’s setup` : "Review its setup to see if it fits";
                return <article key={agent.id} className="flex min-w-0 flex-col rounded-lg border border-border bg-bg transition-colors hover:border-border-strong">
                  <div className="flex flex-1 flex-col p-4">
                    <div className="flex items-start gap-3">
                      <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md bg-brand/10 text-brand"><Bot className="size-5" aria-hidden="true" /></div>
                      <div className="min-w-0 flex-1"><h3 className="font-display text-base font-semibold text-fg">{agent.name}</h3><p className="mt-1 line-clamp-2 text-sm leading-5 text-fg-muted">{agent.description || "No summary has been added for this Agent yet."}</p></div>
                    </div>
                    <p className="mt-2 text-xs text-fg-subtle">{activeSessions === null ? (agentUsageQuery.isError ? "Activity unavailable" : "Loading activity…") : `${activeSessions} Sessions · last 30 days`}</p>
                    <p className="mt-3 min-h-10 text-xs leading-5 text-fg-subtle">{fitText}. Recommendations are a starting point, not a guarantee.</p>
                    <div className="mt-3 flex flex-wrap gap-1.5" aria-label={`${agent.name} configured resources`}>
                      <span className="rounded-full bg-bg-surface px-2.5 py-1 text-xs text-fg-muted">{boundSkills.length} Skills</span>
                      <span className="rounded-full bg-bg-surface px-2.5 py-1 text-xs text-fg-muted">{bindings.length} Connectors</span>
                      <span className="rounded-full bg-bg-surface px-2.5 py-1 text-xs text-fg-muted">{customTools.length + toolsets.length} Tools</span>
                    </div>
                    <details className="mt-3 border-t border-border pt-3">
                      <summary className="cursor-pointer text-sm font-medium text-brand">Configuration details</summary>
                      <div className="mt-3 grid gap-2">
                        <ResourceGroup icon={<BookOpen className="size-4" />} label="Skills" empty="None bound" items={boundSkills} />
                        <ResourceGroup icon={<Cable className="size-4" />} label="Connector / MCP" empty="None bound" items={bindings.map((binding) => `${binding.name || binding.url || "Unnamed server"}${binding.allowed_tools?.length ? ` · ${binding.allowed_tools.join(", ")}` : ""}`)} note={bindings.length ? `Directory: ${bindings.map((binding) => directory.some((entry) => (binding.name && entry.name.toLowerCase() === binding.name.toLowerCase()) || (binding.url && entry.url === binding.url)) ? "listed" : "no matching entry").join(", ")}. Authorization and reachability are not checked.` : undefined} />
                        <ResourceGroup icon={<Wrench className="size-4" />} label="Custom tools" empty="None configured" items={customTools.map((tool) => tool.description ? `${tool.name || "Unnamed tool"} — ${tool.description}` : tool.name || "Unnamed tool")} note={toolsets.length ? `${toolsets.map((tool) => tool.name || tool.type || "Toolset").join(", ")} toolset${toolsets.length > 1 ? "s" : ""} also configured` : undefined} />
                        <ResourceGroup icon={<Database className="size-4" />} label="Environment" empty="Selected when you try it" items={agentEnvironmentName(agent, environments)} note="A Session uses the Environment selected at launch." />
                      </div>
                    </details>
                    <div className="mt-auto flex flex-wrap gap-2 pt-4">
                      <button type="button" onClick={() => openTry(agent)} aria-label={`Try ${agent.name}`} disabled={!permissions.canCreate("session")} className="inline-flex min-h-10 items-center gap-1.5 rounded-md bg-brand px-3 py-2 text-sm font-semibold text-brand-fg transition hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50">Try Agent <ArrowRight className="size-4" /></button>
                      {canReuse && <a href={`/agents/${encodeURIComponent(agent.id)}?edit=builder`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center rounded-md border border-border px-3 py-2 text-sm font-medium text-fg transition hover:bg-bg-surface">Reuse as draft</a>}
                    </div>
                  </div>
                </article>;
              })}
            </div>}
          {!agentsQuery.isLoading && !agentsQuery.isError && matched.length > 6 && <button type="button" onClick={() => setShowAllAgents((current) => !current)} className="mt-4 min-h-10 rounded-md border border-border px-4 py-2 text-sm font-medium text-fg transition hover:bg-bg-surface">{showAllAgents ? "Show fewer Agents" : `Show all ${matched.length} Agents`}</button>}
        </section>

        <Dialog open={!!activeAgent} onOpenChange={(open) => { if (!open && !starting) { setActiveAgentId(null); setStartError(""); } }}>
          {activeAgent && <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
            <DialogHeader>
              <DialogTitle className="font-display">Try {activeAgent.name}</DialogTitle>
              <DialogDescription>Choose a starter prompt, execution environment, and any Vaults this Agent needs to reach its MCP services.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <label className="block text-sm font-medium text-fg">Starter prompt<textarea aria-label="Starter prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={4} className="mt-2 block w-full resize-y rounded-md border border-border bg-bg px-3 py-2.5 text-sm leading-6 text-fg outline-none focus:border-brand focus:ring-2 focus:ring-brand/20" /></label>
              {!isLocalAgent(activeAgent) && <label className="block text-sm font-medium text-fg">Execution Environment<select aria-label="Execution Environment" value={environmentId} onChange={(event) => setEnvironmentId(event.target.value)} className="mt-2 block h-11 w-full rounded-md border border-border bg-bg px-3 text-sm text-fg outline-none focus:border-brand">{environments.length === 0 && <option value="">No Environment available</option>}{environments.map((environment) => <option key={environment.id} value={environment.id}>{environment.name}{environment.status && environment.status !== "ready" ? ` · ${environment.status}` : ""}</option>)}</select><span className="mt-1 block text-xs font-normal text-fg-subtle">Choose an Environment available to this Workspace.</span></label>}
              {(activeAgentBindings.length > 0 || mcpRequirements.length > 0) && <fieldset className="rounded-md border border-border p-3"><legend className="px-1 text-sm font-medium text-fg">Credential Vaults <span className="font-normal text-fg-subtle">(optional)</span></legend>{mcpRequirements.length > 0 && <p className="mb-2 text-xs text-fg-subtle">This Agent topology uses {mcpRequirements.length} MCP {mcpRequirements.length === 1 ? "service" : "services"}. Select Vaults that provide their credentials.</p>}{vaults.length > 0 ? <div className="max-h-48 space-y-2 overflow-y-auto pr-1">{vaults.map((vault) => <label key={vault.id} className="flex cursor-pointer items-center gap-2 text-sm text-fg"><input type="checkbox" checked={vaultIds.includes(vault.id)} onChange={() => setVaultIds((current) => current.includes(vault.id) ? current.filter((id) => id !== vault.id) : [...current, vault.id])} className="rounded accent-brand" />{vault.name}</label>)}</div> : <p className="text-xs text-fg-subtle">No Session attachable Vaults are available. <a href="/vaults" target="_blank" rel="noopener noreferrer" className="text-brand underline">Manage Vaults</a>.</p>}{missingMcpCredentials.length > 0 && <p role="status" className="mt-2 rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-xs text-warning">No selected Vault covers {missingMcpCredentials.map((item) => item.host).join(", ")}. The Session may not be able to authenticate to these MCP services.</p>}</fieldset>}
              {startError && <p role="alert" className="rounded-md border border-danger/30 bg-danger-subtle p-3 text-sm text-danger">{startError}</p>}
              {!permissions.canCreate("session") && <p className="text-right text-xs text-fg-subtle">Your current role cannot create Sessions.</p>}
              {!isLocalAgent(activeAgent) && environments.length === 0 && <p className="text-right text-xs text-warning">No Environment is available. Configure one in <a className="underline" href="/workspace/settings">Workspace Settings</a> before starting.</p>}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4"><button type="button" onClick={() => { setActiveAgentId(null); setStartError(""); }} disabled={starting} className="min-h-10 px-2 text-sm text-fg-muted hover:text-fg disabled:opacity-50">Cancel</button><button type="button" disabled={starting || !permissions.canCreate("session") || (!isLocalAgent(activeAgent) && environments.length === 0)} onClick={() => void startSession(activeAgent)} className="inline-flex min-h-10 items-center gap-2 rounded-md bg-brand px-4 py-2 text-sm font-semibold text-brand-fg hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50">{starting ? "Starting…" : "Start Session"}<ArrowRight className="size-4" /></button></div>
          </DialogContent>}
        </Dialog>

        {canViewUsage && <section aria-labelledby="resource-usage-heading" className="rounded-md border border-border bg-bg-surface/20 p-4 sm:p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div><p className="text-xs font-medium uppercase tracking-widest text-fg-subtle">Workspace adoption</p><h2 id="resource-usage-heading" className="mt-1 font-display text-xl font-semibold text-fg">Resource usage</h2>
              <p className="mt-1 text-sm text-fg-muted">{usageWindow === "all" ? "All time" : `Last ${usageWindow.slice(0, -1)} days`} · {usageQuery.data?.data.sample_size ?? 0} Sessions in this sample. Counts show activity, not quality or success; Skill counts are Sessions with a custom Skill bound, not confirmed instruction use.</p></div>
            <label className="text-sm font-medium text-fg">Time window<select aria-label="Usage time window" value={usageWindow} onChange={(event) => setUsageWindow(event.target.value as ResourceUsage["window"])} className="ml-2 h-10 rounded-md border border-border bg-bg px-3 text-sm">
              <option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="90d">Last 90 days</option><option value="all">All time</option>
            </select></label>
          </div>
          {usageQuery.isError ? <p role="status" className="mt-4 text-sm text-fg-muted">Workspace usage is currently unavailable.</p>
            : usageQuery.isLoading ? <p className="mt-4 text-sm text-fg-muted">Loading Workspace usage…</p>
            : <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <UsageBarGroup label="Agents" measure="Sessions" unit="Sessions" empty="No Agent Sessions in this period." items={usageQuery.data?.data.agents ?? []} />
              <UsageBarGroup label="Custom Skills" measure="Sessions with Skill bound · usage proxy" unit="Sessions" empty="No custom Skills bound to Sessions in this period." items={usageQuery.data?.data.skills.map((item) => ({ ...item, name: skills.find((skill) => skill.id === item.id)?.display_title ?? skills.find((skill) => skill.id === item.id)?.name ?? item.name })) ?? []} />
              <UsageBarGroup label="Connectors · MCP" measure="Observed calls" unit="calls" empty="No observed MCP calls in this period." items={usageQuery.data?.data.mcp ?? []} />
              <UsageBarGroup label="Custom & extended tools" measure="Observed calls · shell/file tools excluded" unit="calls" empty="No observed custom or extended tool calls in this period." items={usageQuery.data?.data.custom_tools ?? []} />
              <UsageBarGroup label="Environments" measure="Sessions" unit="Sessions" empty="No Environment Sessions in this period." items={usageQuery.data?.data.environments ?? []} />
            </div>}
        </section>}

        <section aria-labelledby="session-examples-heading" className="rounded-md border border-border bg-bg-surface/20 p-4 sm:p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div><p className="text-xs font-medium uppercase tracking-widest text-fg-subtle">Learn from Workspace use</p><h2 id="session-examples-heading" className="mt-1 font-display text-xl font-semibold text-fg">Examples from real Sessions</h2>
              <p className="mt-1 text-sm text-fg-muted">Grouped from {examplesQuery.data?.data.sample_size ?? 0} recent Sessions, sampling up to 300. Task categories are inferred from resource configuration and event types. Conversation text, resource names, and tool inputs are omitted. These signals describe activity, not task success.</p></div>
            <label className="text-sm font-medium text-fg">Time window<select aria-label="Examples time window" value={examplesWindow} onChange={(event) => setExamplesWindow(event.target.value as ResourceUsage["window"])} className="ml-2 h-10 rounded-md border border-border bg-bg px-3 text-sm">
              <option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="90d">Last 90 days</option><option value="all">All time</option>
            </select></label>
          </div>
          {examplesQuery.isError ? <p role="status" className="mt-4 text-sm text-fg-muted">Session examples are currently unavailable.</p>
            : examplesQuery.isLoading ? <p className="mt-4 text-sm text-fg-muted">Loading Session examples…</p>
            : examplesQuery.data?.data.examples.length ? <div className="mt-4 grid gap-3 md:grid-cols-2">
              {examplesQuery.data.data.examples.slice(0, 6).map((example, index) => <article key={`${example.task_type}:${index}`} className="rounded-md border border-border bg-bg p-4">
                <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="text-xs font-medium uppercase tracking-wider text-brand">{example.task_type}</p><h3 className="mt-1 font-semibold text-fg">{example.session_count} Session{example.session_count === 1 ? "" : "s"} with this pattern</h3></div>{example.source_session_url && <a className="text-sm font-medium text-brand hover:underline" href={example.source_session_url} target="_blank" rel="noopener noreferrer">Open a source Session <ArrowRight className="inline size-4" /></a>}</div>
                <p className="mt-3 text-sm leading-6 text-fg-muted">{example.resources.agent ? "Agent" : "Agent not recorded"} · {example.resources.skills} Skill{example.resources.skills === 1 ? "" : "s"} bound · {example.resources.mcp_servers} MCP connector{example.resources.mcp_servers === 1 ? "" : "s"} configured, {example.resources.mcp_calls} observed call{example.resources.mcp_calls === 1 ? "" : "s"} · {example.resources.custom_tools} Custom Tool{example.resources.custom_tools === 1 ? "" : "s"} configured, {example.resources.custom_tool_calls} observed call{example.resources.custom_tool_calls === 1 ? "" : "s"}</p>
                <p className="mt-2 text-xs text-fg-subtle">{example.environment_category} · {example.output_type} · {example.result_signal}</p>
              </article>)}
            </div> : <p className="mt-4 text-sm text-fg-muted">No Session patterns were found in this time window yet.</p>}
        </section>

        <section className="grid gap-3 border-t border-border pt-6 sm:grid-cols-2">
          <a href="/skills" target="_blank" rel="noopener noreferrer" className="group rounded-md border border-border p-4 transition hover:border-border-strong hover:bg-bg-surface/30"><span className="flex items-center gap-2 text-sm font-semibold text-fg"><BookOpen className="size-4 text-brand" />Browse Skills</span><span className="mt-1 block text-sm text-fg-muted">Explore capabilities that can be added to Agent configurations.</span></a>
          <a href="/mcp-catalog" target="_blank" rel="noopener noreferrer" className="group rounded-md border border-border p-4 transition hover:border-border-strong hover:bg-bg-surface/30"><span className="flex items-center gap-2 text-sm font-semibold text-fg"><Cable className="size-4 text-brand" />Browse Connector directory</span><span className="mt-1 block text-sm text-fg-muted">Find directory entries independently of Agent bindings and credentials.</span></a>
        </section>

        <details className="rounded-md border border-border">
          <summary className="cursor-pointer list-none p-4 text-sm font-medium text-fg"><span className="inline-flex items-center gap-2"><FileText className="size-4 text-brand" />How OMA Sessions run</span><span className="float-right text-xs text-fg-subtle">45 sec · On-premise architecture</span></summary>
          <video className="block aspect-video w-full border-y border-border bg-[#080d16]" controls playsInline preload="none" poster="/videos/oma-architecture-overview-poster.png" aria-label="A 45-second animated overview of an OMA Session request and isolated sandbox execution"><source src="/videos/oma-architecture-overview.mp4" type="video/mp4" />Your browser does not support embedded video.</video>
          <p className="px-4 py-3 text-xs text-fg-muted">Illustrative architecture and timing. Sandbox operations run through the connected worker and isolated sandbox.</p>
        </details>
        <a href="/showcase/" target="_blank" rel="noopener noreferrer" className="group flex min-h-16 items-center justify-between gap-4 rounded-md border border-border bg-bg-surface/20 px-4 py-3 transition hover:border-border-strong hover:bg-bg-surface/50"><span><span className="block text-xs font-medium uppercase tracking-widest text-brand">See it in action</span><span className="mt-1 block text-sm font-semibold text-fg">Explore OMA showcases</span></span><span className="inline-flex items-center gap-1 text-sm font-medium text-brand">Open showcase <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" /></span></a>
      </div>
      <Dialog open={activitiesOpen} onOpenChange={setActivitiesOpen}>
        <DialogContent className="top-0 right-0 bottom-0 left-auto h-dvh w-[80vw] max-w-[80rem] sm:max-w-[80rem] translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 rounded-none border-l border-border bg-bg p-0 text-fg shadow-xl">
          <DialogHeader className="border-b border-border bg-bg px-6 py-5 pr-14">
            <DialogTitle className="font-display text-xl">Ask OMA Activities</DialogTitle>
            <DialogDescription>Review your previous Ask OMA conversations without leaving Explore.</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-hidden"><AskOmaHistory embedded /></div>
        </DialogContent>
      </Dialog>
    </main>
  );
}

function agentEnvironmentName(agent: AgentRecord, environments: Environment[]) {
  const configured = (agent as AgentRecord & { environment_id?: string }).environment_id;
  const name = configured ? environments.find((environment) => environment.id === configured)?.name : undefined;
  return name ? [name] : [];
}

function ResourceGroup({ icon, label, empty, items, note }: { icon: React.ReactNode; label: string; empty: string; items: string[]; note?: string }) {
  return <div className="min-w-0 rounded-md bg-bg-surface/40 p-3"><div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-fg-subtle">{icon}{label}</div>{items.length ? <ul className="mt-2 space-y-1">{items.slice(0, 3).map((item, index) => <li key={`${item}-${index}`} className="truncate text-sm text-fg" title={item}>{item}</li>)}</ul> : <p className="mt-2 text-sm text-fg-muted">{empty}</p>}{note && <p className="mt-2 text-xs leading-5 text-fg-subtle">{note}</p>}</div>;
}

function UsageBarGroup({ label, measure, unit, empty, items }: { label: string; measure: string; unit: string; empty: string; items: UsageRecord[] }) {
  const topItems = [...items].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 5);
  const max = Math.max(1, ...topItems.map((item) => item.count));
  return <section className="min-w-0 rounded-lg border border-border bg-bg p-4" aria-label={`${label} ${measure}`}>
    <div className="flex items-baseline justify-between gap-2"><h3 className="truncate text-sm font-semibold text-fg">{label}</h3><span className="shrink-0 text-xs text-fg-subtle">{measure}</span></div>
    {topItems.length === 0 ? <p className="mt-4 text-sm text-fg-muted">{empty}</p> : <ol className="mt-4 space-y-3">
      {topItems.map((item) => <li key={item.id} className="min-w-0">
        <div className="mb-1 flex min-w-0 items-center justify-between gap-3 text-sm"><span className="truncate text-fg" title={item.name}>{item.name}</span><span className="shrink-0 font-mono text-xs tabular-nums text-fg-muted">{item.count.toLocaleString()} {unit}</span></div>
        <div role="progressbar" aria-label={`${item.name}: ${item.count} ${unit}`} aria-valuemin={0} aria-valuemax={max} aria-valuenow={item.count} className="h-1.5 overflow-hidden rounded-full bg-bg-surface"><div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(item.count > 0 ? 2 : 0, (item.count / max) * 100)}%` }} /></div>
        {unit === "calls" && item.sample_size !== undefined && <p className="mt-1 text-xs text-fg-subtle">Across {item.sample_size.toLocaleString()} Sessions</p>}
      </li>)}
    </ol>}
  </section>;
}

function TaskRecommendation({ recommendation }: { recommendation: AskOmaBuilderAgentRecommendation }) {
  return <article className="rounded-md border border-border p-3">
    <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-semibold text-fg">{recommendation.name}</h3><p className="mt-1 text-sm text-fg-muted">{recommendation.reason}</p></div><a className="inline-flex min-h-9 items-center gap-1 rounded-md border border-border px-3 py-1.5 text-sm font-medium text-fg hover:bg-bg-surface" href={`/agents/${encodeURIComponent(recommendation.agent_id)}`} aria-label={`View ${recommendation.name}`}>View Agent <ArrowRight className="size-4" /></a></div>
    {recommendation.prerequisites.length > 0 && <p className="mt-2 text-sm text-fg-muted"><span className="font-medium text-fg">Prerequisites:</span> {recommendation.prerequisites.join(" · ")}</p>}
    {recommendation.gaps.length > 0 && <p className="mt-2 text-sm text-fg-muted"><span className="font-medium text-fg">Missing:</span> {recommendation.gaps.join(" · ")}</p>}
    {recommendation.conditions_to_confirm.length > 0 && <p className="mt-2 text-sm text-fg-muted"><span className="font-medium text-fg">Confirm:</span> {recommendation.conditions_to_confirm.join(" · ")}</p>}
  </article>;
}

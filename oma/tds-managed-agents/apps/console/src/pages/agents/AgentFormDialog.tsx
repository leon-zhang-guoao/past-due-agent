import { useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useNavigate } from "react-router";
import { FileText, SparklesIcon } from "lucide-react";
import yaml from "js-yaml";
import type {
  AskOmaBuilderAgentDraftPreview,
  AskOmaBuilderAgentRecommendation, AskOmaBuilderConversation, AskOmaBuilderSessionEvidenceSelection, AskOmaBuilderSummary, AskOmaBuilderTurnResult,
  CustomToolConfig, PresentationRendererCapability,
} from "@open-managed-agents/api-types";

import { ApiError, useApi } from "../../lib/api";
import { BuilderComposition, publishedHandoffs, type CallableHandoff } from "./BuilderComposition";
import { SkillVersionSelector } from "./SkillVersionSelector";
import { useResourcePermissions } from "../../hooks/useResourcePermissions";
import { useWorkspaceRole } from "../../hooks/useWorkspaceRole";
import { useApiQuery } from "../../lib/useApiQuery";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectGroup, SelectGroupLabel, SelectOption } from "../../components/Select";
import { Combobox } from "../../components/Combobox";
import { McpServerPickerModal } from "../../components/McpServerPickerModal";
import { BusinessConnectionPickerModal } from "../../components/BusinessConnectionPickerModal";
import { Modal } from "../../components/Modal";
import { AskOmaScopeNotice } from "../../components/AskOmaScopeNotice";
import {
  PromptInput,
  PromptInputButton,
  PromptInputFooter,
  PromptInputHeader,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
  usePromptInputAttachments,
  type PromptInputFile,
} from "../../components/ai-elements/prompt-input";
import { MCP_REGISTRY, type McpRegistryEntry } from "../../data/mcp-registry";
import { METABASE_READ_TOOLS, isManagedPaperlessMcpUrl, sameMcpUrl, type RegisteredMcpConnection, type RegisteredMcpResponse } from "../../data/registered-mcp";
import { validateAgentSubmission } from "./agent-form-utils";
import { AGENT_TEMPLATE_DETAILS, AGENT_TEMPLATES, recommendAgentTemplates, type AgentTemplate } from "../../data/templates";
import type { ModelCard } from "@open-managed-agents/api-types";
import {
  getMcpToolAccessMode,
  getMcpToolNames,
  setMcpAllowedToolSelected,
  setMcpToolAccessMode,
  setMcpToolSelected,
  type McpServerConfig,
  type McpToolAccessMode,
} from "./mcp-tool-access";
import {
  KNOWN_ACP_AGENTS,
  resolveKnownAgent,
} from "@open-managed-agents/acp-runtime/known-agents";
import { AgentVersionDraftPreview } from "./AgentVersionDraftPreview";
import { BuilderSessionHistory } from "./BuilderSessionHistory";
import type { AgentRecord as Agent } from "../../types/agent";
import {
  listSelectableHarnesses,
  harnessStatusClass,
  resolveHarnessManifest,
  type HarnessManifest,
  type HarnessRegistryResponse,
} from "../../lib/harnesses";

type McpEntry = Required<Pick<McpServerConfig, "name" | "type" | "url">>
  & Pick<McpServerConfig, "allowed_tools" | "denied_tools">;
type McpRegistryDraft = {
  enabled: boolean;
  visibility: "workspace" | "private";
  description: string;
  systems: string;
  data: string;
  dirty: boolean;
};
interface SkillEntry {
  type: "anthropic" | "custom" | "prompt";
  skill_id: string;
  version?: string;
}
interface CallableEntry {
  type: "agent";
  id: string;
  version: number;
}

const ANTHROPIC_SKILLS = [
  { id: "xlsx", label: "Excel (xlsx)" },
  { id: "pdf", label: "PDF" },
  { id: "pptx", label: "PowerPoint (pptx)" },
  { id: "docx", label: "Word (docx)" },
];

const ANTHROPIC_SKILL_IDS = new Set(ANTHROPIC_SKILLS.map((skill) => skill.id));
const PAPERLESS_MCP_TOOLS = [
  { name: "search_documents", description: "Search documents and return metadata only." },
  { name: "get_document_metadata", description: "Inspect metadata for one document." },
];

function isMirroredAnthropicDocumentSkill(skill: { id: string; name: string }): boolean {
  // Main Node may return the platform's mirrored built-ins under an opaque
  // Skill ID (for example, skill_builtin_xlsx).  Their stable display name is
  // still the native capability, so filter by both fields for business users.
  return ANTHROPIC_SKILL_IDS.has(skill.id.trim().toLowerCase())
    || ANTHROPIC_SKILL_IDS.has(skill.name.trim().toLowerCase());
}

// AMA spec built-in tool names — must match
// `BetaManagedAgentsAgentToolConfig.name` enum in the SDK. Source of
// truth lives in the agent_toolset_20260401 toolset; emitting unknown
// names here would still validate at the API layer but produces a tool
// the runtime never wires.
const BUILTIN_TOOLS: Array<{ name: string; label: string; description: string }> = [
  { name: "bash", label: "bash", description: "Run shell commands in the sandbox" },
  { name: "edit", label: "edit", description: "In-place file edits" },
  { name: "read", label: "read", description: "Read files from the sandbox FS" },
  { name: "write", label: "write", description: "Create or overwrite files" },
  { name: "glob", label: "glob", description: "Pattern-match file paths" },
  { name: "grep", label: "grep", description: "Search file contents" },
  { name: "decide", label: "decide", description: "Ask one yes-or-no or multiple-choice question using a Decisions-capable Model Card." },
  { name: "declare_artifact", label: "declare_artifact", description: "Attach a finished file or Bundle to the reply when the environment supports output collection." },
  { name: "web_fetch", label: "web_fetch", description: "Fetch a URL → markdown. Default for any web read." },
  { name: "web_search", label: "web_search", description: "Web search via DuckDuckGo. Default for lookups." },
  { name: "browser", label: "browser (opt-in)", description: "Heavy multi-step browser session (navigate / click / screenshot). Off by default — LLMs over-reach for it on simple lookups. Enable only when you need interactive navigation, JS-rendered SPAs, or auth flows." },
  { name: "send_notification", label: "send_notification (opt-in)", description: "Share through an active workspace email, Slack, or Teams transport. Off by default; it requires confirmation unless explicitly set to always_allow. Automatic email delivery is limited to approved domains." },
];

const RESPONSE_RENDERERS: Array<PresentationRendererCapability & { label: string; description: string }> = [
  { renderer: "io.vega-lite.chart", version: "1.0.0", label: "Vega-Lite charts", description: "Trends, comparisons, distributions, and grouped business charts." },
  { renderer: "dev.tanstack.table", version: "1.0.0", label: "TanStack data tables", description: "Sortable detail tables for analysis results." },
  { renderer: "org.apache.echarts", version: "1.0.0", label: "Apache ECharts", description: "Interactive dashboards, heatmaps, Sankey flows, and complex business charts." },
  { renderer: "org.mermaid.diagram", version: "1.0.0", label: "Mermaid diagrams", description: "Business workflows, approval paths, system context, and relationships." },
];

type ToolOverride = "default" | "always_allow" | "always_ask" | "disabled";

// Output format is business-facing state, stored in the existing system
// prompt so creating or editing an agent remains wire-compatible.
const OUTPUT_FORMAT_MARKER = "\n\nResponse format:\n";

function splitOutputFormat(system: string): { system: string; outputFormat: string } {
  const markerIndex = system.lastIndexOf(OUTPUT_FORMAT_MARKER);
  if (markerIndex < 0) return { system, outputFormat: "" };
  return {
    system: system.slice(0, markerIndex),
    outputFormat: system.slice(markerIndex + OUTPUT_FORMAT_MARKER.length),
  };
}
interface CustomToolDraft {
  name: string;
  description: string;
  inputSchema: string;
  /** Optional third-party operator UI descriptor, kept as editable JSON. */
  interactionRenderer: string;
}

type CustomToolField = {
  name: string;
  type: "string" | "number" | "integer" | "boolean" | "enum" | "object" | "array";
  description: string;
  required: boolean;
  options: string;
};

function customToolFields(schemaText: string): CustomToolField[] {
  try {
    const schema = JSON.parse(schemaText) as { properties?: Record<string, Record<string, unknown>>; required?: string[] };
    return Object.entries(schema.properties ?? {}).map(([name, raw]) => ({
      name,
      type: raw && typeof raw === "object" ? Array.isArray(raw.enum) ? "enum" : (raw.type as CustomToolField["type"]) ?? "string" : "string",
      description: raw && typeof raw === "object" && typeof raw.description === "string" ? raw.description : "",
      required: (schema.required ?? []).includes(name),
      options: raw && typeof raw === "object" && Array.isArray(raw.enum) ? raw.enum.map(String).join(", ") : "",
    }));
  } catch {
    return [];
  }
}

function updateCustomToolFields(schemaText: string, update: (fields: CustomToolField[]) => CustomToolField[]): string {
  let schema: Record<string, unknown> = { type: "object", properties: {}, required: [] };
  try {
    const parsed = JSON.parse(schemaText) as Record<string, unknown>;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) schema = parsed;
  } catch { /* Start from an empty object schema while the user is in the builder. */ }
  const oldProperties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties)
    ? schema.properties as Record<string, Record<string, unknown>> : {};
  const fields = update(customToolFields(schemaText));
  const properties: Record<string, unknown> = {};
  for (const field of fields) {
    const previous = oldProperties[field.name] ?? {};
    const property: Record<string, unknown> = { ...previous, description: field.description };
    if (field.type === "enum") {
      property.type = "string";
      property.enum = field.options.split(",").map((value) => value.trim()).filter(Boolean);
    } else {
      property.type = field.type;
      delete property.enum;
    }
    properties[field.name] = property;
  }
  schema.type = "object";
  schema.properties = properties;
  schema.required = fields.filter((field) => field.required).map((field) => field.name);
  return JSON.stringify(schema, null, 2);
}

function isCustomToolConfig(value: unknown): value is CustomToolConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const tool = value as { type?: unknown; name?: unknown; description?: unknown; input_schema?: unknown };
  return tool.type === "custom"
    && typeof tool.name === "string"
    && typeof tool.description === "string"
    && tool.input_schema !== null
    && typeof tool.input_schema === "object"
    && !Array.isArray(tool.input_schema);
}

function buildSystemPrompt(system: string, outputFormat: string): string {
  const goal = system.trim();
  const format = outputFormat.trim();
  if (!format) return goal;
  return `${goal}${OUTPUT_FORMAT_MARKER}${format}`;
}

function businessInstructionsFor(goal: string): string {
  return [
    `Business goal: ${goal.trim()}`,
    "",
    "Operating rules:",
    "- Use approved knowledge and connected systems to complete the request.",
    "- State the outcome and the next useful action clearly.",
    "- If information is missing or uncertain, explain what is needed instead of guessing.",
    "- Ask for approval before any action when approval is required.",
  ].join("\n");
}

const INITIAL_FORM = {
  name: "",
  harness: "default",
  model: "",
  system: "",
  outputFormat: "",
  description: "",
  modelCardId: "",
  mcpServers: [] as McpEntry[],
  skills: [] as SkillEntry[],
  callableAgents: [] as CallableEntry[],
  callableHandoffs: undefined as CallableHandoff[] | undefined,
  // When set, agent uses harness:"acp-proxy" — its loop runs on a user-
  // registered local runtime via `oma bridge daemon` instead of OMA's cloud
  // SessionDO loop. Both fields must be set together; partial = fall back to
  // default cloud agent.
  runtimeId: "",
  acpAgentId: "claude-agent-acp",
  /** Local skill ids to HIDE from this agent's ACP child. Empty = all
   *  detected local skills are visible (the daemon's default). */
  localSkillBlocklist: [] as string[],
  // Built-in tool policy. `agent_toolset_20260401` toolset's
  // `default_config` controls fallback enabled/permission for any
  // tool without a specific override. `toolOverrides` is a per-tool
  // 4-state: "default" (no entry emitted in configs[]), "always_allow",
  // "always_ask", or "disabled" (enabled=false).
  toolDefaultEnabled: true,
  toolDefaultPermission: "always_allow" as "always_allow" | "always_ask",
  toolOverrides: { declare_artifact: "always_allow" } as Record<string, ToolOverride>,
  notificationAllowedEmailDomains: [] as string[],
  customTools: [] as CustomToolDraft[],
  harnessConfig: {} as Record<string, { tools?: Record<string, boolean> }>,
  // Opt-in to the built-in `general_subagent` tool.
  enableGeneralSubagent: false,
  presentationRenderers: [] as PresentationRendererCapability[],
};

function availableSkillsForSave(
  skills: SkillEntry[],
  customSkills: AgentFormDialogProps["customSkills"],
): SkillEntry[] {
  const availableCustomSkillIds = new Set(customSkills.map((skill) => skill.id));
  return skills.filter(
    (skill) => !isCustomSkillBinding(skill) || availableCustomSkillIds.has(skill.skill_id),
  );
}

function isCustomSkillBinding(skill: SkillEntry): boolean {
  return skill.type === "custom" || skill.type === "prompt";
}

function skillForForm(skill: SkillEntry): SkillEntry {
  const builtinId = skill.skill_id.replace(/^builtin_/, "");
  if (skill.type === "anthropic" && ANTHROPIC_SKILL_IDS.has(builtinId)) {
    return { ...skill, skill_id: `builtin_${builtinId}`, version: skill.version && skill.version !== "latest" ? skill.version : "1" };
  }
  return { ...skill, version: skill.version ?? "latest" };
}

function validateCustomTools(tools: readonly CustomToolDraft[]): string | null {
  const names = new Set<string>();
  for (const tool of tools) {
    const name = tool.name.trim();
    if (!name) return "Each custom tool needs a name.";
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name)) {
      return `Custom tool \"${name}\" must start with a letter and use only letters, numbers, underscores, or hyphens.`;
    }
    if (names.has(name)) return `Custom tool \"${name}\" is defined more than once.`;
    names.add(name);
    if (!tool.description.trim()) return `Custom tool \"${name}\" needs a description.`;
    try {
      const schema = JSON.parse(tool.inputSchema) as unknown;
      if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
        return `Custom tool \"${name}\" input schema must be a JSON object.`;
      }
    } catch {
      return `Custom tool \"${name}\" input schema must be valid JSON.`;
    }
    if (tool.interactionRenderer.trim()) {
      try {
        const interaction = JSON.parse(tool.interactionRenderer) as unknown;
        const renderer = interaction && typeof interaction === "object" && !Array.isArray(interaction)
          ? (interaction as { renderer?: unknown }).renderer
          : undefined;
        if (!renderer || typeof renderer !== "object" || Array.isArray(renderer)) {
          return `Custom tool \"${name}\" interaction UI must contain a renderer object.`;
        }
        const value = renderer as { id?: unknown; version?: unknown; mode?: unknown; payload?: unknown };
        if (typeof value.id !== "string" || typeof value.version !== "string"
          || (value.mode !== "form" && value.mode !== "evidence") || !("payload" in value)) {
          return `Custom tool \"${name}\" interaction renderer needs id, version, mode, and payload.`;
        }
      } catch {
        return `Custom tool \"${name}\" interaction UI must be valid JSON.`;
      }
    }
  }
  return null;
}

function TemplatePreview({
  template,
  onBack,
  onUse,
  onCancel,
  recommendationReason,
  needsModel = false,
}: {
  template: AgentTemplate;
  onBack: () => void;
  onUse: () => void;
  onCancel?: () => void;
  recommendationReason?: string;
  needsModel?: boolean;
}) {
  const detail = AGENT_TEMPLATE_DETAILS[template.id];
  const setupRequirements = [
    ...(needsModel ? ["Choose a configured Workspace model in Advanced."] : []),
    ...(template.setupRequirements ?? template.mcpServers.map(
      (server) => `Configure access to ${server.name} and select any required credentials when creating a Session.`,
    )),
  ];
  const skillLabels = template.skills.map((skill) =>
    ANTHROPIC_SKILLS.find((known) => known.id === skill.skill_id)?.label ?? skill.skill_id,
  );

  return <>
    <div className="px-6 pt-6 pb-4 border-b border-border">
      <button type="button" onClick={onBack} className="text-sm text-brand hover:underline">← {recommendationReason ? "Recommended templates" : "Built-in templates"}</button>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="font-display text-xl font-semibold text-fg">{template.name}</h2><p className="mt-1 max-w-2xl text-sm text-fg-muted">{template.description}</p></div>
        <div className="flex flex-wrap gap-1">
          {template.source === "cma" && <span className="rounded bg-brand-subtle px-2 py-1 text-xs text-brand">CMA-inspired</span>}
          {template.readiness === "setup_required" && <span className="rounded bg-warning-subtle px-2 py-1 text-xs text-warning">Setup required</span>}
        </div>
      </div>
      {recommendationReason && <p className="mt-2 text-sm text-fg-muted">{recommendationReason}</p>}
    </div>
    <div className="flex-1 overflow-y-auto px-6 py-5">
      <div className={`grid gap-6 ${recommendationReason ? "" : "lg:grid-cols-[minmax(0,1.4fr)_minmax(260px,0.8fr)]"}`}>
        <div className="space-y-6">
          <TemplatePreviewSection title="Included configuration">
            <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
              <li>Agent instructions and default core tool policy</li>
              {template.model && <li>Model: {template.model}</li>}
              <li>{template.mcpServers.length ? `Connected MCP policy: ${template.mcpServers.map((server) => server.name).join(", ")}` : "No MCP server is preconfigured"}</li>
              <li>{skillLabels.length ? `Included Skills: ${skillLabels.join(", ")}` : "No reusable Skill is mounted by this template"}</li>
            </ul>
          </TemplatePreviewSection>
          <TemplatePreviewSection title="Agent instructions">
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-bg-surface p-3 text-xs leading-5 text-fg-muted">{template.system}</pre>
          </TemplatePreviewSection>
          {detail?.source && <TemplatePreviewSection title="Source & adaptation notes">
            <a href={detail.source.href} target="_blank" rel="noreferrer" className="text-sm text-brand hover:underline">{detail.source.label}</a>
            {detail.adaptationNotes?.length ? <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-fg-muted">{detail.adaptationNotes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
          </TemplatePreviewSection>}
        </div>
        <aside className="space-y-4">
          <TemplatePreviewSection title="Setup requirements">
            {setupRequirements.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">{setupRequirements.map((requirement) => <li key={requirement}>{requirement}</li>)}</ul> : <p className="text-sm text-fg-muted">No additional setup is declared. Choose Environment and attach runtime resources later when creating a Session.</p>}
          </TemplatePreviewSection>
          {detail?.limitations?.length ? <TemplatePreviewSection title="Current limitations" tone="warning"><ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">{detail.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}</ul></TemplatePreviewSection> : recommendationReason ? <TemplatePreviewSection title="Current limitations"><p className="text-sm text-fg-muted">Validate the draft and test it in a Session with your Workspace resources to check availability.</p></TemplatePreviewSection> : null}
          {recommendationReason
            ? <p className="text-sm text-fg-muted">Using this template replaces the current configuration with an editable draft. The requirements conversation stays open.</p>
            : <TemplatePreviewSection title="After creation"><p className="text-sm text-fg-muted">You will own an editable Agent v1. Choose a Session or Evaluation Plan later; this Template does not bind one.</p></TemplatePreviewSection>}
        </aside>
      </div>
    </div>
    <div className="flex justify-end gap-3 border-t border-border px-6 py-4">{onCancel && <button type="button" onClick={onCancel} className="px-4 py-2 text-sm text-fg-muted hover:text-fg">Cancel</button>}<button type="button" onClick={onUse} className="rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90">Use this template</button></div>
  </>;
}

function TemplatePreviewSection({ title, children, tone = "default" }: { title: string; children: ReactNode; tone?: "default" | "warning" }) {
  return <section className={`rounded-lg border p-4 ${tone === "warning" ? "border-warning/40 bg-warning-subtle/30" : "border-border bg-bg"}`}><h3 className={`text-sm font-semibold ${tone === "warning" ? "text-warning" : "text-fg"}`}>{title}</h3><div className="mt-3">{children}</div></section>;
}

function presentationForSave(renderers: PresentationRendererCapability[]) {
  return renderers.length > 0
    ? { mode: "auto" as const, renderers }
    : { mode: "off" as const, renderers: [] as PresentationRendererCapability[] };
}

const ASSISTANT_CTA_CLASS =
  "border-amber-300/70 bg-linear-to-r from-amber-400 via-amber-300 to-orange-300 text-amber-950 shadow-sm shadow-amber-500/20 hover:from-amber-300 hover:via-amber-200 hover:to-orange-200 hover:shadow-md hover:shadow-amber-500/25";

interface AgentFormDialogProps {
  open: boolean;
  onClose: () => void;
  /** Opens the technical configuration tabs instead of the business builder. */
  initialAdvanced?: boolean;
  /** Called after the agent is created or edited successfully. Parent
   *  uses this to refresh the list / detail view. On create, the dialog
   *  also navigates to the new agent's detail page; on edit it stays put. */
  onCreated?: () => void;
  /** When provided, the dialog switches to EDIT mode: skips the template
   *  picker, pre-fills the form from this agent, and PUTs to
   *  /v1/agents/:id instead of POSTing. Null / undefined = CREATE mode. */
  editAgent?: Agent | null;
  /** Data sets the form's pickers pull from. The parent fetches these
   *  on mount (loadAux) and passes them down so the dialog doesn't have
   *  to re-fetch on every open. */
  allAgents: Agent[];
  customSkills: Array<{ id: string; name: string; description: string; latest_version?: string; retired?: boolean }>;
  modelCards: ModelCard[];
  runtimes: Array<{
    id: string;
    hostname: string;
    status: string;
    agents: Array<{ id: string }>;
    local_skills?: Record<
      string,
      Array<{ id: string; name?: string; description?: string; source?: string; source_label?: string }>
    >;
  }>;
  initialBuilderHandoff?: AskOmaBuilderHandoff | null;
}

export type AskOmaBuilderHandoff = {
  message: string;
  file_ids: string[];
  files: Array<{ id: string; filename: string }>;
};

/** Convert an existing Agent record → the form's INITIAL_FORM shape.
 *  Mirror-image of `buildToolsField()` + the payload assembly in
 *  `create()` — anything create writes to the wire, we must be able to
 *  read back so the edit dialog opens with the same picture the user
 *  originally saved. Fields we can't invert (custom / mcp_toolset entries
 *  in tools[] beyond the primary agent_toolset_20260401) pass through
 *  the form untouched by keeping them out of state; they'll re-serialize
 *  on save via the same builder. */
function agentToForm(a: Agent): typeof INITIAL_FORM {
  const toolset = Array.isArray(a.tools)
    ? (a.tools as Array<Record<string, unknown>>).find(
        (t) => t?.type === "agent_toolset_20260401",
      )
    : undefined;
  const dc = (toolset?.default_config ?? {}) as {
    enabled?: boolean;
    permission_policy?: { type?: string };
  };
  const cfgs = (toolset?.configs ?? []) as Array<{
    name?: string;
    enabled?: boolean;
    permission_policy?: { type?: string };
  }>;
  const overrides: Record<string, ToolOverride> = {};
  for (const c of cfgs) {
    if (!c?.name) continue;
    if (c.enabled === false) overrides[c.name] = "disabled";
    else if (c.enabled === true && !c.permission_policy?.type) overrides[c.name] = "always_allow";
    else if (c.permission_policy?.type === "always_ask") overrides[c.name] = "always_ask";
    else if (c.permission_policy?.type === "always_allow") overrides[c.name] = "always_allow";
  }
  const modelStr =
    typeof a.model === "string" ? a.model : (a.model as { id?: string })?.id ?? "";
  const rb = a._oma?.runtime_binding;
  const harness = a._oma?.harness ?? (rb ? "acp-proxy" : "default");
  const businessPrompt = splitOutputFormat(a.system ?? "");
  const customTools = Array.isArray(a.tools)
    ? ((a.tools as Array<Record<string, unknown>>)
        .filter(isCustomToolConfig) as unknown as CustomToolConfig[])
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: JSON.stringify(tool.input_schema, null, 2),
          interactionRenderer: tool.interaction?.renderer
            ? JSON.stringify({ interaction: { renderer: tool.interaction.renderer } }, null, 2)
            : "",
        }))
    : [];
  const next: typeof INITIAL_FORM = {
    ...INITIAL_FORM,
    name: a.name ?? "",
    harness,
    model: modelStr,
    system: businessPrompt.system,
    outputFormat: businessPrompt.outputFormat,
    description: a.description ?? "",
    modelCardId: "",
    mcpServers: Array.isArray(a.mcp_servers)
      ? (a.mcp_servers as McpEntry[]).map((server) => ({
          ...server,
          type: server.type === "url" ? "http" : server.type,
        }))
      : [],
    skills: Array.isArray(a.skills) ? (a.skills as SkillEntry[]).map(skillForForm) : [],
    callableAgents: a.multiagent?.agents ?? (a.callable_agents ?? []).map((binding) => ({ ...binding, version: binding.version ?? 1 })),
    callableHandoffs: publishedHandoffs(a),
    runtimeId: rb?.runtime_id ?? "",
    acpAgentId: rb?.acp_agent_id ?? "claude-agent-acp",
    localSkillBlocklist: Array.isArray(
      (rb as { local_skill_blocklist?: string[] } | undefined)?.local_skill_blocklist,
    )
      ? ((rb as { local_skill_blocklist?: string[] }).local_skill_blocklist ?? [])
      : [],
    toolDefaultEnabled: dc.enabled ?? true,
    toolDefaultPermission:
      dc.permission_policy?.type === "always_ask" ? "always_ask" : "always_allow",
    toolOverrides: {
      declare_artifact: "always_allow",
      ...overrides,
    },
    notificationAllowedEmailDomains: a.notification_allowed_email_domains ?? [],
    customTools,
    harnessConfig: a._oma?.harness_config ?? {},
    enableGeneralSubagent:
      (a as { enable_general_subagent?: boolean }).enable_general_subagent === true,
    presentationRenderers: a.presentation?.renderers ?? a.presentation?.capabilities ?? [],
  };
  return harness === "deepagents" ? applyDeepAgentsToolPreset(next) : next;
}

const DEEPAGENTS_OMA_TOOLS = ["bash", "read", "write", "edit", "glob", "grep", "declare_artifact"];
const DEFAULT_DEEPAGENTS_HARNESS_TOOLS = {
  write_todos: true,
  task: true,
  native_skills: true,
};

function applyDeepAgentsToolPreset(form: typeof INITIAL_FORM): typeof INITIAL_FORM {
  const deepAgentsConfig = form.harnessConfig.deepagents ?? {};
  const { materialize_skill_assets: _removedPlatformBridge, ...existingTools } =
    deepAgentsConfig.tools ?? {};
  return {
    ...form,
    toolDefaultEnabled: false,
    enableGeneralSubagent: false,
    harnessConfig: {
      ...form.harnessConfig,
      deepagents: {
        ...deepAgentsConfig,
        tools: {
          ...DEFAULT_DEEPAGENTS_HARNESS_TOOLS,
          ...existingTools,
        },
      },
    },
    toolOverrides: Object.fromEntries(
      DEEPAGENTS_OMA_TOOLS.map((name) => [
        name,
        form.toolOverrides[name] ?? ("always_allow" as const),
      ]),
    ),
  };
}

/**
 * Create-agent dialog. Multi-step (template → form) with three editor
 * modes (form / yaml / json). Owns all of its own state — `form`,
 * `createStep`, `createMode`, etc. — so the parent `AgentsList` just
 * mounts it and forwards data lists + an `onCreated` hook for the
 * post-save refresh.
 *
 * Stays hand-rolled rather than wrapping `Modal` because the
 * template→form/yaml/json multi-step header doesn't fit the standard
 * Modal layout. Focus trap, scroll lock, focus restore, and Escape
 * handling are reimplemented inline (mirroring `components/Modal.tsx`
 * behavior) so keyboard + screen-reader users get the same affordances.
 */
export function AgentFormDialog({
  open,
  onClose,
  onCreated,
  editAgent,
  allAgents,
  customSkills,
  modelCards,
  runtimes,
  initialAdvanced = false,
  initialBuilderHandoff = null,
}: AgentFormDialogProps) {
  const permissions = useResourcePermissions();
  const canSave = editAgent ? permissions.canUpdate("agent", editAgent) : permissions.canCreate("agent");
  const [visibility, setVisibility] = useState<"private" | "workspace">("private");
  const { api } = useApi();
  const nav = useNavigate();
  const { data: harnessesRes } = useApiQuery<HarnessRegistryResponse>("/v1/harnesses");

  const isEdit = !!editAgent;

  const [createError, setCreateError] = useState("");
  const [businessPublication, setBusinessPublication] = useState<{ packageId: string; agentId: string; version: number; hasComposition: boolean } | null>(null);
  const [businessPackageDraft, setBusinessPackageDraft] = useState<string | null>(null);
  const [businessPackageFingerprint, setBusinessPackageFingerprint] = useState<string | null>(null);
  // Publishing an update causes the parent to refresh this Agent with its new
  // version. Keep the success state through that expected refresh; otherwise
  // the normal edit-form rehydration makes the UI look as if Publish failed.
  const publishedBusinessAgentIdRef = useRef<string | null>(null);
  // In edit mode, skip the template picker entirely — the user already
  // has an agent, they're modifying it, not building from scratch.
  const [createStep, setCreateStep] = useState<"template" | "form">(
    isEdit ? "form" : "template",
  );
  const [templateSearch, setTemplateSearch] = useState("");
  const [templatePreview, setTemplatePreview] = useState<AgentTemplate | null>(null);
  const [form, setForm] = useState(() =>
    editAgent ? agentToForm(editAgent) : { ...INITIAL_FORM },
  );
  // A deleted custom skill can remain in an older Agent version. Keep it
  // visible while editing, but never write that stale reference into the
  // next version. A same-named re-upload has a new ID and remains intact.
  const skillsToSave = availableSkillsForSave(form.skills, customSkills);
  const [tab, setTab] = useState<"basic" | "tools" | "skills" | "mcp" | "agents" | "presentation">("basic");
  const [createMode, setCreateMode] = useState<"form" | "yaml" | "json">("form");
  const [codeValue, setCodeValue] = useState("");
  // Business mode is the default for every maker. The existing form, code,
  // runtime, and policy controls remain available behind Advanced mode.
  const [guidedEdit, setGuidedEdit] = useState(true);
  const [showMcpPicker, setShowMcpPicker] = useState(false);
  const [showBusinessConnectionPicker, setShowBusinessConnectionPicker] = useState(false);
  const [showBusinessCapabilities, setShowBusinessCapabilities] = useState(false);
  const [mcpRegistryDrafts, setMcpRegistryDrafts] = useState<Record<number, McpRegistryDraft>>({});
  const { data: registryResponse, refetch: refetchMcpRegistry } = useApiQuery<RegisteredMcpResponse>(
    "/v1/mcp-registry", undefined, { enabled: open && (guidedEdit || showBusinessConnectionPicker || tab === "mcp") },
  );
  const selectedHarness = resolveHarnessManifest(harnessesRes?.data, form.harness);
  const selectableHarnesses = listSelectableHarnesses(harnessesRes?.data, form.harness);

  // Re-hydrate whenever editAgent identity/version changes (parent opens
  // the dialog for a different agent, or after a successful save that
  // bumps the version). Skip if we're in create mode.
  useEffect(() => {
    if (!open) return;
    if (editAgent && publishedBusinessAgentIdRef.current === editAgent.id) return;
    publishedBusinessAgentIdRef.current = null;
    if (editAgent) {
      setForm(agentToForm(editAgent));
      setCreateStep("form");
    } else if (initialBuilderHandoff) {
      setForm({ ...INITIAL_FORM });
      setCreateStep("form");
    } else {
      setForm({ ...INITIAL_FORM });
      setCreateStep("template");
    }
    setMcpRegistryDrafts({});
    setTemplatePreview(null);
    setCreateError("");
    setBusinessPublication(null);
    setBusinessPackageDraft(null);
    setBusinessPackageFingerprint(null);
    setShowBusinessCapabilities(false);
    setGuidedEdit(!initialAdvanced || !!initialBuilderHandoff);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editAgent?.id, editAgent?.version, initialAdvanced, initialBuilderHandoff]);

  const createDialogRef = useRef<HTMLDivElement>(null);
  const createPreviousFocus = useRef<HTMLElement | null>(null);

  // Pre-select default model card when entering the form step. (tenant_id,
  // model_id) is UNIQUE in DB, so picking a card uniquely determines the
  // model. Skip if user/paste already set model. Re-runs when modelCards
  // arrives if the dialog opened before the aux fetch.
  useEffect(() => {
    if (createStep !== "form") return;
    if (form.modelCardId || form.model) return;
    if (modelCards.length === 0) return;
    const def = modelCards.find((mc) => mc.is_default) ?? modelCards[0];
    setForm((f) => ({ ...f, modelCardId: def.id, model: def.model_id }));
    // Intentionally not depending on form.* — guards above prevent the
    // re-trigger loop and we only want to hydrate on step entry / cards arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createStep, modelCards.length]);

  const closeCreate = () => {
    setVisibility("private");
    // In edit mode, retain the template step reset so if the parent
    // reopens the dialog in create mode next, it starts fresh.
    setCreateStep(isEdit ? "form" : "template");
    setTemplateSearch("");
    setTemplatePreview(null);
    setForm(isEdit && editAgent ? agentToForm(editAgent) : { ...INITIAL_FORM });
    setTab("basic");
    setCreateError("");
    setBusinessPublication(null);
    setBusinessPackageDraft(null);
    setBusinessPackageFingerprint(null);
    publishedBusinessAgentIdRef.current = null;
    setShowBusinessCapabilities(false);
    setCreateMode("form");
    setCodeValue("");
    setGuidedEdit(true);
    onClose();
  };

  // Dialog a11y — focus trap + Escape, scroll lock, focus restore on close.
  // Mirrors components/Modal.tsx behavior so this hand-rolled multi-step
  // dialog is keyboard-equivalent.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeCreate();
        return;
      }
      if (e.key !== "Tab") return;
      const el = createDialogRef.current;
      if (!el) return;
      const f = el.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (!f.length) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        last.focus();
        e.preventDefault();
      } else if (!e.shiftKey && document.activeElement === last) {
        first.focus();
        e.preventDefault();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // closeCreate is stable enough — deps kept tight to avoid re-binding
    // on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    createPreviousFocus.current = document.activeElement as HTMLElement;
    const el = createDialogRef.current;
    el?.querySelector<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    )?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
      createPreviousFocus.current?.focus();
    };
  }, [open]);

  // Serialize the form's tool-policy state into the AMA-shape
  // `tools` array. Always emits exactly one toolset entry of type
  // `agent_toolset_20260401`; per-tool overrides only land in
  // `configs[]` when they differ from the default.
  const buildToolsField = () => {
    const overrides = Object.entries(form.toolOverrides)
      .filter(([, v]) => v !== "default")
      .map(([name, v]) => {
        if (v === "disabled") return { name, enabled: false };
        return {
          name,
          enabled: true,
          permission_policy: { type: v as "always_allow" | "always_ask" },
        };
      });
    // AMA spec: each entry in mcp_servers gets a corresponding mcp_toolset
    // tool that references it by name. Surface them all as always_allow
    // by default — the user already opted in by adding the server.
    const mcpToolsets = form.mcpServers
      .filter((m) => m.name)
      .map((m) => ({
        type: "mcp_toolset" as const,
        mcp_server_name: m.name,
        default_config: { permission_policy: { type: "always_allow" as const } },
      }));
    return [
      {
        type: "agent_toolset_20260401",
        default_config: {
          enabled: form.toolDefaultEnabled,
          permission_policy: { type: form.toolDefaultPermission },
        },
        ...(overrides.length > 0 ? { configs: overrides } : {}),
      },
      ...mcpToolsets,
      ...form.customTools.map((tool) => ({
        type: "custom" as const,
        name: tool.name.trim(),
        description: tool.description.trim(),
        input_schema: JSON.parse(tool.inputSchema) as Record<string, unknown>,
        ...(tool.interactionRenderer.trim()
          ? JSON.parse(tool.interactionRenderer) as { interaction: { renderer: unknown } }
          : {}),
      })),
    ];
  };

  const createBusinessPackageDraft = async () => {
    const packageInput = {
      name: form.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "business-agent",
      display_name: form.name.trim(),
      // An update-target Package is a reviewed desired state. Preserve an
      // explicit empty description so publish can clear it rather than retain
      // the previous value through patch semantics.
      ...(isEdit ? { description: form.description.trim() } : { description: form.description.trim() || undefined }),
      visibility,
      agents: [{
        key: "primary",
        name: form.name.trim(),
        model: form.model,
        system: buildSystemPrompt(form.system, form.outputFormat),
        harness: form.harness,
        tools: buildToolsField(),
        presentation: presentationForSave(form.presentationRenderers),
        ...(form.callableHandoffs !== undefined ? { callable_agent_versions: form.callableHandoffs } : {}),
        ...(isEdit && editAgent ? { update_target: { agent_id: editAgent.id, base_version: editAgent.version } } : {}),
        ...(skillsToSave.length > 0 ? { skills: skillsToSave } : {}),
        ...(form.mcpServers.length > 0 || isEdit ? { mcp_servers: form.mcpServers.map((server) => ({
          name: server.name,
          type: server.type,
          url: server.url,
          ...(server.allowed_tools ? { allowed_tools: server.allowed_tools } : {}),
          ...(server.denied_tools ? { denied_tools: server.denied_tools } : {}),
        })) } : {}),
      }],
    };
    const draft = await api<{ id: string }>("/v1/agent-packages", {
      method: "POST", body: JSON.stringify(packageInput),
    });
    const validation = await api<{ valid: boolean; issues: Array<{ message: string }> }>(`/v1/agent-packages/${draft.id}/validate`, {
      method: "POST", body: JSON.stringify({}),
    });
    if (!validation.valid) {
      throw new Error(validation.issues.map((issue) => issue.message).join(" ") || "The proposed Agent package did not pass validation.");
    }
    return { packageId: draft.id };
  };

  const publishBusinessPackage = async (packageId: string) => api<{ agents: Array<{ agent_id: string; version: number }> }>(
    `/v1/agent-packages/${packageId}/publish`, { method: "POST", body: JSON.stringify({}) },
  );

  const currentBusinessPackageFingerprint = () => JSON.stringify({
    name: form.name, description: form.description, system: form.system,
    outputFormat: form.outputFormat, harness: form.harness, model: form.model,
    tools: buildToolsField(), skills: skillsToSave, mcpServers: form.mcpServers, mcpRegistryDrafts,
    presentation: form.presentationRenderers, visibility, editAgentId: editAgent?.id,
    editAgentVersion: editAgent?.version, callableHandoffs: form.callableHandoffs,
  });

  const syncMcpRegistry = async (): Promise<boolean> => {
    const registrationEntries = Object.entries(mcpRegistryDrafts) as Array<[string, McpRegistryDraft]>;
    for (const [indexText, draft] of registrationEntries) {
      if (!draft.dirty || !draft.enabled) continue;
      const server = form.mcpServers[Number(indexText)];
      if (!server) continue;
      if (isManagedPaperlessMcpUrl(server.url)) continue;
      if (server.type === "stdio" || !server.url.trim() || !server.name.trim() || MCP_REGISTRY.some((entry) => sameMcpUrl(entry.url, server.url))) {
        setCreateError("Only named HTTP or SSE MCP servers with a URL can be registered in OMA.");
        return false;
      }
      if (!draft.description.trim() || !draft.systems.trim() || !draft.data.trim()) {
        setCreateError(`Describe the purpose, systems, and data before registering ${server.name}.`);
        return false;
      }
    }
    for (const [indexText, draft] of registrationEntries) {
      if (!draft.dirty) continue;
      const server = form.mcpServers[Number(indexText)];
      if (!server || !server.url) continue;
      if (isManagedPaperlessMcpUrl(server.url)) continue;
      const existing = registryResponse?.data.find((entry) => sameMcpUrl(entry.url, server.url));
      if (!draft.enabled) {
        if (existing) await api(`/v1/mcp-registry/${existing.id}`, { method: "DELETE" });
        continue;
      }
      await api("/v1/mcp-registry", { method: "POST", body: JSON.stringify({
        name: server.name.trim(), url: server.url.trim(), type: server.type,
        description: draft.description.trim(),
        systems: draft.systems.split(",").map((part) => part.trim()).filter(Boolean),
        data: draft.data.split(",").map((part) => part.trim()).filter(Boolean),
        visibility: draft.visibility,
      }) });
    }
    if (registrationEntries.some(([, draft]) => draft.dirty)) {
      setMcpRegistryDrafts({});
      await refetchMcpRegistry();
    }
    return true;
  };

  const create = async () => {
    if (!canSave) return;
    setCreateError("");
    try {
      const validationError = validateAgentSubmission(form) || validateCustomTools(form.customTools) || (availableSkillsForSave(form.skills, customSkills).some((skill) => !skill.version || skill.version === "latest") ? "Choose a concrete version for each Skill before publishing." : undefined);
      if (validationError) {
        setCreateError(validationError);
        return;
      }
      const payload: Record<string, unknown> = {
        ...(!isEdit ? { visibility } : {}),
        name: form.name,
        harness: form.harness,
        model: form.model,
        system: buildSystemPrompt(form.system, form.outputFormat) || undefined,
        description: form.description || undefined,
        tools: buildToolsField(),
      };
      // PUT is patch-shaped: send [] when an edit removes the final MCP
      // server, otherwise the server retains the previous version's bindings.
      if (form.mcpServers.length || isEdit) payload.mcp_servers = form.mcpServers;
      // PUT is patch-shaped: send [] when an edit removes the final Skill,
      // otherwise the server retains the previous version's bindings.
      if (skillsToSave.length || isEdit) {
        payload.skills = skillsToSave;
      }
      if (form.callableAgents.length) {
        payload.multiagent = { type: "coordinator", agents: form.callableAgents };
      }
      if (form.enableGeneralSubagent || isEdit) {
        payload.enable_general_subagent = form.enableGeneralSubagent;
      }
      // Always send this when editing so unchecking the last renderer clears
      // a previous Agent version's allowlist instead of retaining it.
      if (form.presentationRenderers.length > 0 || isEdit) {
        payload.presentation = presentationForSave(form.presentationRenderers);
      }
      // Local-runtime agent: opt into acp-proxy harness when both runtimeId
      // and acpAgentId are set. Partial config silently falls back to the
      // default cloud loop — same semantics as the CLI flag pair.
      if (guidedEdit) {
        // Business Builder is deliberately two explicit user actions:
        // first persist+validate the reviewable Package, then publish that
        // exact immutable revision. This also preserves normal Agent version
        // semantics when the dialog edits an existing Agent.
        if (!businessPackageDraft) {
          const draft = await createBusinessPackageDraft();
          setBusinessPackageDraft(draft.packageId);
          setBusinessPackageFingerprint(currentBusinessPackageFingerprint());
          return;
        }
        if (businessPackageFingerprint !== currentBusinessPackageFingerprint()) {
          setBusinessPackageDraft(null);
          setBusinessPackageFingerprint(null);
          setCreateError("The configuration changed after the Package draft was created. Create a new draft and review it before publishing.");
          return;
        }
        if (!await syncMcpRegistry()) return;
        const publication = await publishBusinessPackage(businessPackageDraft);
        const primary = publication.agents[0];
        if (!primary) throw new Error("The published Agent package did not create an Agent.");
        publishedBusinessAgentIdRef.current = primary.agent_id;
        setBusinessPublication({
          packageId: businessPackageDraft, agentId: primary.agent_id, version: primary.version,
          hasComposition: !!form.callableHandoffs?.length,
        });
        onCreated?.();
        return;
      }
      if (form.harness === "acp-proxy") {
        payload._oma = {
          harness: "acp-proxy",
          runtime_binding: form.runtimeId && form.acpAgentId
            ? {
                runtime_id: form.runtimeId,
                acp_agent_id: form.acpAgentId,
                ...(form.localSkillBlocklist.length > 0
                  ? { local_skill_blocklist: form.localSkillBlocklist }
                  : {}),
              }
            : undefined,
        };
      } else {
        payload._oma = {
          harness: form.harness,
          harness_config: form.harnessConfig,
          runtime_binding: null,
        };
      }

      if (isEdit && editAgent) {
        if (!await syncMcpRegistry()) return;
        // Edit path: PUT to /v1/agents/:id. Server creates a new version
        // row (see agent-versioning); parent's onCreated refetch pulls
        // the new version. No navigation — user stays on the detail
        // page they came from.
        await api<Agent>(`/v1/agents/${editAgent.id}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        closeCreate();
        onCreated?.();
      } else {
        if (!await syncMcpRegistry()) return;
        // Create path: POST → new agent → jump to its detail page so the
        // user immediately sees what they just built.
        const agent = await api<Agent>("/v1/agents", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        closeCreate();
        onCreated?.();
        nav(`/agents/${agent.id}`);
      }
    } catch (e: any) {
      setCreateError(e?.message || (isEdit ? "Failed to save agent" : "Failed to create agent"));
    }
  };

  const addMcp = () =>
    setForm({ ...form, mcpServers: [...form.mcpServers, { name: "", type: "http", url: "" }] });
  const addMcpFromRegistry = (entry: McpRegistryEntry) => {
    if (form.mcpServers.some((m) => sameMcpUrl(m.url, entry.url))) return;
    const isMetabase = registryResponse?.data.some((registered) =>
      registered.systems.includes("Metabase") && sameMcpUrl(registered.url, entry.url),
    );
    const baseName = isMetabase ? "metabase" : entry.id === entry.url ? entry.name : entry.id;
    let name = baseName;
    for (let suffix = 2; form.mcpServers.some((m) => m.name === name); suffix++) name = `${baseName}_${suffix}`;
    setForm({
      ...form,
      mcpServers: [...form.mcpServers, {
        name,
        type: entry.type ?? "http",
        url: entry.url,
        allowed_tools: isMetabase ? METABASE_READ_TOOLS : entry.allowed_tools,
        denied_tools: entry.denied_tools,
      }],
    });
  };
  const updateMcp = (i: number, field: keyof McpEntry, val: McpEntry[keyof McpEntry]) => {
    const updated = [...form.mcpServers];
    updated[i] = { ...updated[i], [field]: val } as McpEntry;
    setForm({ ...form, mcpServers: updated });
  };
  const replaceMcp = (i: number, server: McpEntry) => {
    const updated = [...form.mcpServers];
    updated[i] = server;
    setForm({ ...form, mcpServers: updated });
  };
  const removeMcp = (i: number) => {
    setForm({ ...form, mcpServers: form.mcpServers.filter((_, j) => j !== i) });
    setMcpRegistryDrafts((previous) => Object.fromEntries(Object.entries(previous)
        .filter(([key]) => Number(key) !== i)
        .map(([key, value]) => [Number(key) > i ? Number(key) - 1 : Number(key), value])));
  };

  const toggleAnthropicSkill = (skillId: string) => {
    const exists = form.skills.find((s) => s.type === "anthropic" && (s.skill_id === skillId || s.skill_id === `builtin_${skillId}`));
    if (exists) {
      setForm({
        ...form,
        skills: form.skills.filter((s) => !(s.type === "anthropic" && (s.skill_id === skillId || s.skill_id === `builtin_${skillId}`))),
      });
    } else {
      setForm({
        ...form,
        skills: [...form.skills, { type: "anthropic", skill_id: `builtin_${skillId}`, version: "1" }],
      });
    }
  };

  const addCallable = (agentId: string) => {
    if (form.callableAgents.find((c) => c.id === agentId)) return;
    setForm({
      ...form,
      callableAgents: [...form.callableAgents, { type: "agent", id: agentId, version: 1 }],
    });
  };
  const removeCallable = (i: number) =>
    setForm({ ...form, callableAgents: form.callableAgents.filter((_, j) => j !== i) });

  const selectTemplate = (template: AgentTemplate) => {
    setForm(formFromTemplate(template));
    setTemplatePreview(null);
    setCreateStep("form");
    setTab("basic");
  };

  const adoptBuilderDraft = (draft: FormState) => {
    setForm((current) => ({
      ...draft,
      model: draft.model || current.model,
      modelCardId: draft.model ? "" : current.modelCardId,
    }));
    setMcpRegistryDrafts({});
    setBusinessPackageDraft(null);
    setBusinessPackageFingerprint(null);
    setCreateError("");
  };

  const adoptBuilderTemplate = (template: AgentTemplate) => adoptBuilderDraft(formFromTemplate(template));

  const adoptBuilderAgentVersion = (preview: AskOmaBuilderAgentDraftPreview) => adoptBuilderDraft({
    ...INITIAL_FORM,
    name: preview.draft.name,
    description: preview.draft.description,
    ...splitOutputFormat(preview.draft.system),
    toolDefaultPermission: "always_ask",
  });

  // Convert current form state to a config object
  const formToConfig = () => {
    const config: Record<string, unknown> = {
      name: form.name,
      harness: form.harness,
      model: form.model,
    };
    const systemPrompt = buildSystemPrompt(form.system, form.outputFormat);
    if (systemPrompt) config.system = systemPrompt;
    if (form.description) config.description = form.description;
    config.tools = buildToolsField();
    if (form.notificationAllowedEmailDomains.length > 0 || isEdit) {
      config.notification_allowed_email_domains = form.notificationAllowedEmailDomains;
    }
    if (form.mcpServers.length || isEdit) config.mcp_servers = form.mcpServers;
    const serializableSkills = availableSkillsForSave(form.skills, customSkills);
    if (serializableSkills.length || isEdit) {
      config.skills = serializableSkills;
    }
    if (form.callableAgents.length) {
      config.multiagent = { type: "coordinator", agents: form.callableAgents };
    }
    if (form.enableGeneralSubagent || isEdit) {
      config.enable_general_subagent = form.enableGeneralSubagent;
    }
    if (form.presentationRenderers.length > 0 || isEdit) {
      config.presentation = presentationForSave(form.presentationRenderers);
    }
    if (form.harness === "acp-proxy") {
      config._oma = {
        harness: "acp-proxy",
        runtime_binding: form.runtimeId && form.acpAgentId
          ? {
              runtime_id: form.runtimeId,
              acp_agent_id: form.acpAgentId,
              ...(form.localSkillBlocklist.length > 0
                ? { local_skill_blocklist: form.localSkillBlocklist }
                : {}),
            }
          : null,
      };
    } else {
      config._oma = {
        harness: form.harness,
        harness_config: form.harnessConfig,
        runtime_binding: null,
      };
    }
    return config;
  };

  // Switch between form/yaml/json modes
  const switchMode = (mode: "form" | "yaml" | "json") => {
    if (mode === createMode) return;
    if (createMode === "form") {
      // form → code: serialize current form
      const customToolError = validateCustomTools(form.customTools);
      if (customToolError) {
        setCreateError(customToolError);
        return;
      }
      const config = formToConfig();
      setCodeValue(
        mode === "yaml" ? yaml.dump(config, { lineWidth: -1 }) : JSON.stringify(config, null, 2),
      );
    } else if (mode === "form") {
      // code → form: try to parse back (best-effort, may lose data)
      try {
        const parsed =
          createMode === "yaml"
            ? (yaml.load(codeValue) as Record<string, unknown>)
            : JSON.parse(codeValue);
        const parsedOma = (parsed._oma && typeof parsed._oma === "object")
          ? (parsed._oma as Record<string, unknown>)
          : undefined;
        const rb = (parsedOma?.runtime_binding ?? parsed.runtime_binding) as
          | { runtime_id?: string; acp_agent_id?: string; local_skill_blocklist?: string[] }
          | undefined;
        const parsedHarness = typeof parsedOma?.harness === "string"
          ? parsedOma.harness
          : typeof parsed.harness === "string"
            ? parsed.harness
            : rb?.runtime_id
              ? "acp-proxy"
              : "default";
        // Tool policy round-trip: extract the built-in toolset and custom
        // tool definitions. MCP toolsets are represented by mcp_servers.
        const toolset = Array.isArray(parsed.tools)
          ? (parsed.tools as Array<Record<string, unknown>>).find(
              (t) => t?.type === "agent_toolset_20260401",
            )
          : undefined;
        const dc = (toolset?.default_config ?? {}) as {
          enabled?: boolean;
          permission_policy?: { type?: string };
        };
        const cfgs = (toolset?.configs ?? []) as Array<{
          name?: string;
          enabled?: boolean;
          permission_policy?: { type?: string };
        }>;
        const parsedCustomTools = Array.isArray(parsed.tools)
          ? ((parsed.tools as Array<Record<string, unknown>>)
              .filter(isCustomToolConfig) as unknown as CustomToolConfig[])
              .map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: JSON.stringify(tool.input_schema, null, 2),
                interactionRenderer: tool.interaction?.renderer
                  ? JSON.stringify({ interaction: { renderer: tool.interaction.renderer } }, null, 2)
                  : "",
              }))
          : [];
        const overrides: Record<string, ToolOverride> = {};
        for (const c of cfgs) {
          if (!c?.name) continue;
          if (c.enabled === false) overrides[c.name] = "disabled";
          else if (c.enabled === true && !c.permission_policy?.type) overrides[c.name] = "always_allow";
          else if (c.permission_policy?.type === "always_ask") overrides[c.name] = "always_ask";
          else if (c.permission_policy?.type === "always_allow") overrides[c.name] = "always_allow";
        }
        const parsedBusinessPrompt = splitOutputFormat(String(parsed.system || ""));
        const parsedPresentation = parsed.presentation as { renderers?: unknown; capabilities?: unknown } | undefined;
        const parsedRenderers = Array.isArray(parsedPresentation?.renderers)
          ? parsedPresentation.renderers
          : Array.isArray(parsedPresentation?.capabilities)
            ? parsedPresentation.capabilities
            : [];
        setForm({
          ...INITIAL_FORM,
          name: String(parsed.name || ""),
          harness: parsedHarness,
          // Paste-mode fallback: if the pasted config has no model field,
          // claude-sonnet-4-6 is a real, current Anthropic model id (not
          // a placeholder), so it's a reasonable default. The form
          // dropdown does its own dynamic option set from modelCards.
          model: String(parsed.model || "claude-sonnet-4-6"),
          system: parsedBusinessPrompt.system,
          outputFormat: parsedBusinessPrompt.outputFormat,
          description: String(parsed.description || ""),
          mcpServers: Array.isArray(parsed.mcp_servers)
            ? (parsed.mcp_servers as McpEntry[])
            : [],
          skills: Array.isArray(parsed.skills) ? (parsed.skills as SkillEntry[]).map(skillForForm) : [],
          callableAgents: Array.isArray(parsed.multiagent?.agents)
            ? (parsed.multiagent.agents as CallableEntry[])
            : [],
          runtimeId: rb?.runtime_id ?? "",
          acpAgentId: rb?.acp_agent_id ?? "claude-agent-acp",
          localSkillBlocklist: Array.isArray(rb?.local_skill_blocklist)
            ? rb.local_skill_blocklist
            : [],
          toolDefaultEnabled: dc.enabled ?? true,
          toolDefaultPermission:
            dc.permission_policy?.type === "always_ask" ? "always_ask" : "always_allow",
          toolOverrides: overrides,
          notificationAllowedEmailDomains: Array.isArray(parsed.notification_allowed_email_domains)
            ? parsed.notification_allowed_email_domains.filter((domain: unknown): domain is string => typeof domain === "string")
            : [],
          customTools: parsedCustomTools,
          harnessConfig: (
            parsedOma?.harness_config
            && typeof parsedOma.harness_config === "object"
          )
            ? parsedOma.harness_config as Record<string, { tools?: Record<string, boolean> }>
            : {},
          enableGeneralSubagent: parsed.enable_general_subagent === true,
          presentationRenderers: parsedRenderers.filter((renderer): renderer is PresentationRendererCapability => Boolean(renderer)
            && typeof (renderer as { renderer?: unknown }).renderer === "string"
            && typeof (renderer as { version?: unknown }).version === "string"),
        });
      } catch {
        /* keep current form if parse fails */
      }
    } else {
      // yaml ↔ json: convert between formats
      try {
        const parsed = createMode === "yaml" ? yaml.load(codeValue) : JSON.parse(codeValue);
        setCodeValue(
          mode === "yaml"
            ? yaml.dump(parsed, { lineWidth: -1 })
            : JSON.stringify(parsed, null, 2),
        );
      } catch {
        /* keep current value if parse fails */
      }
    }
    setCreateMode(mode);
  };

  // Create/edit agent from code editor
  const createFromCode = async () => {
    if (!canSave) return;
    setCreateError("");
    try {
      const parsed =
        createMode === "yaml"
          ? (yaml.load(codeValue) as Record<string, unknown>)
          : JSON.parse(codeValue);
      if (!parsed.name) {
        setCreateError("name is required");
        return;
      }
      if (!parsed.tools) parsed.tools = [{ type: "agent_toolset_20260401" }];
      if (Array.isArray(parsed.skills)) {
        parsed.skills = availableSkillsForSave(parsed.skills as SkillEntry[], customSkills);
      }
      if (!isEdit && parsed.visibility === undefined) parsed.visibility = visibility;
      if (isEdit && editAgent) {
        await api<Agent>(`/v1/agents/${editAgent.id}`, {
          method: "PUT",
          body: JSON.stringify(parsed),
        });
        closeCreate();
        onCreated?.();
      } else {
        const agent = await api<Agent>("/v1/agents", {
          method: "POST",
          body: JSON.stringify(parsed),
        });
        closeCreate();
        onCreated?.();
        nav(`/agents/${agent.id}`);
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Invalid config";
      setCreateError(msg);
    }
  };

  const filteredTemplates = templateSearch
    ? AGENT_TEMPLATES.filter(
        (t) =>
          t.name.toLowerCase().includes(templateSearch.toLowerCase()) ||
          t.description.toLowerCase().includes(templateSearch.toLowerCase()) ||
          t.tags.some((tag) => tag.toLowerCase().includes(templateSearch.toLowerCase())),
      )
    : AGENT_TEMPLATES;
  // A blank Agent is a different decision from selecting a reusable
  // blueprint, so it intentionally stays outside the searchable template
  // catalog and gets its own starting-point card.
  const reusableTemplates = filteredTemplates.filter((template) => template.id !== "blank");
  const blankTemplate = AGENT_TEMPLATES.find((template) => template.id === "blank");

  const inputCls =
    "w-full border border-border rounded-md px-3 py-2 min-h-11 sm:min-h-0 text-sm bg-bg text-fg outline-none focus:border-brand transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] placeholder:text-fg-subtle";
  const tabCls = (t: string) =>
    `inline-flex items-center justify-center px-3 py-1.5 min-h-11 sm:min-h-0 text-sm rounded-md transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
      tab === t ? "bg-brand text-brand-fg" : "text-fg-muted hover:bg-bg-surface"
    }`;

  // Resolve which card the Model dropdown should highlight: explicit pick
  // wins, otherwise derive from model_id (paste path / pre-select effect).
  // Empty string when nothing matches (e.g. paste mode with an unknown model).
  const selectedCardId =
    form.modelCardId || modelCards.find((mc) => mc.model_id === form.model)?.id || "";
  if (!open) {
    // Render the MCP picker anyway? No — it only makes sense while the
    // form dialog is mounted.
    return null;
  }

  return (
    <>
      <div
        className="fixed inset-0 bg-bg-overlay flex items-center justify-center z-50"
      >
        <div
          ref={createDialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={isEdit ? "Edit Agent" : "New Agent"}
          className={guidedEdit
            ? "fixed inset-y-0 right-0 left-[var(--sidebar-width)] w-auto max-w-none bg-bg shadow-2xl flex flex-col min-h-0"
            : createMode === "form"
              ? "bg-bg rounded-lg shadow-xl w-[min(96vw,1320px)] h-[92vh] flex flex-col"
              : "bg-bg rounded-lg shadow-xl w-[min(96vw,1400px)] h-[92vh] flex flex-col"}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Template selection step */}
          {createStep === "template" && (templatePreview ? (
            <TemplatePreview
              template={templatePreview}
              onBack={() => setTemplatePreview(null)}
              onUse={() => selectTemplate(templatePreview)}
              onCancel={closeCreate}
            />
          ) : (
            <>
              <div className="px-6 pt-6 pb-4 border-b border-border">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div><h2 className="font-display text-lg font-semibold text-fg">Create an agent</h2>
                    <p className="text-sm text-fg-muted mt-1">
                      Choose how to start. Environments, Vaults, files, and task input are selected later when you create a Session or run an Evaluation.
                    </p>
                  </div>
                </div>
                <input
                  value={templateSearch}
                  onChange={(e) => setTemplateSearch(e.target.value)}
                  className={`${inputCls} mt-3`}
                  placeholder="Search templates..."
                  aria-label="Search templates"
                />
              </div>
              <div className="flex-1 overflow-y-auto px-6 py-4">
                {blankTemplate && <section>
                  <h3 className="text-sm font-semibold text-fg">Blank configuration</h3>
                  <p className="mt-1 text-xs text-fg-muted">Create a blank Agent v1 and configure its instructions, model, tools, Skills, and MCP policy yourself.</p>
                  <button
                    type="button"
                    onClick={() => selectTemplate(blankTemplate)}
                    className="mt-3 w-full rounded-lg border border-brand/40 bg-brand-subtle p-4 text-left transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] hover:border-brand hover:bg-brand-subtle/70"
                  >
                    <div className="font-medium text-sm text-fg">Start from scratch</div>
                    <div className="mt-1 text-xs text-fg-muted">No predefined prompt, Skills, MCP servers, or business workflow.</div>
                    <div className="mt-3 text-xs font-medium text-brand">Configure Agent v1 →</div>
                  </button>
                </section>}

                <section className="mt-6">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <div><h3 className="text-sm font-semibold text-fg">Built-in templates</h3><p className="mt-1 text-xs text-fg-muted">Reusable starting points that create your own editable Agent v1.</p></div>
                    <span className="text-xs text-fg-muted">{reusableTemplates.length} templates</span>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    {reusableTemplates.map((tmpl) => (
                    <button
                      key={tmpl.id}
                      onClick={() => setTemplatePreview(tmpl)}
                      className="text-left border border-border rounded-lg p-4 hover:border-brand hover:bg-bg-surface transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
                    >
                      <div className="font-medium text-sm text-fg">
                        {tmpl.name}
                      </div>
                      <div className="text-xs text-fg-muted mt-1 line-clamp-2">
                        {tmpl.description}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {tmpl.source === "cma" && <span className="rounded bg-brand-subtle px-1.5 py-0.5 text-[10px] text-brand">CMA-inspired</span>}
                        {tmpl.readiness === "setup_required" && <span className="rounded bg-warning-subtle px-1.5 py-0.5 text-[10px] text-warning">Setup required</span>}
                      </div>
                      <div className="mt-3 border-t border-border pt-2.5 text-xs text-fg-muted">
                        <div className="font-medium text-fg">Included</div>
                        <div className="mt-1">
                          {tmpl.mcpServers.length > 0
                            ? `Connected systems: ${tmpl.mcpServers.map((server) => server.name).join(", ")}`
                            : "No connected systems required"}
                        </div>
                        <div className="mt-1">
                          {tmpl.skills.length > 0
                            ? `Skills: ${tmpl.skills.map((skill) => ANTHROPIC_SKILLS.find((known) => known.id === skill.skill_id)?.label ?? skill.skill_id).join(", ")}`
                            : "Skills: choose what you need"}
                        </div>
                      </div>
                      <div className="mt-2 rounded-md bg-bg-surface px-2 py-1.5 text-[11px] text-fg-subtle">
                        {tmpl.setupRequirements?.length
                          ? `Before launch: ${tmpl.setupRequirements[0]}`
                          : "Before launch: review the business goal, then run representative evaluation cases."}
                      </div>
                      {tmpl.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-2">
                          {tmpl.tags.map((tag) => (
                            <span
                              key={tag}
                              className="px-1.5 py-0.5 bg-bg-surface text-fg-muted rounded text-[10px]"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </button>
                    ))}
                  </div>
                </section>
                {reusableTemplates.length === 0 && (
                  <div className="text-center py-8 text-fg-subtle text-sm">
                    No templates match your search.
                  </div>
                )}
              </div>
              <div className="px-6 py-4 border-t border-border flex justify-end">
                <button
                  onClick={closeCreate}
                  className="inline-flex items-center min-h-11 sm:min-h-0 px-4 py-2 text-sm text-fg-muted hover:text-fg"
                >
                  Cancel
                </button>
              </div>
            </>
          ))}

          {/* Form step */}
          {createStep === "form" && (
            <>
              <div className="px-6 pt-6 pb-4 border-b border-border">
                <div className="flex items-center justify-between mb-1">
                  {isEdit ? (
                    // Edit mode has no template step to go back to —
                    // leave a spacer so the mode toggle stays right-aligned.
                    <span />
                  ) : (
                    <button
                      onClick={() => {
                        setCreateStep("template");
                        setTemplateSearch("");
                        setCreateMode("form");
                      }}
                      className="inline-flex items-center min-h-11 sm:min-h-0 text-sm text-fg-subtle hover:text-fg transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
                    >
                      &larr; Starting points
                    </button>
                  )}
                  <div className="flex items-center gap-2">
                    <div
                      className={`flex items-center gap-1 rounded-md p-0.5 ${
                        guidedEdit
                          ? "border border-amber-300/60 bg-amber-100/70"
                          : "bg-bg-surface"
                      }`}
                    >
                      <button
                        onClick={() => setGuidedEdit(false)}
                        className={`inline-flex items-center justify-center px-2 py-1 min-h-11 sm:min-h-0 text-xs rounded transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
                          !guidedEdit
                            ? "bg-bg text-fg font-medium shadow-sm"
                            : "text-fg-muted hover:text-fg"
                        }`}
                      >
                        Advanced
                      </button>
                      <button
                        onClick={() => {
                          if (createMode !== "form") switchMode("form");
                          setGuidedEdit(true);
                        }}
                        className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-1 min-h-11 sm:min-h-0 text-xs rounded border transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
                          guidedEdit
                            ? ASSISTANT_CTA_CLASS
                            : "border-amber-300/50 bg-amber-100/70 text-amber-900 hover:bg-amber-200/80 hover:text-amber-950"
                        }`}
                      >
                        <SparklesIcon className="size-3.5" />
                        Business
                      </button>
                    </div>
                    {!guidedEdit && (
                      <div className="flex items-center gap-0.5 bg-bg-surface rounded-md p-0.5">
                        {(["form", "yaml", "json"] as const).map((m) => (
                          <button
                            key={m}
                            onClick={() => switchMode(m)}
                            className={`inline-flex items-center justify-center px-2 py-1 min-h-11 sm:min-h-0 text-xs rounded transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
                              createMode === m
                                ? "bg-bg text-fg font-medium shadow-sm"
                                : "text-fg-muted hover:text-fg"
                            }`}
                          >
                            {m === "form" ? "Form" : m.toUpperCase()}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <h2 className="font-display text-lg font-semibold text-fg">
                  {isEdit ? `Edit Agent — ${editAgent?.name ?? ""}` : "New Agent"}
                </h2>
                {createMode === "form" && !guidedEdit && (
                  <div
                    role="tablist"
                    aria-label="Agent configuration sections"
                    className="mt-3 flex flex-wrap gap-1"
                  >
                    <button
                      role="tab"
                      aria-selected={tab === "basic"}
                      tabIndex={tab === "basic" ? 0 : -1}
                      onClick={() => setTab("basic")}
                      className={tabCls("basic")}
                    >
                      Basic
                    </button>
                    <button
                      role="tab"
                      aria-selected={tab === "tools"}
                      tabIndex={tab === "tools" ? 0 : -1}
                      onClick={() => setTab("tools")}
                      className={tabCls("tools")}
                    >
                      Tools{" "}
                      {Object.keys(form.toolOverrides).length > 0 && (
                        <span className="ml-1 text-xs opacity-60">
                          ({Object.keys(form.toolOverrides).length})
                        </span>
                      )}
                    </button>
                    <button
                      role="tab"
                      aria-selected={tab === "skills"}
                      tabIndex={tab === "skills" ? 0 : -1}
                      onClick={() => setTab("skills")}
                      className={tabCls("skills")}
                    >
                      Skills{" "}
                      {form.skills.length > 0 && (
                        <span className="ml-1 text-xs opacity-60">({form.skills.length})</span>
                      )}
                    </button>
                    <button
                      role="tab"
                      aria-selected={tab === "mcp"}
                      tabIndex={tab === "mcp" ? 0 : -1}
                      onClick={() => setTab("mcp")}
                      className={tabCls("mcp")}
                    >
                      MCP Servers{" "}
                      {form.mcpServers.length > 0 && (
                        <span className="ml-1 text-xs opacity-60">
                          ({form.mcpServers.length})
                        </span>
                      )}
                    </button>
                    <button
                      role="tab"
                      aria-selected={tab === "agents"}
                      tabIndex={tab === "agents" ? 0 : -1}
                      onClick={() => setTab("agents")}
                      className={tabCls("agents")}
                    >
                      Multi-Agent{" "}
                      {form.callableAgents.length > 0 && (
                        <span className="ml-1 text-xs opacity-60">
                          ({form.callableAgents.length})
                        </span>
                      )}
                    </button>
                    <button
                      role="tab"
                      aria-selected={tab === "presentation"}
                      tabIndex={tab === "presentation" ? 0 : -1}
                      onClick={() => setTab("presentation")}
                      className={tabCls("presentation")}
                    >
                      Response renderers
                      {form.presentationRenderers.length > 0 && (
                        <span className="ml-1 text-xs opacity-60">({form.presentationRenderers.length})</span>
                      )}
                    </button>
                  </div>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
                <div className={guidedEdit ? undefined : "hidden"} aria-hidden={!guidedEdit}>
                  <BusinessBuilderPanel
                    initialHandoff={initialBuilderHandoff}
                    form={form}
                    setForm={setForm}
                    inputCls={inputCls}
                    customSkills={customSkills}
                    registeredConnections={registryResponse?.data ?? []}
                    onAddMcp={addMcpFromRegistry}
                    onOpenMcpPicker={() => setShowBusinessConnectionPicker(true)}
                    onOpenCapabilities={() => setShowBusinessCapabilities(true)}
                    onAdoptTemplate={adoptBuilderTemplate}
                    onAdoptAgentVersion={adoptBuilderAgentVersion}
                    onRemoveMcp={removeMcp}
                    allAgents={allAgents}
                    publication={businessPublication}
                    packageDraftId={businessPackageDraft}
                    isEdit={isEdit}
                    editAgentId={editAgent?.id ?? null}
                    baseline={editAgent ? agentToForm(editAgent) : null}
                    onOpenPublishedAgent={(agentId) => { closeCreate(); nav(`/agents/${agentId}`); }}
                    onOpenNewSession={(agentId) => { closeCreate(); nav(`/sessions?new=1&agent_id=${encodeURIComponent(agentId)}`); }}
                    onTryComposition={(agentId, version) => {
                      const query = new URLSearchParams({ new: "1", agent_id: agentId, agent_version: String(version), trial: "composition" });
                      closeCreate();
                      nav(`/sessions?${query}`);
                    }}
                    onTryRecommendedAgent={(agent) => {
                      const query = new URLSearchParams({ new: "1", agent_id: agent.agent_id, agent_version: String(agent.version), trial: "1" });
                      closeCreate();
                      nav(`/sessions?${query}`);
                    }}
                  />
                </div>
                {/* Code editor mode (YAML/JSON) */}
                {!guidedEdit && createMode !== "form" && (
                  <div className="space-y-3 h-full flex flex-col">
                    {createError && (
                      <div className="text-sm text-danger bg-danger-subtle border border-danger/30 rounded-lg px-3 py-2">
                        {createError}
                      </div>
                    )}
                    <textarea
                      value={codeValue}
                      onChange={(e) => setCodeValue(e.target.value)}
                      className={`${inputCls} flex-1 min-h-[560px] resize-y font-mono text-xs leading-relaxed`}
                      spellCheck={false}
                    />
                  </div>
                )}
                {/* Form mode */}
                {!guidedEdit && createMode === "form" && tab === "basic" && (
                  <BasicTab
                    form={form}
                    setForm={setForm}
                    createError={createError}
                    inputCls={inputCls}
                    modelCards={modelCards}
                    runtimes={runtimes}
                    selectedCardId={selectedCardId}
                    harness={selectedHarness}
                    selectableHarnesses={selectableHarnesses}
                  />
                )}

                {!guidedEdit && createMode === "form" && tab === "tools" && (
                  <ToolsTab
                    form={form}
                    setForm={setForm}
                    createError={createError}
                    harness={selectedHarness}
                  />
                )}

                {!guidedEdit && createMode === "form" && tab === "skills" && (
                  <SkillsTab
                    form={form}
                    setForm={setForm}
                    customSkills={customSkills}
                    toggleAnthropicSkill={toggleAnthropicSkill}
                  />
                )}

                {!guidedEdit && createMode === "form" && tab === "mcp" && (
                  <McpTab
                    form={form}
                    inputCls={inputCls}
                    onPickFromRegistry={() => setShowMcpPicker(true)}
                    addMcp={addMcp}
                    updateMcp={updateMcp}
                    replaceMcp={replaceMcp}
                    removeMcp={removeMcp}
                    api={api}
                    registeredConnections={registryResponse?.data ?? []}
                    registryDrafts={mcpRegistryDrafts}
                    setRegistryDrafts={setMcpRegistryDrafts}
                  />
                )}

                {!guidedEdit && createMode === "form" && tab === "agents" && (
                  <AgentsTab
                    form={form}
                    setForm={setForm}
                    allAgents={allAgents}
                    addCallable={addCallable}
                    removeCallable={removeCallable}
                  />
                )}

                {!guidedEdit && createMode === "form" && tab === "presentation" && (
                  <ResponseRenderersTab form={form} setForm={setForm} />
                )}
              </div>

              <div className={guidedEdit
                ? "grid gap-3 border-t border-border px-6 py-4 lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:items-center"
                : "flex flex-col gap-3 border-t border-border px-6 py-4 sm:flex-row sm:items-center sm:justify-between"}>
                <div className="min-w-0 flex-1 text-xs text-fg-subtle">
                  {!guidedEdit && createMode === "form" && createError && (
                    <p role="alert" className="mb-2 text-sm font-medium text-danger">{createError}</p>
                  )}
                  {guidedEdit && <span>Business builder · technical configuration stays in Advanced</span>}
                  {!guidedEdit && createMode === "form" && (
                    <>
                      {form.skills.length > 0 && (
                        <span className="mr-3">{form.skills.length} skills</span>
                      )}
                      {form.mcpServers.length > 0 && (
                        <span className="mr-3">{form.mcpServers.length} MCP</span>
                      )}
                      {form.callableAgents.length > 0 && (
                        <span>{form.callableAgents.length} agents</span>
                      )}
                    </>
                  )}
                  {!guidedEdit && createMode !== "form" && (
                    <span>{createMode.toUpperCase()} editor</span>
                  )}
                  {!guidedEdit && !isEdit && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <label className="flex items-center gap-2">Visibility
                      <select aria-label="New agent visibility" value={visibility} onChange={event => setVisibility(event.target.value as "private" | "workspace")} className="rounded border border-border bg-bg px-2 py-1">
                        <option value="private">Private</option><option value="workspace">Workspace</option>
                      </select>
                    </label>
                    <span>Choose sharing now. After creation, only a workspace admin or owner can change it in Permissions.</span>
                  </div>}
                  {isEdit && <span className="mt-2 block max-w-2xl">Editing an Agent creates a new version but does not change Visibility. Ask a workspace admin or owner to change sharing in Permissions.</span>}
                </div>
                {guidedEdit && !isEdit && (
                  <label className="flex shrink-0 items-center gap-2 text-xs text-fg-subtle">
                    Visibility
                    <select aria-label="New agent visibility" value={visibility} onChange={event => setVisibility(event.target.value as "private" | "workspace")} className="rounded border border-border bg-bg px-2 py-1 text-fg">
                      <option value="private">Private</option><option value="workspace">Workspace</option>
                    </select>
                    <span className="hidden 2xl:inline">Workspace admins can change sharing later.</span>
                  </label>
                )}
                <div className={`flex shrink-0 items-center justify-end gap-2 ${guidedEdit ? "whitespace-nowrap" : "flex-wrap sm:flex-nowrap"}`}>
                  <Button variant="ghost" className="whitespace-nowrap" onClick={closeCreate}>
                    Cancel
                  </Button>
                  {guidedEdit || createMode === "form" ? (
                    <Button className="whitespace-nowrap" onClick={() => void create()} disabled={!form.name || !canSave || (!!businessPublication && guidedEdit)}>
                      {guidedEdit
                        ? businessPublication ? "Published" : businessPackageDraft ? (isEdit ? "Publish Agent update" : "Publish Agent") : (isEdit ? "Finalize update draft" : "Finalize Agent draft")
                        : isEdit ? "Save business changes" : "Create agent"}
                    </Button>
                  ) : (
                    <Button className="whitespace-nowrap" onClick={createFromCode} disabled={!codeValue.trim() || !canSave}>
                      {isEdit ? "Save Changes" : "Create Agent"}
                    </Button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* MCP server registry picker — same MCP_REGISTRY the vault page uses */}
      <McpServerPickerModal
        open={showMcpPicker}
        onClose={() => setShowMcpPicker(false)}
        alreadyAddedUrls={form.mcpServers.map((m) => m.url)}
        onPick={addMcpFromRegistry}
        entries={[...(registryResponse?.data ?? [])
          .filter((entry) => !MCP_REGISTRY.some((known) => sameMcpUrl(known.url, entry.url)))
          .map((entry) => ({ ...entry, id: entry.url })), ...MCP_REGISTRY]}
      />
      <BusinessConnectionPickerModal
        open={showBusinessConnectionPicker}
        onClose={() => setShowBusinessConnectionPicker(false)}
        alreadyAddedUrls={form.mcpServers.map((m) => m.url)}
        registeredConnections={registryResponse?.data ?? []}
        onPick={addMcpFromRegistry}
      />
      <BusinessCapabilitiesDialog
        open={showBusinessCapabilities}
        onClose={() => setShowBusinessCapabilities(false)}
        form={form}
        setForm={setForm}
        customSkills={customSkills}
        toggleAnthropicSkill={toggleAnthropicSkill}
      />
    </>
  );
}

type FormState = typeof INITIAL_FORM;
type FormSetter = React.Dispatch<React.SetStateAction<FormState>>;

function formFromTemplate(template: AgentTemplate): FormState {
  if (template.id === "blank") return { ...INITIAL_FORM };
  return {
    ...INITIAL_FORM,
    name: template.name,
    model: template.model,
    system: template.system,
    description: template.description,
    mcpServers: template.mcpServers.map((server) => ({ ...server })),
    skills: template.skills.map((skill) => skillForForm(skill)),
  };
}

type BusinessDraftField = "name" | "description" | "system" | "outputFormat";

function titleFromBusinessGoal(goal: string): string {
  const compact = goal.replace(/\s+/g, " ").trim();
  if (!compact) return "Business assistant";
  const firstSentence = compact.split(/[.!?。！？]/)[0]?.trim() || compact;
  return firstSentence.length > 72 ? `${firstSentence.slice(0, 69)}…` : firstSentence;
}

function BusinessBuilderPanel({
  initialHandoff,
  form,
  setForm,
  inputCls,
  customSkills,
  registeredConnections,
  onAddMcp,
  onOpenMcpPicker,
  onOpenCapabilities,
  onAdoptTemplate,
  onAdoptAgentVersion,
  onRemoveMcp,
  allAgents,
  publication,
  packageDraftId,
  isEdit,
  editAgentId,
  baseline,
  onOpenPublishedAgent,
  onOpenNewSession,
  onTryComposition,
  onTryRecommendedAgent,
}: {
  initialHandoff?: AskOmaBuilderHandoff | null;
  form: FormState;
  setForm: FormSetter;
  inputCls: string;
  customSkills: AgentFormDialogProps["customSkills"];
  registeredConnections: ReadonlyArray<RegisteredMcpConnection>;
  onAddMcp: (entry: McpRegistryEntry) => void;
  onOpenMcpPicker: () => void;
  onOpenCapabilities: () => void;
  onAdoptTemplate: (template: AgentTemplate) => void;
  onAdoptAgentVersion: (preview: AskOmaBuilderAgentDraftPreview) => void;
  onRemoveMcp: (index: number) => void;
  allAgents: Agent[];
  publication: { packageId: string; agentId: string; version: number; hasComposition: boolean } | null;
  packageDraftId: string | null;
  isEdit: boolean;
  editAgentId: string | null;
  baseline: FormState | null;
  onOpenPublishedAgent: (agentId: string) => void;
  onOpenNewSession: (agentId: string) => void;
  onTryComposition: (agentId: string, version: number) => void;
  onTryRecommendedAgent: (agent: AskOmaBuilderAgentRecommendation) => void;
}) {
  const { api } = useApi();
  const [builderConversationId, setBuilderConversationId] = useState<string | null>(null);
  const [builderTranscript, setBuilderTranscript] = useState<Array<{ role: "user" | "assistant"; text: string }>>([]);
  const [builderSummary, setBuilderSummary] = useState<AskOmaBuilderSummary | null>(null);
  const [sessionEvidence, setSessionEvidence] = useState<AskOmaBuilderSessionEvidenceSelection[]>([]);
  const [checkingAgentId, setCheckingAgentId] = useState<string | null>(null);
  const [agentTrialError, setAgentTrialError] = useState("");
  const [agentVersionError, setAgentVersionError] = useState("");
  const [agentVersionPreview, setAgentVersionPreview] = useState<{
    agent: AskOmaBuilderAgentRecommendation;
    preview: AskOmaBuilderAgentDraftPreview;
  } | null>(null);
  const [adoptedAgentVersion, setAdoptedAgentVersion] = useState<{
    source: AskOmaBuilderAgentDraftPreview["source"];
    gaps: string[];
  } | null>(null);
  const [askOmaAttachmentLimitations, setAskOmaAttachmentLimitations] = useState<string[]>([]);
  const [askOmaLoading, setAskOmaLoading] = useState(false);
  const [askOmaError, setAskOmaError] = useState("");
  const lastProposal = useRef<Record<BusinessDraftField, string> | null>(null);
  const lastSessionEvidenceContext = useRef("[]");
  const processedHandoff = useRef<string | null>(null);
  const manualDraftFields = useRef(new Set<BusinessDraftField>());
  const [templateRecommendations, setTemplateRecommendations] = useState<ReturnType<typeof recommendAgentTemplates> | null>(null);
  const [previewTemplateId, setPreviewTemplateId] = useState<string | null>(null);
  const [adoptedTemplate, setAdoptedTemplate] = useState<AgentTemplate | null>(null);
  const draftNameInput = useRef<HTMLInputElement>(null);
  const templatePreview = templateRecommendations?.find(({ template }) => template.id === previewTemplateId);
  const editDraftField = (field: BusinessDraftField, value: string) => {
    manualDraftFields.current.add(field);
    setForm((current) => ({ ...current, [field]: value }));
  };
  const adoptTemplate = (template: AgentTemplate) => {
    manualDraftFields.current = new Set(["name", "description", "system", "outputFormat"]);
    onAdoptTemplate(template);
    setAdoptedAgentVersion(null);
    setAgentVersionPreview(null);
    setAdoptedTemplate(template);
    setPreviewTemplateId(null);
    draftNameInput.current?.focus();
  };
  const selectedSkillCount = form.skills.length;
  const connectedSystemCount = form.mcpServers.length;
  const requiresApproval = form.toolDefaultPermission === "always_ask";
  const skillLabels = new Map([
    ...ANTHROPIC_SKILLS.map((skill): [string, string] => [skill.id, skill.label]),
    ...customSkills.map((skill): [string, string] => [skill.id, skill.name]),
  ]);
  const selectedSkills = form.skills.map((skill) => ({
    id: skill.skill_id,
    unavailable: isCustomSkillBinding(skill) && !skillLabels.has(skill.skill_id),
    label: isCustomSkillBinding(skill) && !skillLabels.has(skill.skill_id)
      ? `Unavailable skill · ${skill.skill_id}`
      : skillLabels.get(skill.type === "anthropic" ? skill.skill_id.replace(/^builtin_/, "") : skill.skill_id) ?? skill.skill_id,
  }));
  const retiredSkillIds = new Set(customSkills.filter((skill) => skill.retired).map((skill) => skill.id));
  const recommendedSkills = (builderSummary?.skill_recommendations ?? []).filter(
    (skill) => skillLabels.has(skill.skill_id) && !retiredSkillIds.has(skill.skill_id),
  );
  const connectionCatalog = new Map<string, McpRegistryEntry>([
    ...MCP_REGISTRY.filter((entry) => entry.business).map((entry): [string, McpRegistryEntry] => [entry.id, entry]),
    ...registeredConnections
      .filter((entry) => !MCP_REGISTRY.some((known) => sameMcpUrl(known.url, entry.url)))
      .map((entry): [string, McpRegistryEntry] => [entry.id, { ...entry, id: entry.url }]),
  ]);
  const recommendedConnections = (builderSummary?.connection_recommendations ?? []).flatMap((recommendation) => {
    const entry = connectionCatalog.get(recommendation.connection_id);
    return entry ? [{ ...recommendation, entry }] : [];
  });
  const recommendedSkillBinding = (skillId: string): SkillEntry => skillForForm({
    type: ANTHROPIC_SKILL_IDS.has(skillId) ? "anthropic" : "custom",
    skill_id: skillId,
    version: customSkills.find((skill) => skill.id === skillId)?.latest_version,
  });
  const hasRecommendedSkill = (skillId: string) => {
    const binding = recommendedSkillBinding(skillId);
    return form.skills.some((skill) => skillForForm(skill).skill_id === binding.skill_id);
  };
  const addRecommendedSkill = (skillId: string) => {
    if (hasRecommendedSkill(skillId)) return;
    setForm({ ...form, skills: [...form.skills, recommendedSkillBinding(skillId)] });
  };

  const changedFields = baseline ? [
    baseline.name !== form.name ? "Name" : null,
    baseline.description !== form.description ? "Description" : null,
    baseline.system !== form.system ? "Instructions" : null,
    baseline.outputFormat !== form.outputFormat ? "Response format" : null,
    JSON.stringify(baseline.skills) !== JSON.stringify(form.skills) ? "Skills" : null,
    JSON.stringify(baseline.mcpServers) !== JSON.stringify(form.mcpServers) ? "Connections" : null,
    JSON.stringify(baseline.callableHandoffs) !== JSON.stringify(form.callableHandoffs) ? "Callable Agents" : null,
  ].filter((field): field is string => Boolean(field)) : [];

  const tryRecommendedAgent = async (agent: AskOmaBuilderAgentRecommendation) => {
    if (!builderConversationId) return;
    setCheckingAgentId(agent.agent_id);
    setAgentTrialError("");
    try {
      const current = await api<AskOmaBuilderConversation>(`/v1/ask_oma/builder/conversations/${encodeURIComponent(builderConversationId)}`, { quiet: true });
      const recommendations = current.summary.agent_recommendations ?? [];
      if (recommendations.some((candidate) => candidate.agent_id === agent.agent_id && candidate.version === agent.version)) {
        onTryRecommendedAgent(agent);
      } else {
        setBuilderSummary((summary) => summary && { ...summary, agent_recommendations: recommendations });
        setAgentTrialError("This Agent is no longer available to try.");
      }
    } catch (error) {
      setAgentTrialError(error instanceof ApiError && (error.status === 403 || error.status === 404)
        ? "This Agent is no longer available to try."
        : "Could not check Agent availability. Try again.");
    } finally {
      setCheckingAgentId(null);
    }
  };

  const loadAgentVersion = async (agent: AskOmaBuilderAgentRecommendation, adopt = false) => {
    setCheckingAgentId(agent.agent_id);
    setAgentVersionError("");
    setPreviewTemplateId(null);
    try {
      const preview = await api<AskOmaBuilderAgentDraftPreview>(
        `/v1/ask_oma/builder/agents/${encodeURIComponent(agent.agent_id)}/versions/${agent.version}/draft-preview`,
        { quiet: true },
      );
      if (!adopt) {
        setAgentVersionPreview({ agent, preview });
        return;
      }
      manualDraftFields.current = new Set(["name", "description", "system", "outputFormat"]);
      onAdoptAgentVersion(preview);
      setAdoptedAgentVersion({ source: preview.source, gaps: agent.gaps });
      setAdoptedTemplate(null);
      setAgentVersionPreview(null);
      draftNameInput.current?.focus();
    } catch (error) {
      setAgentVersionPreview(null);
      setAgentVersionError(error instanceof ApiError && (error.status === 403 || error.status === 404)
        ? "This Agent version is no longer available as a draft source. Continue with your draft or choose a template."
        : "Could not check this Agent version. Try again.");
    } finally {
      setCheckingAgentId(null);
    }
  };

  const askOma = async (message: string, files: PromptInputFile[] = [], existingFileIds: string[] = []) => {
    if (!message.trim() || checkingAgentId) return;
    const submittedMessage = message.trim();
    const sessionEvidenceKey = JSON.stringify(sessionEvidence);
    const includeSessionEvidence = sessionEvidenceKey !== lastSessionEvidenceContext.current;
    // A Builder turn is durable once the request reaches Main Node, but the
    // response can legitimately take longer than this UI request. Show the
    // user's turn immediately so a retryable timeout never looks like a lost
    // message or leaves it stranded in the composer.
    const optimisticTranscript = [...builderTranscript, { role: "user" as const, text: submittedMessage }];
    setBuilderTranscript(optimisticTranscript);
    setAskOmaLoading(true);
    setAskOmaError("");
    setAgentTrialError("");
    setAgentVersionError("");
    try {
      // Accept legacy summaries during rollout and normalize missing fields below.
      type BuilderResult = Pick<AskOmaBuilderTurnResult, "session_id" | "reply"> & {
        transcript?: AskOmaBuilderTurnResult["transcript"];
        summary?: Partial<AskOmaBuilderSummary>;
      };
        const uploadedRequirements = await Promise.all(files.map(async (file) => {
          const localFile = file.originalFile ?? await (async () => {
            const response = await fetch(file.url);
            const blob = await response.blob();
            return new File([blob], file.filename ?? "requirement", { type: file.mediaType ?? blob.type });
          })();
          const body = new FormData();
          body.append("file", localFile);
          return api<{ id: string; filename: string; media_type: string }>("/v1/files", { method: "POST", body });
        }));
      const endpoint = builderConversationId
        ? `/v1/ask_oma/builder/conversations/${builderConversationId}/turns`
        : "/v1/ask_oma/builder/conversations";
      const agentContext = isEdit && editAgentId ? {
        mode: "edit" as const,
        agent_id: editAgentId,
        // This is a deliberately narrow, credential-free view of the editable
        // draft. Main Node persists it only in the Builder's private session.
        current_draft: {
          name: form.name,
          description: form.description,
          business_instructions: form.system,
          output_format: form.outputFormat,
          harness: form.harness,
          model: form.model,
          skills: form.skills.map((skill) => ({ type: skill.type, skill_id: skill.skill_id })),
          mcp_servers: form.mcpServers.map((server) => ({
            name: server.name,
            type: server.type,
            url: server.url,
            ...(server.allowed_tools ? { allowed_tools: server.allowed_tools } : {}),
            ...(server.denied_tools ? { denied_tools: server.denied_tools } : {}),
          })),
          response_renderers: form.presentationRenderers.map((renderer) => ({
            renderer: renderer.renderer,
            renderer_version: renderer.version,
          })),
        },
      } : undefined;
      const result = await api<BuilderResult>(endpoint, {
        method: "POST",
        body: JSON.stringify({
          message: submittedMessage,
          file_ids: [...new Set([...existingFileIds, ...uploadedRequirements.map((file) => file.id)])],
          ...(agentContext ? { agent_context: agentContext } : {}),
          ...(includeSessionEvidence ? { session_evidence: sessionEvidence } : {}),
          ...(adoptedAgentVersion ? {
            draft_context: {
              task_gaps: adoptedAgentVersion.gaps,
              selected_skill_ids: form.skills.map((skill) => skill.skill_id.replace(/^builtin_/, "")),
              selected_connection_ids: [...connectionCatalog].filter(([, entry]) =>
                form.mcpServers.some((server) => sameMcpUrl(server.url, entry.url)),
              ).map(([id]) => id),
            },
          } : {}),
        }),
      });
      const summary = {
        agent_name: result.summary?.agent_name ?? "",
        business_goal: result.summary?.business_goal ?? "",
        audience: result.summary?.audience ?? "",
        inputs: result.summary?.inputs ?? [],
        outputs: result.summary?.outputs ?? [],
        constraints: result.summary?.constraints ?? [],
        confirmed: result.summary?.confirmed ?? [],
        suggestions: result.summary?.suggestions ?? [],
        open_questions: result.summary?.open_questions ?? [],
        source_notes: result.summary?.source_notes ?? [],
        agent_recommendations: result.summary?.agent_recommendations ?? [],
        skill_recommendations: result.summary?.skill_recommendations ?? [],
        connection_recommendations: result.summary?.connection_recommendations ?? [],
      };
      const transcript = Array.isArray(result.transcript)
        ? result.transcript.filter((entry) => (entry.role === "user" || entry.role === "assistant") && typeof entry.text === "string")
        : [];
      const nextTranscript = transcript.length > 0 ? transcript : [...optimisticTranscript];
      if (!nextTranscript.some((entry) => entry.role === "user" && entry.text === submittedMessage)) {
        nextTranscript.push({ role: "user", text: submittedMessage });
      }
      if (!nextTranscript.some((entry) => entry.role === "assistant" && entry.text === result.reply)) {
        nextTranscript.push({ role: "assistant", text: result.reply });
      }
      setBuilderConversationId(result.session_id);
      lastSessionEvidenceContext.current = sessionEvidenceKey;
      setBuilderTranscript(nextTranscript);
      setBuilderSummary(summary);
      setAskOmaAttachmentLimitations(summary.source_notes);
      setTemplateRecommendations(recommendAgentTemplates([
        submittedMessage, summary.business_goal, ...summary.inputs, ...summary.outputs, ...summary.confirmed,
      ].join("\n")));
      setPreviewTemplateId(null);
      setAgentVersionPreview(null);
      const proposal = {
        name: summary.agent_name || titleFromBusinessGoal(summary.business_goal),
        description: summary.audience,
        system: summary.business_goal ? businessInstructionsFor(summary.business_goal) : "",
        outputFormat: summary.outputs.join("\n"),
      };
      const previousProposal = lastProposal.current;
      lastProposal.current = proposal;
      setForm((current) => {
        const next = { ...current };
        for (const field of Object.keys(proposal) as BusinessDraftField[]) {
          if (manualDraftFields.current.has(field)) continue;
          if (!previousProposal || current[field] === previousProposal[field]) {
            next[field] = proposal[field] || current[field];
          }
        }
        return next;
      });
    } catch (error) {
      setAskOmaError(error instanceof Error ? error.message : "Ask OMA could not generate a draft. Please try again.");
    } finally { setAskOmaLoading(false); }
  };

  useEffect(() => {
    if (!initialHandoff || processedHandoff.current === initialHandoff.message) return;
    processedHandoff.current = initialHandoff.message;
    void askOma(initialHandoff.message, [], initialHandoff.file_ids);
  }, [initialHandoff]);

  return (
    <div className="grid w-full gap-4 overflow-y-auto pb-2 pr-1 lg:grid-cols-2">
      <section className="flex min-h-[36rem] flex-col rounded-xl border border-border bg-bg" aria-label="Ask OMA Builder conversation">
        <header className="border-b border-border px-5 py-4">
          <p className="text-base font-semibold text-fg">Build with Ask OMA</p>
          <p className="mt-1 text-sm text-fg-muted">Discuss the outcome, constraints, and changes. Ask OMA keeps the draft at right up to date.</p>
        </header>
        {isEdit && editAgentId && <div className="px-4 pt-3">
          <BuilderSessionHistory agentId={editAgentId} onChange={setSessionEvidence} />
        </div>}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {builderTranscript.length === 0 && <div className="rounded-lg border border-dashed border-border bg-bg-surface/40 p-4 text-sm text-fg-muted"><p className="font-medium text-fg">{isEdit ? "What would you like to change about this Agent?" : "What would you like this Agent to do?"}</p><p className="mt-1">{isEdit ? "Describe what should improve. You can optionally add recent Session examples above as context." : "Describe the work in your own words, or attach an existing requirement document. You can refine the result over several turns."}</p></div>}
          {builderTranscript.map((message, index) => <div key={`${message.role}-${index}`} className={`max-w-[92%] rounded-lg px-3 py-2.5 text-sm leading-relaxed ${message.role === "user" ? "ml-auto border border-info/30 bg-info-subtle text-fg" : "bg-bg-surface text-fg"}`}>
            <span className="mb-1 block text-xs font-medium opacity-70">{message.role === "user" ? "You" : "Ask OMA"}</span>{message.text}
          </div>)}
          {askOmaLoading && <div className="w-fit rounded-lg bg-bg-surface px-3 py-2 text-sm text-fg-muted">Ask OMA is updating the draft…</div>}
          {askOmaError && <p className="text-sm text-danger">{askOmaError}</p>}
        </div>
        <div className="border-t border-border p-4">
          {initialHandoff?.files.length ? <div className="mb-2 flex flex-wrap gap-2" aria-label="Documents carried from Explore">
            {initialHandoff.files.map((file) => <span key={file.id} className="inline-flex max-w-full items-center gap-1.5 rounded bg-bg-surface px-2 py-1 text-xs text-fg-muted"><FileText className="size-3.5 shrink-0" /><span className="max-w-64 truncate">{file.filename}</span><span>from Explore</span></span>)}
          </div> : null}
          <PromptInput
            accept=".pdf,.docx,.xlsx,.pptx,.md,.markdown,.eml,.csv,.json,application/pdf,text/markdown,message/rfc822,text/csv,application/json,text/json,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            fileInputAriaLabel="Attach requirement document"
            maxFiles={1}
            maxFileSize={25 * 1024 * 1024}
            onError={(error) => setAskOmaError(error.message)}
            onSubmit={({ text, files }) => askOma(text, files)}
          >
            <BuilderAttachmentChips />
            <PromptInputTextarea aria-label="Ask OMA message" disabled={askOmaLoading} placeholder={isEdit ? "Describe the change or improvement you want…" : "Ask for an Agent, clarify a requirement, or describe a change…"} />
            <PromptInputFooter>
              <PromptInputTools><BuilderAttachButton disabled={askOmaLoading} /></PromptInputTools>
              <PromptInputSubmit aria-label={askOmaLoading ? "Working…" : "Send"} title={askOmaLoading ? "Working…" : "Send"} status={askOmaLoading ? "submitted" : undefined} disabled={askOmaLoading || !!checkingAgentId} />
            </PromptInputFooter>
          </PromptInput>
          <p className="mt-2 text-xs text-fg-subtle">Attach one PDF, Word, Excel, PowerPoint, Markdown, EML, CSV, or JSON document. It is read only in an isolated sandbox, never as a model-native attachment.</p>
          <AskOmaScopeNotice scope="builder" />
        </div>
      </section>

      <aside className="space-y-4" aria-label="Agent draft preview">
        {builderSummary && <section className="rounded-xl border border-border bg-bg p-4" aria-label="Recommended Workspace Agents">
          <h3 className="font-semibold text-fg">Recommended Workspace Agents</h3>
          {agentTrialError && <p role="alert" className="mt-2 text-xs text-danger">{agentTrialError}</p>}
          {agentVersionError && <p role="alert" className="mt-2 text-xs text-danger">{agentVersionError}</p>}
          {adoptedAgentVersion && <p role="status" className="mt-2 text-sm text-fg-muted">
            Draft started from {adoptedAgentVersion.source.name} v{adoptedAgentVersion.source.version}.
          </p>}
          {builderSummary.agent_recommendations.length === 0 && <p className="mt-2 text-sm text-fg-muted">No available Workspace Agent matched this request. Continue with the editable draft below.</p>}
          <div className="mt-2 space-y-2">
            {builderSummary.agent_recommendations.map((agent) => (
              <div key={agent.agent_id} className="rounded-lg border border-border bg-bg p-3">
                <div className="flex flex-col items-start justify-between gap-3 sm:flex-row">
                  <div className="min-w-0 break-words">
                    <p className="text-sm font-medium text-fg">{agent.name} <span className="text-xs text-fg-muted">v{agent.version}</span></p>
                    <p className="mt-1 text-xs text-fg-muted">{agent.reason}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap justify-end gap-2">
                    <Button type="button" size="sm" variant="outline" aria-label={`Try ${agent.name}`}
                      disabled={askOmaLoading || !!checkingAgentId} onClick={() => void tryRecommendedAgent(agent)}>
                      Try Agent
                    </Button>
                    {!isEdit && !publication && <Button type="button" size="sm" variant="outline"
                      aria-label={`Preview draft from ${agent.name}`} disabled={askOmaLoading || !!checkingAgentId}
                      onClick={() => void loadAgentVersion(agent)}>
                      Preview draft
                    </Button>}
                  </div>
                </div>
                {agent.gaps.length > 0 && <SummaryList title="Task gaps" values={agent.gaps} />}
                {agent.prerequisites.length > 0 && <SummaryList title="Prerequisites" values={agent.prerequisites} />}
                {agent.conditions_to_confirm.length > 0 && <SummaryList title="Conditions to confirm" values={agent.conditions_to_confirm} />}
                {agentVersionPreview?.agent.agent_id === agent.agent_id && <AgentVersionDraftPreview
                  preview={agentVersionPreview.preview}
                  checking={askOmaLoading || !!checkingAgentId}
                  onClose={() => setAgentVersionPreview(null)}
                  onUse={() => void loadAgentVersion(agentVersionPreview.agent, true)}
                />}
              </div>
            ))}
          </div>
        </section>}

        <section className="rounded-xl border border-info/30 bg-info-subtle/20 p-4" aria-label="Requirement summary">
          <div className="flex items-center justify-between gap-2"><h3 className="font-semibold text-fg">Requirement summary</h3><span className="rounded-full bg-bg px-2 py-1 text-xs text-fg-muted">Live</span></div>
          <p className="mt-2 text-sm leading-relaxed text-fg-muted">{builderSummary?.business_goal || "Confirmed requirements will appear here as you discuss them with Ask OMA."}</p>
          {builderSummary?.audience && <p className="mt-3 text-xs text-fg-muted"><span className="font-medium text-fg">For:</span> {builderSummary.audience}</p>}
          {(builderSummary?.inputs.length ?? 0) > 0 && <SummaryList title="Inputs" values={builderSummary!.inputs} />}
          {(builderSummary?.outputs.length ?? 0) > 0 && <SummaryList title="Outputs" values={builderSummary!.outputs} />}
          {(builderSummary?.constraints.length ?? 0) > 0 && <SummaryList title="Constraints" values={builderSummary!.constraints} />}
          {(builderSummary?.open_questions.length ?? 0) > 0 && <SummaryList title="Still to decide" values={builderSummary!.open_questions} warning />}
          {askOmaAttachmentLimitations.length > 0 && <SummaryList title="Document limitations" values={askOmaAttachmentLimitations} warning />}
        </section>

        {!isEdit && !publication && templateRecommendations && (
          <section className="rounded-xl border border-border bg-bg" aria-label="Recommended templates">
            {templatePreview ? (
              <TemplatePreview
                template={templatePreview.template}
                recommendationReason={templatePreview.reason}
                needsModel={!templatePreview.template.model && !form.model}
                onBack={() => setPreviewTemplateId(null)}
                onUse={() => adoptTemplate(templatePreview.template)}
              />
            ) : (
              <div className="space-y-3 p-4">
                <h3 className="font-semibold text-fg">Recommended templates</h3>
                {adoptedTemplate && <p role="status" className="text-sm text-fg-muted">Draft started from {adoptedTemplate.name}.</p>}
                {templateRecommendations.length === 0 && <p className="text-sm text-fg-muted">No built-in template matches these requirements. You can continue editing your draft.</p>}
                {templateRecommendations.map(({ template, reason }) => (
                  <div key={template.id} className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
                    <div>
                      <p className="text-sm font-medium text-fg">{template.name}</p>
                      <p className="mt-1 text-xs text-fg-muted">{reason}</p>
                    </div>
                    <Button type="button" size="sm" variant="outline" aria-label={`Preview ${template.name}`} disabled={!!checkingAgentId} onClick={() => { setAgentVersionPreview(null); setPreviewTemplateId(template.id); }}>Preview</Button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {recommendedSkills.length > 0 && <section className="rounded-xl border border-brand/30 bg-brand-subtle/20 p-4" aria-label="Recommended capabilities">
          <h3 className="font-semibold text-fg">Recommended capabilities</h3>
          <p className="mt-1 text-xs leading-relaxed text-fg-muted">Ask OMA recommends only Skills currently available to you. Review each one before adding it to this draft.</p>
          <div className="mt-3 space-y-2">{recommendedSkills.map((skill) => {
            const selected = hasRecommendedSkill(skill.skill_id);
            const label = skillLabels.get(skill.skill_id) ?? skill.skill_id;
            return <div key={skill.skill_id} className="rounded-lg border border-border bg-bg p-3"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-medium text-fg">{label}</p><p className="mt-1 text-xs leading-relaxed text-fg-muted">{skill.reason}</p></div><Button type="button" size="sm" variant="outline" disabled={selected} aria-label={`${selected ? "Added" : "Add"} ${label}`} onClick={() => addRecommendedSkill(skill.skill_id)}>{selected ? "Added" : "Add"}</Button></div></div>;
          })}</div>
        </section>}

        {recommendedConnections.length > 0 && <section className="rounded-xl border border-brand/30 bg-brand-subtle/20 p-4" aria-label="Recommended connected systems">
          <h3 className="font-semibold text-fg">Recommended connected systems</h3>
          <p className="mt-1 text-xs leading-relaxed text-fg-muted">Suggested from registered connections and built-in services for your requirements. Add a system to this draft, then choose credentials when starting a session.</p>
          <div className="mt-3 space-y-2">{recommendedConnections.map(({ connection_id, reason, entry }) => {
            const selected = form.mcpServers.some((server) => sameMcpUrl(server.url, entry.url));
            return <div key={connection_id} className="rounded-lg border border-border bg-bg p-3">
              <div className="flex items-start justify-between gap-3">
                <div><p className="text-sm font-medium text-fg">{entry.name}</p><p className="mt-1 text-xs leading-relaxed text-fg-muted">{reason}</p></div>
                <Button type="button" size="sm" variant="outline" disabled={selected} aria-label={`${selected ? "Added" : "Add"} ${entry.name}`} onClick={() => onAddMcp(entry)}>{selected ? "Added" : "Add"}</Button>
              </div>
            </div>;
          })}</div>
        </section>}

        {builderSummary && recommendedConnections.length === 0 && <section className="rounded-xl border border-border bg-bg p-4" aria-label="Explore connected systems">
          <h3 className="font-semibold text-fg">Explore connected systems</h3>
          <p className="mt-1 text-xs leading-relaxed text-fg-muted">Ask OMA has not suggested a system for this requirement. You can still browse and search systems yourself.</p>
          <Button type="button" size="sm" variant="outline" className="mt-3" onClick={onOpenMcpPicker}>Browse systems</Button>
        </section>}

        <section className="rounded-xl border border-border bg-bg p-4">
          <div className="flex items-center justify-between gap-2"><h3 className="font-semibold text-fg">Agent configuration draft</h3></div>
          <p className="mt-1 text-xs text-fg-subtle">This is editable. Ask OMA updates its suggestions as the conversation progresses; your direct edits are preserved.</p>
          <label className="mt-4 block text-xs font-medium text-fg-muted">Agent name<input ref={draftNameInput} value={form.name} onChange={(event) => editDraftField("name", event.target.value)} className={`${inputCls} mt-1`} placeholder="Business assistant" /></label>
          <label className="mt-3 block text-xs font-medium text-fg-muted">Who it helps<input value={form.description} onChange={(event) => editDraftField("description", event.target.value)} className={`${inputCls} mt-1`} placeholder="Business users" /></label>
          <label className="mt-3 block text-xs font-medium text-fg-muted">Business instructions<textarea value={form.system} onChange={(event) => editDraftField("system", event.target.value)} aria-label="Business instructions" rows={4} className={`${inputCls} mt-1 resize-y leading-relaxed`} placeholder="The Agent's current operating instructions will appear here." /></label>
          <label className="mt-3 block text-xs font-medium text-fg-muted">Response format<textarea value={form.outputFormat} onChange={(event) => editDraftField("outputFormat", event.target.value)} aria-label="Output format" rows={2} className={`${inputCls} mt-1 resize-y leading-relaxed`} placeholder="Optional response structure" /></label>
          <div className="mt-4 border-t border-border pt-3 text-xs text-fg-muted"><div className="flex justify-between"><span>Skills</span><span>{selectedSkillCount || "None"}</span></div>{selectedSkills.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{selectedSkills.map((skill) => <span key={skill.id} className={`rounded-full px-2 py-1 ${skill.unavailable ? "bg-warning-subtle text-warning" : "bg-brand-subtle text-brand"}`}>{skill.label}</span>)}</div>}<div className="mt-2 flex justify-between"><span>Connected systems</span><span>{connectedSystemCount || "None"}</span></div>{form.mcpServers.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{form.mcpServers.map((server, index) => <span key={`${server.name}-${server.url}`} className="inline-flex items-center gap-1 rounded-full bg-bg-surface px-2 py-1 text-xs text-fg-muted"><span>{server.name || "Connected system"}</span><button type="button" aria-label={`Remove connected system ${server.name || index + 1}`} className="text-fg-subtle hover:text-danger" onClick={() => onRemoveMcp(index)}>×</button></span>)}</div>}<div className="mt-2 flex justify-between"><span>Action approval</span><span>{requiresApproval ? "Required" : "Not required"}</span></div><div className="mt-3 flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" onClick={onOpenCapabilities}>Capabilities</Button><Button type="button" variant="outline" size="sm" onClick={onOpenMcpPicker}>Connections</Button></div></div>
        </section>

        {!publication && <BuilderComposition
          coordinatorName={form.name}
          coordinatorId={editAgentId}
          agents={allAgents}
          suggestions={builderSummary?.agent_recommendations ?? []}
          value={form.callableHandoffs ?? []}
          existingRoster={form.callableHandoffs === undefined ? baseline?.callableAgents : undefined}
          onChange={(callableHandoffs) => setForm((current) => ({ ...current, callableHandoffs }))}
          inputClass={inputCls}
        />}
        {isEdit && <section className="rounded-xl border border-border bg-bg p-4"><h3 className="font-semibold text-fg">Changes from current version</h3>{changedFields.length > 0 ? <div className="mt-2 flex flex-wrap gap-1.5">{changedFields.map((field) => <span key={field} className="rounded-full bg-brand-subtle px-2 py-1 text-xs text-brand">{field}</span>)}</div> : <p className="mt-2 text-sm text-fg-muted">No configuration changes yet. Discuss the change on the left or edit this draft.</p>}</section>}
        {packageDraftId && !publication && <section className="rounded-xl border border-info/30 bg-info-subtle/30 p-4 text-sm"><p className="font-medium text-fg">Agent Package draft is ready</p><p className="mt-1 text-fg-muted">Review this live configuration, then publish the exact immutable Package from the footer.</p></section>}
        {publication && <section className="rounded-xl border border-success/30 bg-success-subtle/30 p-4 text-sm">
            <h4 className="font-medium text-fg">Agent published</h4>
            <p className="mt-1 text-fg-muted">Your Agent is ready. Start a normal Session to choose its Environment, credential Vaults, files, and other resources before testing real work.</p>
            <div className="mt-3 flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={() => onOpenPublishedAgent(publication.agentId)}>Open Agent</Button>{publication.hasComposition
              ? <Button type="button" onClick={() => onTryComposition(publication.agentId, publication.version)}>Try composition · v{publication.version}</Button>
              : <Button type="button" onClick={() => onOpenNewSession(publication.agentId)}>New session</Button>}</div>
          </section>}
      </aside>
    </div>
  );
}

function SummaryList({ title, values, warning = false }: { title: string; values: string[]; warning?: boolean }) {
  return <div className="mt-3"><p className={`text-xs font-medium ${warning ? "text-warning" : "text-fg-muted"}`}>{title}</p><ul className="mt-1 space-y-1 text-xs text-fg-muted">{values.map((value) => <li key={value}>• {value}</li>)}</ul></div>;
}

/** Same PromptInput attachment affordances as Session Detail, scoped to one requirement file. */
function BuilderAttachmentChips() {
  const attachments = usePromptInputAttachments();
  if (attachments.files.length === 0) return null;
  return <PromptInputHeader className="gap-1.5 px-3 pt-2 pb-0">
    {attachments.files.map((file) => <span key={file.id} className="inline-flex max-w-[16rem] items-center gap-1 rounded bg-bg-surface px-2 py-0.5 text-xs text-fg-muted">
      <span className="truncate">{file.filename || "requirement document"}</span>
      <button type="button" className="ml-0.5 shrink-0 text-fg-subtle hover:text-fg" onClick={() => attachments.remove(file.id)} aria-label={`Remove ${file.filename || "requirement document"}`}>×</button>
    </span>)}
  </PromptInputHeader>;
}

function BuilderAttachButton({ disabled }: { disabled: boolean }) {
  const attachments = usePromptInputAttachments();
  return <PromptInputButton type="button" aria-label="Add requirement document" title="Attach requirement document" disabled={disabled} onClick={() => attachments.openFileDialog()}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
  </PromptInputButton>;
}

interface BasicTabProps {
  form: FormState;
  setForm: FormSetter;
  createError: string;
  inputCls: string;
  modelCards: ModelCard[];
  runtimes: AgentFormDialogProps["runtimes"];
  selectedCardId: string;
  harness: HarnessManifest;
  selectableHarnesses: HarnessManifest[];
}

function BasicTab({
  form,
  setForm,
  createError,
  inputCls,
  modelCards,
  runtimes,
  selectedCardId,
  harness,
  selectableHarnesses,
}: BasicTabProps) {
  return (
    <div className="space-y-3">
      {createError && (
        <div className="text-sm text-danger bg-danger-subtle border border-danger/30 rounded-lg px-3 py-2">
          {createError}
        </div>
      )}
      <div>
        <label className="text-sm text-fg-muted block mb-1">Harness</label>
        <Select
          value={form.harness}
          onValueChange={(value) => {
            const nextHarness = value;
            if (nextHarness === "acp-proxy") {
              const firstRuntime = runtimes.find((runtime) => runtime.status === "online");
              const firstAgent = firstRuntime?.agents?.[0]?.id ?? "claude-agent-acp";
              setForm({
                ...form,
                harness: nextHarness,
                runtimeId: firstRuntime?.id ?? "",
                acpAgentId: firstAgent,
                localSkillBlocklist: [],
              });
              return;
            }
            const next = {
              ...form,
              harness: nextHarness,
              runtimeId: "",
              localSkillBlocklist: [],
            };
            setForm(nextHarness === "deepagents" ? applyDeepAgentsToolPreset(next) : next);
          }}
          placeholder="Select a harness..."
        >
          {selectableHarnesses.map((manifest) => (
            <SelectOption key={manifest.id} value={manifest.id}>
              {manifest.display_name}
            </SelectOption>
          ))}
        </Select>
        <div className="mt-2 rounded-md border border-border bg-bg-surface px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-fg">{harness.display_name}</span>
            <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs ${harnessStatusClass(harness.status)}`}>
              {harness.status}
            </span>
            <span className="text-xs text-fg-subtle">{harness.provider}</span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-fg-subtle">{harness.description}</p>
        </div>
      </div>
      <div>
        <label htmlFor="agent-name" className="text-sm text-fg-muted block mb-1">
          Name *
        </label>
        <input
          id="agent-name"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          className={inputCls}
          placeholder="Coding Assistant"
        />
      </div>
      {/* Model picker — see comments at the original call site. */}
      {form.harness !== "acp-proxy" &&
        (modelCards.length === 0 ? (
          <p className="text-xs text-fg-subtle bg-bg-surface px-3 py-2 rounded-lg">
            No model cards configured. Cloud agents need at least one card to provide LLM
            credentials.{" "}
            <a href="/model-cards" className="underline hover:text-fg-muted">
              Add one
            </a>
            .
          </p>
        ) : (
          <div>
            <label className="text-sm text-fg-muted block mb-1">Model</label>
            <Combobox<ModelCard>
              value={selectedCardId}
              onValueChange={(v, item) => {
                setForm({ ...form, modelCardId: v, model: item?.model_id ?? v });
              }}
              endpoint="/v1/model_cards"
              getValue={(mc) => mc.id}
              getLabel={(mc) => (
                <span>
                  {mc.is_default ? "★ " : ""}
                  {mc.model_id}
                  {mc.model !== mc.model_id && (
                    <span className="text-fg-subtle text-[12px]"> ({mc.model})</span>
                  )}
                </span>
              )}
              getTextLabel={(mc) =>
                `${mc.is_default ? "★ " : ""}${mc.model_id}${
                  mc.model !== mc.model_id ? ` (${mc.model})` : ""
                }`
              }
              placeholder={
                !selectedCardId && form.model
                  ? `⚠ ${form.model} — no matching card, pick one`
                  : "Select a model card..."
              }
            />
          </div>
        ))}
      {form.harness === "acp-proxy" && (
        <p className="text-xs text-fg-subtle bg-bg-surface px-3 py-2 rounded-lg">
          Model is determined by the ACP child on the runtime ({form.acpAgentId || "—"}) — it
          uses its own LLM credentials.
        </p>
      )}
      <div>
        <label htmlFor="agent-description" className="text-sm text-fg-muted block mb-1">
          Description
        </label>
        <input
          id="agent-description"
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
          className={inputCls}
          placeholder="A coding assistant that writes clean code..."
        />
      </div>
      <div>
        <label htmlFor="agent-system" className="text-sm text-fg-muted block mb-1">
          System Prompt
        </label>
        <textarea
          id="agent-system"
          value={form.system}
          onChange={(e) => setForm({ ...form, system: e.target.value })}
          rows={5}
          className={`${inputCls} resize-none font-mono text-xs leading-relaxed`}
          placeholder="You are a helpful assistant..."
        />
      </div>
      {/* Local Runtime — bind agent's loop to a user-registered machine
          instead of OMA's cloud SessionDO. The "no runtime" option is the
          default cloud agent. */}
      {form.harness === "acp-proxy" && (
      <div>
        <label className="text-sm text-fg-muted block mb-1">
          Local Runtime
          <span className="ml-1 text-xs text-fg-subtle">(optional)</span>
        </label>
        {runtimes.length === 0 ? (
          <p className="text-xs text-fg-subtle bg-bg-surface px-3 py-2 rounded-lg">
            No runtimes registered.{" "}
            <a href="/runtimes" className="underline hover:text-fg-muted">
              Connect a machine
            </a>{" "}
            to delegate this agent's loop to your own Claude Code (or other ACP) child.
          </p>
        ) : (
          <>
            <Select
              value={form.runtimeId || "__cloud__"}
              onValueChange={(v) => {
                const rid = v === "__cloud__" ? "" : v;
                // Auto-pick the first detected ACP agent on the chosen runtime —
                // user doesn't have to know what strings the daemon emits.
                const first = runtimes.find((r) => r.id === rid)?.agents?.[0]?.id;
                setForm({
                  ...form,
                  runtimeId: rid,
                  acpAgentId: rid && first ? first : form.acpAgentId,
                });
              }}
              placeholder="— Cloud (run on OMA) —"
            >
              <SelectOption value="__cloud__">— Cloud (run on OMA) —</SelectOption>
              {runtimes.map((r) => (
                <SelectOption key={r.id} value={r.id} disabled={r.status !== "online"}>
                  {r.hostname} ({r.status}
                  {r.status === "online" && r.agents.length
                    ? ` · ${r.agents.length} agents`
                    : ""}
                  )
                </SelectOption>
              ))}
            </Select>
            {form.runtimeId && (
              <AcpAgentPicker form={form} setForm={setForm} runtimes={runtimes} />
            )}
          </>
        )}
      </div>
      )}
    </div>
  );
}

function AcpAgentPicker({
  form,
  setForm,
  runtimes,
}: {
  form: FormState;
  setForm: FormSetter;
  runtimes: AgentFormDialogProps["runtimes"];
}) {
  const detectedAgents = runtimes.find((r) => r.id === form.runtimeId)?.agents ?? [];
  // OMA promotes 4 agents as "first class" in the UI (overlay's
  // `featured` flag). Featured-detected render on top so the common
  // case is one click. Anything not detected by the daemon is
  // intentionally hidden — users must install via cli first.
  const featuredIds = new Set(KNOWN_ACP_AGENTS.filter((e) => e.featured).map((e) => e.id));
  const featuredDetected = detectedAgents.filter((a) => featuredIds.has(a.id));
  const otherDetected = detectedAgents.filter((a) => !featuredIds.has(a.id));

  // Canonicalize first: form.acpAgentId may be a legacy alias on stale
  // rows ("claude-code-acp"), but the daemon emits local_skills under the
  // canonical key ("claude-agent-acp"). Without resolving here the
  // blocklist would silently show empty even though skills exist.
  const canonicalId = resolveKnownAgent(form.acpAgentId)?.id ?? form.acpAgentId;
  const localSkills =
    runtimes.find((r) => r.id === form.runtimeId)?.local_skills?.[canonicalId] ?? [];

  return (
    <div className="mt-2">
      <label className="text-xs text-fg-subtle block mb-1">ACP agent on this machine</label>
      <Select
        value={form.acpAgentId}
        onValueChange={(v) =>
          setForm({ ...form, acpAgentId: v, localSkillBlocklist: [] })
        }
      >
        {featuredDetected.length > 0 && (
          <SelectGroup>
            <SelectGroupLabel>★ Featured</SelectGroupLabel>
            {featuredDetected.map((a) => (
              <SelectOption key={a.id} value={a.id}>
                {a.id}
              </SelectOption>
            ))}
          </SelectGroup>
        )}
        {otherDetected.length > 0 && (
          <SelectGroup>
            <SelectGroupLabel>Other detected on this runtime</SelectGroupLabel>
            {otherDetected.map((a) => (
              <SelectOption key={a.id} value={a.id}>
                {a.id}
              </SelectOption>
            ))}
          </SelectGroup>
        )}
      </Select>
      <p className="text-xs text-fg-subtle mt-1">
        Each turn spawns this ACP child on the runtime. Model + skills come from the
        daemon-fetched bundle.
      </p>

      {/* Local-skill blocklist — multi-select fed by what the daemon
          reported in hello.local_skills[acpAgentId]. */}
      {localSkills.length > 0 && (
        <LocalSkillBlocklist form={form} setForm={setForm} localSkills={localSkills} />
      )}
    </div>
  );
}

function LocalSkillBlocklist({
  form,
  setForm,
  localSkills,
}: {
  form: FormState;
  setForm: FormSetter;
  localSkills: Array<{
    id: string;
    name?: string;
    description?: string;
    source?: string;
    source_label?: string;
  }>;
}) {
  const allowed = new Set(localSkills.map((s) => s.id));
  for (const id of form.localSkillBlocklist) allowed.delete(id);
  return (
    <div className="mt-3 border border-border rounded-md p-2.5 bg-bg-surface">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-xs text-fg-muted">
          Local skills ({allowed.size}/{localSkills.length} visible)
        </span>
        <button
          type="button"
          onClick={() => setForm({ ...form, localSkillBlocklist: [] })}
          className="inline-flex items-center min-h-11 sm:min-h-0 px-1 text-[10px] text-fg-subtle hover:text-fg underline"
        >
          reset
        </button>
      </div>
      <div className="space-y-0.5 max-h-40 overflow-y-auto">
        {localSkills.map((s) => {
          const blocked = form.localSkillBlocklist.includes(s.id);
          return (
            <label
              key={s.id}
              className="flex items-start gap-2 text-xs cursor-pointer hover:bg-bg rounded px-1.5 py-0.5"
            >
              <input
                type="checkbox"
                checked={!blocked}
                onChange={(e) => {
                  const next = new Set(form.localSkillBlocklist);
                  if (e.target.checked) next.delete(s.id);
                  else next.add(s.id);
                  setForm({ ...form, localSkillBlocklist: [...next] });
                }}
                className="mt-0.5 accent-brand"
              />
              <span className="font-mono text-fg flex-shrink-0">{s.id}</span>
              <span className="text-fg-subtle">
                ({s.source ?? "global"}
                {s.source_label ? `:${s.source_label}` : ""})
              </span>
              {s.name && s.name !== s.id && (
                <span className="text-fg-muted truncate">— {s.name}</span>
              )}
            </label>
          );
        })}
      </div>
      <p className="text-[10px] text-fg-subtle mt-1.5">
        Unchecked = hidden from the ACP child (daemon won't symlink the dir into the spawn
        cwd).
      </p>
    </div>
  );
}

function ToolsTab({
  form,
  setForm,
  createError,
  harness,
}: {
  form: FormState;
  setForm: FormSetter;
  createError: string;
  harness: HarnessManifest;
}) {
  const harnessTools = harness.tools ?? [];
  const harnessToolSelections = form.harnessConfig[harness.id]?.tools ?? {};
  const supportedOmaTools = new Set(harness.compatibility?.supported_oma_tools ??
    (harness.id === "deepagents" ? DEEPAGENTS_OMA_TOOLS : []));
  const notificationAlwaysAllow = form.toolOverrides.send_notification === "always_allow";

  const setHarnessTool = (key: string, enabled: boolean) => {
    setForm({
      ...form,
      harnessConfig: {
        ...form.harnessConfig,
        [harness.id]: {
          ...form.harnessConfig[harness.id],
          tools: {
            ...harnessToolSelections,
            [key]: enabled,
          },
        },
      },
    });
  };

  return (
    <div className="space-y-5">
      {createError && (
        <div className="text-sm text-danger bg-danger-subtle border border-danger/30 rounded-lg px-3 py-2">
          {createError}
        </div>
      )}

      {harnessTools.length > 0 && (
        <section className="rounded-lg border border-info/30 bg-info-subtle/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-fg">
                {harness.display_name} native capabilities
              </h3>
              <p className="mt-0.5 text-xs text-fg-subtle">
                Only DeepAgents-owned behaviors are configured here. OMA tools, Skills,
                sandbox access, and asset materialization remain platform capabilities.
              </p>
            </div>
            <span className="rounded-full bg-info-subtle px-2 py-0.5 font-mono text-[11px] text-info">
              {harness.version}
            </span>
          </div>
          <div className="mt-3 grid gap-2">
            {harnessTools.map((tool) => {
              const enabled = harnessToolSelections[tool.key] ?? tool.default_enabled;
              return (
                <label
                  key={tool.key}
                  className="flex items-start gap-3 rounded-md border border-border/70 bg-bg px-3 py-2"
                >
                  <input
                    type="checkbox"
                    checked={enabled}
                    disabled={!tool.configurable}
                    onChange={(event) => setHarnessTool(tool.key, event.target.checked)}
                    className="mt-1 accent-brand"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-fg">{tool.label}</span>
                      <span className="rounded-full bg-bg-surface px-1.5 py-0.5 text-[10px] text-fg-muted">
                        {tool.kind}
                      </span>
                      {!tool.configurable && (
                        <span className="text-[10px] text-fg-subtle">automatic</span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-xs text-fg-subtle">
                      {tool.description}
                    </span>
                    {tool.requires?.length ? (
                      <span className="mt-1 block text-[10px] text-fg-subtle">
                        Requires: {tool.requires.join(", ")}
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </div>
        </section>
      )}

      <p className="text-xs text-fg-subtle leading-relaxed">
        Built-in toolset (AMA <span className="font-mono">agent_toolset_20260401</span>).
        Multi-agent delegation lives in its own tab and is a separate AMA field{" "}
        <span className="font-mono">multiagent</span> — not part of this toolset. External MCP
        tools live in the MCP Servers tab.
      </p>

      <div className="rounded-md border border-border bg-bg-surface px-3 py-3">
        <div className="text-sm font-medium text-fg mb-1">Default policy</div>
        <p className="text-xs text-fg-subtle mb-3">
          Applies to every tool below that's set to{" "}
          <span className="font-mono">default</span>.
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.toolDefaultEnabled}
              disabled={harness.id === "deepagents"}
              onChange={(e) => setForm({ ...form, toolDefaultEnabled: e.target.checked })}
              className="accent-brand"
            />
            Enable tools
          </label>
          {harness.id === "deepagents" && (
            <span className="text-xs text-info">
              DeepAgents uses the individual tool settings below.
            </span>
          )}
          <div className="flex items-center gap-2 text-sm">
            <span className="text-fg-muted">Permission:</span>
            <select
              value={form.toolDefaultPermission}
              disabled={!form.toolDefaultEnabled}
              onChange={(e) =>
                setForm({
                  ...form,
                  toolDefaultPermission: e.target.value as "always_allow" | "always_ask",
                })
              }
              className="border border-border rounded-md px-2 py-1 text-sm bg-bg text-fg outline-none focus:border-brand disabled:opacity-40"
            >
              <option value="always_allow">always_allow</option>
              <option value="always_ask" disabled={harness.id === "deepagents"}>always_ask</option>
            </select>
          </div>
        </div>
      </div>

      <div>
        <label className="text-sm font-medium text-fg block mb-2">OMA backend tool overrides</label>
        <p className="text-xs text-fg-subtle mb-3">
          Each row's effective state is shown in the dropdown. Tools unavailable for this
          harness are dimmed. Pick{" "}
          <span className="font-mono">default</span> to inherit the policy above; pick a
          specific value to override. <span className="font-mono">always_ask</span> emits a{" "}
          <span className="font-mono">user.tool_confirmation</span> event the client must
          approve before each call.
        </p>
        <div className="border border-border rounded-md divide-y divide-border">
          {BUILTIN_TOOLS.map((bt) => {
            const harnessUnsupported =
              (harness.id === "deepagents" && !supportedOmaTools.has(bt.name))
              || (bt.name === "decide" && harness.id !== "default");
            const deepAgentsArtifact = harness.id === "deepagents" && bt.name === "declare_artifact";
            const current = form.toolOverrides[bt.name] ?? "default";
            const optIn = bt.name === "browser" || bt.name === "send_notification";
            const optInEnabled = current !== "disabled" && current !== "default";
            const effectiveLabel = !form.toolDefaultEnabled
              ? "disabled"
              : bt.name === "send_notification"
                ? "always_ask"
                : form.toolDefaultPermission;
            const isOff =
              current === "disabled" || (current === "default" && !form.toolDefaultEnabled);
            return (
              <div
                key={bt.name}
                className={`flex items-center justify-between px-3 py-2 gap-3 ${
                  isOff || harnessUnsupported ? "opacity-50" : ""
                }`}
              >
                <div className="min-w-0">
                  <div className="text-sm font-mono text-fg">{bt.label}</div>
                  <div className="text-xs text-fg-subtle truncate">{bt.description}</div>
                </div>
                {optIn ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <label className="flex items-center gap-1.5 text-xs text-fg">
                      <input
                        type="checkbox"
                        aria-label={`Enable ${bt.name}`}
                        checked={optInEnabled}
                        disabled={harnessUnsupported}
                        onChange={(e) => {
                          const next = { ...form.toolOverrides };
                          if (e.target.checked) next[bt.name] = bt.name === "send_notification" ? "always_ask" : "always_allow";
                          else next[bt.name] = "disabled";
                          setForm({ ...form, toolOverrides: next });
                        }}
                      />
                      Enable
                    </label>
                    <select
                      aria-label={`${bt.name} permission`}
                      value={current === "always_ask" ? "always_ask" : "always_allow"}
                      disabled={harnessUnsupported || !optInEnabled}
                      onChange={(e) => setForm({
                        ...form,
                        toolOverrides: { ...form.toolOverrides, [bt.name]: e.target.value as ToolOverride },
                      })}
                      className="border border-border rounded-md px-2 py-1 min-h-11 sm:min-h-0 text-xs bg-bg text-fg outline-none focus:border-brand disabled:opacity-40"
                    >
                      <option value="always_allow">always_allow</option>
                      <option value="always_ask">always_ask</option>
                    </select>
                  </div>
                ) : (
                  <select
                    aria-label={`${bt.name} policy`}
                    value={current}
                    disabled={harnessUnsupported}
                    onChange={(e) => {
                      const v = e.target.value as ToolOverride;
                      const next = { ...form.toolOverrides };
                      if (v === "default") delete next[bt.name];
                      else next[bt.name] = v;
                      setForm({ ...form, toolOverrides: next });
                    }}
                    className="border border-border rounded-md px-2 py-1 min-h-11 sm:min-h-0 text-xs bg-bg text-fg outline-none focus:border-brand shrink-0"
                  >
                    {(!deepAgentsArtifact || current === "default") && <option value="default">default ({effectiveLabel})</option>}
                    <option value="always_allow">always_allow</option>
                    <option value="always_ask" disabled={harness.id === "deepagents"}>always_ask</option>
                    <option value="disabled">disabled</option>
                  </select>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {notificationAlwaysAllow && (
        <section className="space-y-2 rounded-lg border border-warning/30 bg-warning-subtle/30 p-3" aria-label="Notification email policy">
          <label className="block text-sm font-medium text-fg">
            Approved email domains
            <input
              aria-label="Approved notification email domains"
              className="input mt-1"
              value={form.notificationAllowedEmailDomains.join(", ")}
              onChange={(event) => setForm({
                ...form,
                notificationAllowedEmailDomains: event.target.value.split(",")
                  .map((domain) => domain.trim().toLowerCase().replace(/^@/, ""))
                  .filter(Boolean),
              })}
              placeholder="company.com, example.org"
            />
          </label>
          <p className="text-xs text-fg-subtle">
            With always_allow, email may send only to these domains. Leave this empty to block automatic email sending.
          </p>
        </section>
      )}

      <section className="space-y-3 rounded-lg border border-border bg-bg-surface/30 p-3" aria-label="Custom tools">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-fg">Custom tools</h3>
            <p className="mt-1 max-w-2xl text-xs text-fg-subtle">
              Define the information the Agent sends when it requests a business action. The Session
              pauses until an operator responds or an external system returns a result.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setForm({
              ...form,
              customTools: [...form.customTools, {
                name: "",
                description: "",
                inputSchema: JSON.stringify({ type: "object", properties: {}, required: [] }, null, 2),
                interactionRenderer: "",
              }],
            })}
          >
            Add custom tool
          </Button>
        </div>

        {form.customTools.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-3 py-4 text-xs text-fg-subtle">
            No custom tools. Use one when the Agent needs an external business decision or a
            structured result from an operator or integrated application.
          </p>
        ) : form.customTools.map((tool, index) => (
          <div key={`${tool.name}-${index}`} className="space-y-3 rounded-md border border-border bg-bg p-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-fg-muted">Custom tool {index + 1}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-danger hover:text-danger"
                onClick={() => setForm({ ...form, customTools: form.customTools.filter((_, itemIndex) => itemIndex !== index) })}
              >
                Remove
              </Button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-2 text-xs text-fg-muted">
                Name
                <Input
                  className="font-mono"
                  value={tool.name}
                  placeholder="request_credit_hold_approval"
                  onChange={(event) => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item) })}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-2 text-xs text-fg-muted">
                Description
                <Input
                  value={tool.description}
                  placeholder="Request an operator decision before placing a credit hold"
                  onChange={(event) => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, description: event.target.value } : item) })}
                />
              </label>
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-semibold text-fg">Details sent with the request</h4>
                  <p className="mt-1 text-xs text-fg-muted">Each field is one piece of information the Agent sends to the operator or callback when it calls this tool. Mark it Required if every request needs it.</p>
                  <p className="mt-1 text-xs text-fg-muted">For example, a credit hold request could include <code>customer_id</code> (Text), <code>amount</code> (Number), and <code>reason</code> (Text).</p>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => setForm({
                  ...form,
                  customTools: form.customTools.map((item, itemIndex) => itemIndex === index
                    ? { ...item, inputSchema: updateCustomToolFields(item.inputSchema, (fields) => [...fields, { name: `field_${fields.length + 1}`, type: "string", description: "", required: false, options: "" }]) }
                    : item),
                })}>Add request field</Button>
              </div>
              {customToolFields(tool.inputSchema).length === 0 ? (
                <p className="rounded-md border border-dashed border-border px-3 py-3 text-xs text-fg-subtle">No request fields yet. Add one if the operator or callback needs information from the Agent. Otherwise, the Agent can call this tool without arguments.</p>
              ) : <div className="space-y-2">
                {customToolFields(tool.inputSchema).map((field, fieldIndex) => (
                  <div key={`${field.name}-${fieldIndex}`} className="grid gap-2 rounded-md border border-border bg-bg-surface/40 p-2 sm:grid-cols-[1fr_1fr_1fr_auto_auto] sm:items-end">
                    <label className="flex min-w-0 flex-col gap-2 text-[11px] text-fg-muted">Field name<Input className="font-mono" value={field.name} placeholder="customer_id" onChange={(event) => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, inputSchema: updateCustomToolFields(item.inputSchema, (fields) => fields.map((value, i) => i === fieldIndex ? { ...value, name: event.target.value.replace(/[^a-zA-Z0-9_-]/g, "_") } : value)) } : item) })} /></label>
                    <label className="flex min-w-0 flex-col gap-2 text-[11px] text-fg-muted">Type<select className="h-8 w-full min-w-0 rounded-lg border border-border bg-bg px-2.5 text-sm text-fg outline-none focus:border-brand" value={field.type} onChange={(event) => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, inputSchema: updateCustomToolFields(item.inputSchema, (fields) => fields.map((value, i) => i === fieldIndex ? { ...value, type: event.target.value as CustomToolField["type"] } : value)) } : item) })}><option value="string">Text</option><option value="number">Number</option><option value="integer">Whole number</option><option value="boolean">Yes / no</option><option value="enum">Choose from options</option><option value="object">Object (advanced)</option><option value="array">List (advanced)</option></select></label>
                    <label className="flex min-w-0 flex-col gap-2 text-[11px] text-fg-muted">Description<Input value={field.description} placeholder="e.g. Customer account ID" onChange={(event) => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, inputSchema: updateCustomToolFields(item.inputSchema, (fields) => fields.map((value, i) => i === fieldIndex ? { ...value, description: event.target.value } : value)) } : item) })} /></label>
                    <label className="flex items-center gap-1.5 pb-2 text-[11px] text-fg-muted"><input type="checkbox" checked={field.required} onChange={(event) => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, inputSchema: updateCustomToolFields(item.inputSchema, (fields) => fields.map((value, i) => i === fieldIndex ? { ...value, required: event.target.checked } : value)) } : item) })} />Required</label>
                    <Button type="button" size="sm" variant="ghost" className="text-danger" aria-label={`Remove ${field.name}`} onClick={() => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, inputSchema: updateCustomToolFields(item.inputSchema, (fields) => fields.filter((_, i) => i !== fieldIndex)) } : item) })}>Remove</Button>
                    {field.type === "enum" && <label className="flex min-w-0 flex-col gap-2 text-[11px] text-fg-muted sm:col-span-3">Options, comma separated<Input value={field.options} placeholder="approve, reject, needs_review" onChange={(event) => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, inputSchema: updateCustomToolFields(item.inputSchema, (fields) => fields.map((value, i) => i === fieldIndex ? { ...value, options: event.target.value } : value)) } : item) })} /></label>}
                  </div>
                ))}
              </div>}
              <details className="rounded-md border border-border px-3 py-2">
                <summary className="cursor-pointer text-xs font-medium text-fg-muted">Advanced: JSON Schema and operator form adapter</summary>
                <label className="mt-3 block text-xs text-fg-muted">Input JSON Schema<textarea className="mt-1 min-h-36 w-full rounded-md border border-border bg-bg p-2 font-mono text-xs leading-relaxed outline-none focus:border-brand" value={tool.inputSchema} spellCheck={false} onChange={(event) => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, inputSchema: event.target.value } : item) })} /></label>
                <label className="mt-3 block text-xs text-fg-muted">Operator form adapter (optional JSON)<textarea className="mt-1 min-h-28 w-full rounded-md border border-border bg-bg p-2 font-mono text-xs leading-relaxed outline-none focus:border-brand" value={tool.interactionRenderer} spellCheck={false} placeholder='{"interaction":{"renderer":{"id":"com.json-render.ui","version":"1.0.0","mode":"form","payload":{}}}}' onChange={(event) => setForm({ ...form, customTools: form.customTools.map((item, itemIndex) => itemIndex === index ? { ...item, interactionRenderer: event.target.value } : item) })} /><span className="mt-1 block text-[11px] text-fg-subtle">For clients with the matching adapter. The standard result form remains available as a fallback.</span></label>
              </details>
            </div>
            <div className="rounded-md border border-brand/30 bg-brand-subtle/30 px-3 py-2 text-xs leading-5 text-fg-muted">
              <strong className="text-fg">External callback:</strong> the Session pauses and emits <code>session.requires_action</code>. Subscribe to that OMA webhook event, then submit <code>user.custom_tool_result</code> with this tool call&apos;s ID to resume the Session. Configure the webhook subscription and callback authentication outside this Agent form; this tool does not send an HTTP request itself.
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}

function filterSelectableSkills(
  search: string,
  customSkills: AgentFormDialogProps["customSkills"],
  bindings: SkillEntry[],
) {
  const selectedIds = new Set(bindings.filter(isCustomSkillBinding).map((skill) => skill.skill_id));
  const query = search.trim().toLowerCase();
  const matches = (...fields: Array<string | null | undefined>) =>
    fields.some((field) => field?.toLowerCase().includes(query));

  return {
    documentSkills: ANTHROPIC_SKILLS.filter((skill) => matches(skill.label, skill.id)),
    custom: customSkills.filter((skill) =>
      !isMirroredAnthropicDocumentSkill(skill) && (!skill.retired || selectedIds.has(skill.id))
      && matches(skill.name, skill.description, skill.id),
    ),
  };
}

function BusinessCapabilitiesDialog({
  open,
  onClose,
  form,
  setForm,
  customSkills,
  toggleAnthropicSkill,
}: {
  open: boolean;
  onClose: () => void;
  form: FormState;
  setForm: FormSetter;
  customSkills: AgentFormDialogProps["customSkills"];
  toggleAnthropicSkill: (id: string) => void;
}) {
  const [skillSearch, setSkillSearch] = useState("");
  const { documentSkills, custom } = filterSelectableSkills(skillSearch, customSkills, form.skills);
  const documentOptions = documentSkills.map((skill) => ({
    ...skill,
    selected: form.skills.some((item) => item.type === "anthropic" && (item.skill_id === skill.id || item.skill_id === `builtin_${skill.id}`)),
  }));
  const close = () => {
    setSkillSearch("");
    onClose();
  };

  const toggleCustomSkill = (skillId: string) => {
    setForm((current) => {
      const selected = current.skills.some((item) => isCustomSkillBinding(item) && item.skill_id === skillId);
      return {
        ...current,
        skills: selected
          ? current.skills.filter((item) => !(isCustomSkillBinding(item) && item.skill_id === skillId))
          : [...current.skills, { type: "custom", skill_id: skillId, version: customSkills.find((skill) => skill.id === skillId)?.latest_version }],
      };
    });
  };

  return <Modal open={open} onClose={close} title="Choose capabilities" subtitle="Select the knowledge and document skills this Agent can use. Changes apply to this draft only until you publish." maxWidth="max-w-2xl">
    <div className="space-y-5">
      <Input type="search" aria-label="Search capabilities" placeholder="Search capabilities…" value={skillSearch} onChange={(event) => setSkillSearch(event.target.value)} />
      {documentOptions.length > 0 && <section>
        <h3 className="text-sm font-semibold text-fg">Work with documents</h3>
        <p className="mt-1 text-xs text-fg-muted">Enable only the file types this Agent needs to read, analyze, or create.</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {documentOptions.map((skill) => <button key={skill.id} type="button" onClick={() => toggleAnthropicSkill(skill.id)} className={`flex items-center gap-3 rounded-lg border px-3 py-3 text-left text-sm transition-colors ${skill.selected ? "border-info/40 bg-info-subtle text-fg" : "border-border hover:border-border-strong"}`}>
            <span className={`flex size-5 shrink-0 items-center justify-center rounded border text-xs ${skill.selected ? "border-info bg-info text-white" : "border-border-strong text-transparent"}`}>✓</span>
            <span className="font-medium">{skill.label}</span>
          </button>)}
        </div>
      </section>}
      {custom.length > 0 && <section>
        <h3 className="text-sm font-semibold text-fg">Business knowledge</h3>
        <p className="mt-1 text-xs text-fg-muted">Reusable knowledge maintained by your organization.</p>
        <div className="mt-3 space-y-2">
          {custom.map((skill) => {
            const selected = form.skills.some((item) => isCustomSkillBinding(item) && item.skill_id === skill.id);
            const binding = form.skills.find((item) => isCustomSkillBinding(item) && item.skill_id === skill.id);
            return <div key={skill.id} className="space-y-2">
              <button type="button" onClick={() => toggleCustomSkill(skill.id)} className={`flex w-full items-center gap-3 rounded-lg border px-3 py-3 text-left transition-colors ${selected ? "border-info/40 bg-info-subtle text-fg" : "border-border hover:border-border-strong"}`}>
                <span className={`flex size-5 shrink-0 items-center justify-center rounded border text-xs ${selected ? "border-info bg-info text-white" : "border-border-strong text-transparent"}`}>✓</span>
                <span className="min-w-0"><span className="block text-sm font-medium">{skill.name}{skill.retired && <span className="ml-2 text-xs text-warning">Retired</span>}</span><span className="mt-0.5 block text-xs text-fg-muted">{skill.description}</span></span>
              </button>
              {binding && !skill.retired && <div className="ml-8"><SkillVersionSelector skillId={skill.id} skillName={skill.name} version={binding.version} onChange={(version) => setForm((current) => ({ ...current, skills: current.skills.map((item) => isCustomSkillBinding(item) && item.skill_id === skill.id ? { ...item, version } : item) }))} /></div>}
            </div>;
          })}
        </div>
      </section>}
      {documentOptions.length === 0 && custom.length === 0 && (
        <p className="text-sm text-fg-muted" role="status">No matching capabilities.</p>
      )}
      <div className="flex justify-end border-t border-border pt-4"><Button type="button" onClick={close}>Done</Button></div>
    </div>
  </Modal>;
}

function SkillsTab({
  form,
  setForm,
  customSkills,
  toggleAnthropicSkill,
}: {
  form: FormState;
  setForm: FormSetter;
  customSkills: AgentFormDialogProps["customSkills"];
  toggleAnthropicSkill: (id: string) => void;
}) {
  const [skillSearch, setSkillSearch] = useState("");
  const { documentSkills, custom } = filterSelectableSkills(skillSearch, customSkills, form.skills);
  const searching = skillSearch.trim().length > 0;
  const availableCustomSkillIds = new Set(customSkills.map((skill) => skill.id));
  const unavailableCustomSkills = form.skills.filter(
    (skill) => isCustomSkillBinding(skill) && !availableCustomSkillIds.has(skill.skill_id),
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-info/30 bg-info-subtle/30 p-3">
        <div>
          <div className="text-sm font-medium text-fg">Knowledge and expertise</div>
          <p className="mt-1 text-xs text-fg-subtle">Configure the Agent's technical Skill bindings. Business Builder provides a simplified capability chooser.</p>
        </div>
      </div>
      <Input type="search" aria-label="Search skills" placeholder="Search skills…" value={skillSearch} onChange={(event) => setSkillSearch(event.target.value)} />
      {documentSkills.length > 0 && <div>
        <label className="text-sm font-medium text-fg block mb-2">Anthropic Skills</label>
        <div className="grid grid-cols-2 gap-2">
          {documentSkills.map((s) => {
            const active = form.skills.some(
              (sk) => sk.type === "anthropic" && (sk.skill_id === s.id || sk.skill_id === `builtin_${s.id}`),
            );
            return (
              <button
                key={s.id}
                onClick={() => toggleAnthropicSkill(s.id)}
                className={`flex items-center gap-2 px-3 py-2.5 rounded-md border text-sm text-left transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
                  active
                    ? "border-brand bg-brand text-brand-fg"
                    : "border-border hover:border-border-strong"
                }`}
              >
                <span
                  className={`w-4 h-4 rounded border flex items-center justify-center text-xs ${
                    active
                      ? "bg-brand-fg text-brand border-brand-fg"
                      : "border-border-strong"
                  }`}
                >
                  {active && "✓"}
                </span>
                {s.label}
              </button>
            );
          })}
        </div>
      </div>}

      {(!searching || custom.length > 0) && <div>
        <label className="text-sm font-medium text-fg block mb-2">Custom Skills</label>
        {custom.length > 0 ? (
          <div className="space-y-2">
            {custom.map((cs) => {
              const active = form.skills.some(
                (sk) => isCustomSkillBinding(sk) && sk.skill_id === cs.id,
              );
              const binding = form.skills.find((sk) => isCustomSkillBinding(sk) && sk.skill_id === cs.id);
              return (
                <div key={cs.id} className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    if (active) {
                      setForm({ ...form, skills: form.skills.filter((sk) => !(isCustomSkillBinding(sk) && sk.skill_id === cs.id)) });
                    } else {
                      setForm({ ...form, skills: [...form.skills, { type: "custom", skill_id: cs.id, version: cs.latest_version }] });
                    }
                  }}
                  className={`flex items-center gap-2 w-full px-3 py-2.5 rounded-md border text-sm text-left transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)] ${
                    active
                      ? "border-brand bg-brand text-brand-fg"
                      : "border-border hover:border-border-strong"
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded border flex items-center justify-center text-xs shrink-0 ${
                      active
                        ? "bg-brand-fg text-brand border-brand-fg"
                        : "border-border-strong"
                    }`}
                  >
                    {active && "✓"}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium">{cs.name}{cs.retired && <span className="ml-2 text-xs text-warning">Retired</span>}</div>
                    <div
                      className={`text-xs truncate ${
                        active ? "text-brand-fg/70" : "text-fg-subtle"
                      }`}
                    >
                      {cs.description}
                    </div>
                  </div>
                  <span
                    className={`text-xs font-mono shrink-0 ${
                      active ? "text-brand-fg/60" : "text-fg-subtle"
                    }`}
                  >
                    {cs.id}
                  </span>
                </button>
                {binding && !cs.retired && <div className="ml-6"><SkillVersionSelector skillId={cs.id} skillName={cs.name} version={binding.version} onChange={(version) => setForm((current) => ({ ...current, skills: current.skills.map((item) => isCustomSkillBinding(item) && item.skill_id === cs.id ? { ...item, version } : item) }))} /></div>}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-fg-subtle">
            No custom skills registered.{" "}
            <a href="/skills" className="underline hover:text-fg-muted">
              Create one
            </a>
            .
          </p>
        )}
      </div>}

      {documentSkills.length === 0 && custom.length === 0 && (
        <p className="text-sm text-fg-muted" role="status">No matching skills.</p>
      )}

      {unavailableCustomSkills.length > 0 && (
        <div className="rounded-lg border border-warning/30 bg-warning-subtle/30 p-3" role="status">
          <div className="text-sm font-medium text-fg">Unavailable skills</div>
          <p className="mt-1 text-xs text-fg-muted">
            These Skills no longer exist. They will be removed when you save this Agent.
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {unavailableCustomSkills.map((skill) => (
              <span key={skill.skill_id} className="rounded-full bg-warning-subtle px-2 py-1 font-mono text-xs text-warning">
                Unavailable skill · {skill.skill_id}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function McpTab({
  form,
  inputCls,
  onPickFromRegistry,
  addMcp,
  updateMcp,
  replaceMcp,
  removeMcp,
  api,
  registeredConnections,
  registryDrafts,
  setRegistryDrafts,
}: {
  form: FormState;
  inputCls: string;
  onPickFromRegistry: () => void;
  addMcp: () => void;
  updateMcp: (i: number, field: keyof McpEntry, val: McpEntry[keyof McpEntry]) => void;
  replaceMcp: (i: number, server: McpEntry) => void;
  removeMcp: (i: number) => void;
  api: <T>(url: string, opts?: RequestInit) => Promise<T>;
  registeredConnections: RegisteredMcpConnection[];
  registryDrafts: Record<number, McpRegistryDraft>;
  setRegistryDrafts: Dispatch<SetStateAction<Record<number, McpRegistryDraft>>>;
}) {
  const { data: workspaceSelf } = useWorkspaceRole();
  type McpCredentialCandidate = {
    vault_id: string;
    credential_id: string;
    display_name: string;
    auth_type: string;
    mcp_server_url: string | null;
    created_at: string | number | null;
    updated_at: string | number | null;
  };

  type ProbeResult = {
    ok: boolean;
    message?: string;
    tools?: Array<{ name: string; description?: string }>;
    suggested_transport?: "http" | "sse";
    auth?: {
      source: "none" | "direct_token" | "explicit_credential" | "auto_discovery";
      selected_credential?: McpCredentialCandidate;
      candidate_credentials?: McpCredentialCandidate[];
    };
  };

  // Track probe state per MCP server (by index)
  const [probeStates, setProbeStates] = useState<
    Record<number, { loading: boolean; result?: ProbeResult }>
  >({});
  const [credentialStates, setCredentialStates] = useState<
    Record<
      number,
      {
        loading: boolean;
        options: McpCredentialCandidate[];
        selected: string;
        selectedCredential?: McpCredentialCandidate | null;
      }
    >
  >({});
  // Track which MCP server's tools are expanded
  const [expandedTools, setExpandedTools] = useState<Record<number, boolean>>({});
  const [toolNameInputs, setToolNameInputs] = useState<Record<number, string>>({});

  const addManualToolName = (
    i: number,
    server: McpEntry,
    mode: Exclude<McpToolAccessMode, "all">,
  ) => {
    const toolName = (toolNameInputs[i] ?? "").trim();
    if (!toolName) return;
    const updated = mode === "allow"
      ? setMcpAllowedToolSelected(server, toolName, true)
      : setMcpToolSelected(server, mode, toolName, true);
    replaceMcp(i, updated as McpEntry);
    setToolNameInputs((prev) => ({ ...prev, [i]: "" }));
  };

  const candidateKey = (candidate: McpCredentialCandidate) =>
    `${candidate.vault_id}:${candidate.credential_id}`;

  const loadCredentialMatches = async (i: number, url: string) => {
    if (!url) return;
    setCredentialStates((prev) => ({
      ...prev,
      [i]: {
        loading: true,
        options: prev[i]?.options ?? [],
        selected: prev[i]?.selected ?? "auto",
        selectedCredential: prev[i]?.selectedCredential ?? null,
      },
    }));
    try {
      const result = await api<{
        data: McpCredentialCandidate[];
        selected_credential?: McpCredentialCandidate | null;
      }>(`/v1/mcp/credentials/match?url=${encodeURIComponent(url)}`);
      setCredentialStates((prev) => ({
        ...prev,
        [i]: {
          loading: false,
          options: result.data ?? [],
          selected:
            prev[i]?.selected && (result.data ?? []).some((candidate) => candidateKey(candidate) === prev[i].selected)
              ? prev[i].selected
              : "auto",
          selectedCredential: result.selected_credential ?? null,
        },
      }));
    } catch {
      setCredentialStates((prev) => ({
        ...prev,
        [i]: {
          loading: false,
          options: prev[i]?.options ?? [],
          selected: prev[i]?.selected ?? "auto",
          selectedCredential: prev[i]?.selectedCredential ?? null,
        },
      }));
    }
  };

  const probeMcp = async (i: number, url: string) => {
    if (!url) return;
    setProbeStates((prev) => ({ ...prev, [i]: { loading: true } }));
    try {
      const selected = credentialStates[i]?.selected ?? "auto";
      const body: Record<string, string> = { url };
      body.type = form.mcpServers[i]?.type || "http";
      if (selected !== "auto") {
        const [vault_id, credential_id] = selected.split(":");
        if (vault_id && credential_id) {
          body.vault_id = vault_id;
          body.credential_id = credential_id;
        }
      }
      const result = await api<ProbeResult>(
        "/v1/mcp/probe",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      setProbeStates((prev) => ({ ...prev, [i]: { loading: false, result } }));
      if (result.auth?.candidate_credentials) {
        setCredentialStates((prev) => ({
          ...prev,
          [i]: {
            loading: false,
            options: result.auth?.candidate_credentials ?? [],
            selected: prev[i]?.selected ?? "auto",
            selectedCredential: result.auth?.selected_credential ?? null,
          },
        }));
      }
      // Auto-expand tools if found
      if (result.ok && result.tools && result.tools.length > 0) {
        setExpandedTools((prev) => ({ ...prev, [i]: true }));
      }
    } catch (err) {
      setProbeStates((prev) => ({
        ...prev,
        [i]: {
          loading: false,
          result: { ok: false, message: err instanceof Error ? err.message : String(err) },
        },
      }));
    }
  };

  const probeAuthSummary = (result: ProbeResult | undefined) => {
    const auth = result?.auth;
    if (!auth) return null;
    if (auth.source === "none") {
      return "Auth source: none (probing anonymously or no matching Vault credential found)";
    }
    if (!auth.selected_credential) {
      return `Auth source: ${auth.source}`;
    }
    return `Auth source: ${auth.source} via ${auth.selected_credential.display_name} (${auth.selected_credential.vault_id})`;
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between mb-1">
        <label className="text-sm font-medium text-fg">MCP Servers</label>
        <div className="flex items-center gap-3">
          <button
            onClick={onPickFromRegistry}
            className="inline-flex items-center min-h-11 sm:min-h-0 text-xs text-fg-muted hover:text-fg transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
          >
            + Pick known
          </button>
          <button
            onClick={addMcp}
            className="inline-flex items-center min-h-11 sm:min-h-0 text-xs text-fg-muted hover:text-fg transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
          >
            + Custom URL
          </button>
        </div>
      </div>
      {form.mcpServers.map((mcp, i) => {
        const managedPaperless = isManagedPaperlessMcpUrl(mcp.url);
        const registered = registeredConnections.find((entry) => sameMcpUrl(entry.url, mcp.url));
        const canManageRegistration = !registered || workspaceSelf?.role === "admin" || workspaceSelf?.role === "owner"
          || (registered.owner_type === workspaceSelf?.principal.type && registered.owner_id === workspaceSelf?.principal.id);
        const registryDraft = registryDrafts[i] ?? {
          enabled: !!registered,
          visibility: registered?.visibility ?? "workspace",
          description: registered?.description ?? "",
          systems: registered?.systems.join(", ") ?? "",
          data: registered?.data.join(", ") ?? "",
          dirty: false,
        };
        const updateRegistryDraft = (change: Partial<McpRegistryDraft>) =>
          setRegistryDrafts((previous) => ({ ...previous, [i]: { ...registryDraft, ...change, dirty: true } }));
        const probeState = probeStates[i];
        const isExpanded = managedPaperless || expandedTools[i];
        const availableTools = managedPaperless ? PAPERLESS_MCP_TOOLS : probeState?.result?.ok ? probeState.result.tools : undefined;
        const credentialState = credentialStates[i];
        const accessMode = getMcpToolAccessMode(mcp);
        const selectedToolNames = getMcpToolNames(mcp);
        const selectedToolSet = new Set(selectedToolNames);
        const accessSummary = accessMode === "all"
          ? "All discovered tools are available"
          : accessMode === "allow"
            ? `${selectedToolNames.length} tool(s) allowed`
            : `${selectedToolNames.length} tool(s) denied`;
        return (
          <div key={i} className="border border-border rounded-lg p-3 space-y-2">
            <div className="flex gap-2">
              <div className="flex-1">
                <label htmlFor={`mcp-name-${i}`} className="text-xs text-fg-muted block mb-0.5">
                  Name
                </label>
                <input
                  id={`mcp-name-${i}`}
                  value={mcp.name}
                  onChange={(e) => updateMcp(i, "name", e.target.value)}
                  className={inputCls}
                  placeholder="github"
                />
              </div>
              <div className="w-24">
                <label className="text-xs text-fg-muted block mb-0.5">Type</label>
                <Select value={mcp.type} onValueChange={(v) => updateMcp(i, "type", v)}>
                  <SelectOption value="http">http (/mcp)</SelectOption>
                  <SelectOption value="sse">sse (/sse)</SelectOption>
                  <SelectOption value="stdio">stdio</SelectOption>
                </Select>
              </div>
              <button
                onClick={() => removeMcp(i)}
                aria-label={`Remove MCP server ${mcp.name || i + 1}`}
                className="self-end inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-0 sm:min-h-0 px-2 py-2 text-fg-subtle hover:text-danger transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
              >
                ×
              </button>
            </div>
            <div>
              <label htmlFor={`mcp-url-${i}`} className="text-xs text-fg-muted block mb-0.5">
                URL
              </label>
              <input
                id={`mcp-url-${i}`}
                value={mcp.url}
                onChange={(e) => {
                  updateMcp(i, "url", e.target.value);
                  setCredentialStates((prev) => ({
                    ...prev,
                    [i]: {
                      loading: false,
                      options: [],
                      selected: "auto",
                      selectedCredential: null,
                    },
                  }));
                  setProbeStates((prev) => {
                    const next = { ...prev };
                    delete next[i];
                    return next;
                  });
                }}
                className={inputCls}
                placeholder="https://example.com/mcp"
              />
            </div>
            {mcp.type !== "stdio" && !managedPaperless && !MCP_REGISTRY.some((entry) => sameMcpUrl(entry.url, mcp.url)) && (
              <div className="rounded-md border border-border bg-bg-surface/40 p-3 space-y-2">
                <label className="flex items-center gap-2 text-sm text-fg">
                  <input type="checkbox" aria-label={`Register ${mcp.name || "MCP server"} in OMA`} checked={registryDraft.enabled}
                    aria-describedby={`mcp-registry-help-${i}`}
                    disabled={!canManageRegistration} onChange={(event) => updateRegistryDraft({ enabled: event.target.checked })} />
                  Register this MCP server in OMA
                </label>
                <p id={`mcp-registry-help-${i}`} className="text-xs text-fg-muted">
                  Add this server to the OMA connection directory when you save. People who can see it can select it for other Agents.
                </p>
                {registryDraft.enabled && <div className="space-y-1 text-xs text-fg-muted" role="note">
                  <p><strong className="text-fg">Who can find it:</strong> {registryDraft.visibility === "workspace"
                    ? "Anyone in this workspace."
                    : "You and workspace admins."}</p>
                  <p><strong className="text-fg">Directory details:</strong> Name, server URL, purpose, systems, and data labels. Tokens and Vault credentials are not included.</p>
                  <p><strong className="text-fg">Access:</strong> Selecting this server does not grant credentials or data access. Each Agent still needs its own access configured.</p>
                </div>}
                {registered && !registryDraft.enabled && canManageRegistration &&
                  <p className="text-xs text-fg-muted">Saving will remove this server from the directory. Existing Agent connections remain configured.</p>}
                {!canManageRegistration && <p className="text-xs text-fg-muted">This entry is managed by another owner.</p>}
                {registryDraft.enabled && canManageRegistration && <>
                  <label className="block text-xs text-fg-muted">Visibility
                    <select aria-label={`Visibility for ${mcp.name || "MCP server"}`} value={registryDraft.visibility}
                      onChange={(event) => updateRegistryDraft({ visibility: event.target.value as "workspace" | "private" })}
                      className={`${inputCls} mt-1`}>
                      <option value="workspace">Shared with workspace (default)</option>
                      <option value="private">Private (you and workspace admins)</option>
                    </select>
                  </label>
                  <label className="block text-xs text-fg-muted">Purpose
                    <input aria-label={`Purpose for ${mcp.name || "MCP server"}`} value={registryDraft.description}
                      onChange={(event) => updateRegistryDraft({ description: event.target.value })}
                      className={`${inputCls} mt-1`} placeholder="What business work does it support?" />
                  </label>
                  <label className="block text-xs text-fg-muted">Systems (comma separated)
                    <input aria-label={`Systems for ${mcp.name || "MCP server"}`} value={registryDraft.systems}
                      onChange={(event) => updateRegistryDraft({ systems: event.target.value })}
                      className={`${inputCls} mt-1`} placeholder="ERP, inventory" />
                  </label>
                  <label className="block text-xs text-fg-muted">Data (comma separated)
                    <input aria-label={`Data for ${mcp.name || "MCP server"}`} value={registryDraft.data}
                      onChange={(event) => updateRegistryDraft({ data: event.target.value })}
                      className={`${inputCls} mt-1`} placeholder="Orders, stock levels" />
                  </label>
                </>}
              </div>
            )}
            <div className="rounded-md border border-border bg-bg-surface/40 p-3 space-y-2">
              <div className="flex items-end gap-3">
                <div className="flex-1">
                  <label className="text-xs font-medium text-fg block mb-0.5">Tool access</label>
                  <Select
                    value={accessMode}
                    onValueChange={(value) =>
                      replaceMcp(
                        i,
                        setMcpToolAccessMode(mcp, value as McpToolAccessMode) as McpEntry,
                      )
                    }
                  >
                    <SelectOption value="all">All tools</SelectOption>
                    <SelectOption value="allow">Allow selected tools only</SelectOption>
                    <SelectOption value="deny">All except selected tools</SelectOption>
                  </Select>
                </div>
                <span className="pb-2 text-[11px] text-fg-subtle whitespace-nowrap">
                  {accessSummary}
                </span>
              </div>
              {accessMode !== "all" && (
                <>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedToolNames.map((toolName) => (
                      <span
                        key={toolName}
                        className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-mono ${
                          accessMode === "allow"
                            ? "bg-success-subtle text-success"
                            : "bg-danger-subtle text-danger"
                        }`}
                      >
                        {toolName}
                        <button
                          type="button"
                          aria-label={`Remove ${toolName} from ${accessMode} list`}
                          onClick={() =>
                            replaceMcp(
                              i,
                              setMcpToolSelected(mcp, accessMode, toolName, false) as McpEntry,
                            )
                          }
                          className="ml-0.5 opacity-70 hover:opacity-100"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    {selectedToolNames.length === 0 && (
                      <span className="text-[11px] text-fg-subtle">
                        {accessMode === "allow"
                          ? "No tools are currently allowed."
                          : "No tools are currently denied."}
                      </span>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={toolNameInputs[i] ?? ""}
                      onChange={(event) =>
                        setToolNameInputs((prev) => ({ ...prev, [i]: event.target.value }))
                      }
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          addManualToolName(i, mcp, accessMode);
                        }
                      }}
                      aria-label={`${accessMode === "allow" ? "Allow" : "Deny"} MCP tool name`}
                      className={inputCls}
                      placeholder="Tool name, e.g. execute_eql"
                    />
                    <button
                      type="button"
                      onClick={() => addManualToolName(i, mcp, accessMode)}
                      disabled={!(toolNameInputs[i] ?? "").trim()}
                      className="inline-flex items-center px-3 text-xs font-medium rounded-md border border-border bg-bg hover:bg-bg-surface disabled:opacity-50"
                    >
                      Add
                    </button>
                  </div>
                  <p className="text-[11px] text-fg-subtle">
                    Test the server below to load its tool list and select tools with checkboxes.
                  </p>
                </>
              )}
            </div>
            {managedPaperless ? <p className="text-xs text-fg-muted">This Paperless connection is managed by OMA. Access is checked when the Agent runs.</p> : <><div className="flex items-end gap-2">
              <div className="flex-1">
                <label className="text-xs text-fg-muted block mb-0.5">Credential</label>
                <Select
                  value={credentialState?.selected ?? "auto"}
                  onValueChange={(value) =>
                    setCredentialStates((prev) => ({
                      ...prev,
                      [i]: {
                        loading: prev[i]?.loading ?? false,
                        options: prev[i]?.options ?? [],
                        selected: value,
                        selectedCredential: prev[i]?.selectedCredential ?? null,
                      },
                    }))
                  }
                >
                  <SelectOption value="auto">Auto-select newest matching Vault credential</SelectOption>
                  {(credentialState?.options ?? []).map((candidate) => (
                    <SelectOption key={candidateKey(candidate)} value={candidateKey(candidate)}>
                      {candidate.display_name} ({candidate.vault_id})
                    </SelectOption>
                  ))}
                </Select>
              </div>
              <button
                type="button"
                onClick={() => loadCredentialMatches(i, mcp.url)}
                disabled={!mcp.url || credentialState?.loading}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-border bg-bg-surface hover:bg-bg-surface/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {credentialState?.loading ? "Checking..." : "Find credentials"}
              </button>
            </div>
            {credentialState && (
              <div className="text-[11px] text-fg-subtle">
                {credentialState.options.length > 0
                  ? `${credentialState.options.length} matching credential(s) found.${credentialState.selectedCredential ? ` Auto would choose ${credentialState.selectedCredential.display_name}.` : ""}`
                  : "No matching Vault credential loaded for this URL yet."}
              </div>
            )}
            {/* Test button + result */}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => probeMcp(i, mcp.url)}
                disabled={!mcp.url || probeState?.loading}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-border bg-bg-surface hover:bg-bg-surface/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {probeState?.loading ? (
                  <>
                    <span className="animate-spin">⏳</span> Testing...
                  </>
                ) : (
                  <>Test &amp; List Tools</>
                )}
              </button>
              {probeState?.result && (
                <div className="space-y-1">
                  <span
                    className={`text-xs ${probeState.result.ok ? "text-success" : "text-danger"}`}
                  >
                    {probeState.result.ok ? "✓" : "✗"} {probeState.result.message}
                  </span>
                  {!probeState.result.ok && probeState.result.suggested_transport && (
                    <div className="text-[11px] text-fg-subtle">
                      Suggested transport: {probeState.result.suggested_transport}
                    </div>
                  )}
                  {probeAuthSummary(probeState.result) && (
                    <div className="text-[11px] text-fg-subtle">
                      {probeAuthSummary(probeState.result)}
                    </div>
                  )}
                </div>
              )}
            </div>
            {/* Tools list (expandable) */}
            </>}
            {availableTools && availableTools.length > 0 && (
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => setExpandedTools((prev) => ({ ...prev, [i]: !prev[i] }))}
                  className="text-xs text-fg-muted hover:text-fg flex items-center gap-1"
                >
                  <span className={`transition-transform ${isExpanded ? "rotate-90" : ""}`}>▶</span>
                  {availableTools.length} tool(s) available
                </button>
                {isExpanded && (
                  <div className="mt-2 border border-border rounded-md bg-bg-surface/50 max-h-48 overflow-y-auto">
                    {availableTools.map((tool, ti) => (
                      <label
                        key={ti}
                        className="flex items-start gap-2 px-3 py-2 border-b border-border last:border-b-0 text-xs"
                      >
                        {accessMode !== "all" && (
                          <input
                            type="checkbox"
                            checked={selectedToolSet.has(tool.name)}
                            onChange={(event) =>
                              replaceMcp(
                                i,
                                (accessMode === "allow"
                                  ? setMcpAllowedToolSelected(
                                      mcp,
                                      tool.name,
                                      event.target.checked,
                                    )
                                  : setMcpToolSelected(
                                      mcp,
                                      accessMode,
                                      tool.name,
                                      event.target.checked,
                                    )) as McpEntry,
                              )
                            }
                            className="mt-0.5 accent-brand"
                          />
                        )}
                        <div className="min-w-0">
                          <div className="font-mono font-medium text-fg">
                            mcp__{mcp.name || "server"}__{tool.name}
                          </div>
                          {tool.description && (
                            <div className="text-fg-muted mt-0.5 line-clamp-2">
                              {tool.description}
                            </div>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
      {form.mcpServers.length === 0 && (
        <div className="text-center py-8 text-fg-subtle">
          <p className="text-sm">No MCP servers configured.</p>
          <p className="text-xs mt-1">
            MCP servers provide external tools via the Model Context Protocol.
          </p>
        </div>
      )}
      <p className="text-xs text-fg-subtle mt-3">
        💡 Tip: Some MCP servers require authentication. Add credentials in{" "}
        <a href="/vaults" className="underline hover:text-fg">
          Vaults
        </a>{" "}
        with matching <code className="text-[11px]">mcp_server_url</code> to enable auth during sessions.
      </p>
    </div>
  );
}

function ResponseRenderersTab({
  form,
  setForm,
}: {
  form: FormState;
  setForm: FormSetter;
}) {
  const enabled = new Set(form.presentationRenderers.map((renderer) => `${renderer.renderer}@${renderer.version}`));
  const toggle = (renderer: PresentationRendererCapability, checked: boolean) => {
    const key = `${renderer.renderer}@${renderer.version}`;
    setForm({
      ...form,
      presentationRenderers: checked
        ? [...form.presentationRenderers, renderer]
        : form.presentationRenderers.filter((current) => `${current.renderer}@${current.version}` !== key),
    });
  };
  return <div className="space-y-5">
    <div>
      <h3 className="text-sm font-semibold text-fg">Response renderers</h3>
      <p className="mt-1 max-w-2xl text-xs leading-5 text-fg-subtle">
        Allow this Agent to produce structured response blocks using these installed adapters. A response is rendered only when the calling App supports the same adapter; otherwise users receive its Markdown fallback.
      </p>
    </div>
    <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-bg-surface">
      {RESPONSE_RENDERERS.map((renderer) => {
        const key = `${renderer.renderer}@${renderer.version}`;
        const checked = enabled.has(key);
        return <label key={key} className="flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-bg-muted/50">
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => toggle(renderer, event.target.checked)}
            className="mt-0.5 accent-brand"
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-fg">{renderer.label}</span>
            <span className="mt-0.5 block text-xs text-fg-subtle">{renderer.description}</span>
            <code className="mt-1 block text-[11px] text-fg-muted">{renderer.renderer}@{renderer.version}</code>
          </span>
        </label>;
      })}
    </div>
    <p className="rounded-md border border-border bg-bg-muted/40 px-3 py-2 text-xs leading-5 text-fg-muted">
      Leaving every adapter unchecked disables response rendering for this Agent. Session users can request <strong>Render latest response</strong> only when at least one adapter is enabled.
    </p>
  </div>;
}

function AgentsTab({
  form,
  setForm,
  allAgents,
  addCallable,
  removeCallable,
}: {
  form: FormState;
  setForm: FormSetter;
  allAgents: Agent[];
  addCallable: (agentId: string) => void;
  removeCallable: (i: number) => void;
}) {
  return (
    <div className="space-y-5">
      {/* Built-in general sub-agent — opt-in. */}
      <div className="rounded-md border border-border bg-bg-surface px-3 py-3">
        <label className="flex items-start gap-2 text-sm cursor-pointer">
          <input
            type="checkbox"
            checked={form.enableGeneralSubagent}
            disabled={form.harness === "deepagents"}
            onChange={(e) => setForm({ ...form, enableGeneralSubagent: e.target.checked })}
            className="accent-brand mt-0.5"
          />
          <div>
            <div className="font-medium text-fg">
              {form.harness === "deepagents"
                ? "OMA general sub-agent (unavailable with DeepAgents)"
                : "Enable OMA general sub-agent"}
            </div>
            <p className="text-xs text-fg-subtle mt-0.5">
              {form.harness === "deepagents" ? (
                <>
                  DeepAgents uses its native <span className="font-mono">task</span> tool
                  for general-purpose subagent work, so OMA&apos;s separate{" "}
                  <span className="font-mono">general_subagent(task)</span> tool cannot be
                  enabled here. To delegate to a specific OMA agent, use Callable Agents below.
                </>
              ) : (
                <>
                  Exposes a built-in{" "}
                  <span className="font-mono">general_subagent(task)</span> tool. Spawns a
                  generic sub-agent thread (reserved id{" "}
                  <span className="font-mono">general</span>) inheriting this agent&apos;s model +
                  sandbox, with a safe built-in tool subset
                  (bash/read/write/edit/grep/glob). No roster setup needed.
                </>
              )}
            </p>
          </div>
        </label>
      </div>

      <div>
        <label className="text-sm font-medium text-fg block">Callable Agents</label>
        <p className="text-xs text-fg-subtle mb-2">
          Specific agents this agent can delegate to via{" "}
          <span className="font-mono">call_agent_&lt;id&gt;</span> tools.
        </p>
      </div>

      {form.callableAgents.map((ca, i) => {
        const agentInfo = allAgents.find((a) => a.id === ca.id);
        return (
          <div
            key={i}
            className="flex items-center gap-2 px-3 py-2 border border-border rounded-lg"
          >
            <div className="flex-1">
              <div className="text-sm font-medium text-fg">{agentInfo?.name || ca.id}</div>
              <div className="text-xs text-fg-subtle font-mono">{ca.id}</div>
            </div>
            <button
              onClick={() => removeCallable(i)}
              className="inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-0 sm:min-h-0 px-2 text-fg-subtle hover:text-danger transition-colors duration-[var(--dur-quick)] ease-[var(--ease-soft)]"
            >
              ×
            </button>
          </div>
        );
      })}

      <div>
        <label className="text-xs text-fg-muted block mb-1">Add agent</label>
        <Combobox<Agent>
          value=""
          onValueChange={(v) => {
            if (v) addCallable(v);
          }}
          endpoint="/v1/agents"
          getValue={(a) => a.id}
          getLabel={(a) => (
            <span>
              {a.name} <span className="text-fg-subtle text-[12px]">({a.id})</span>
            </span>
          )}
          getTextLabel={(a) => `${a.name} (${a.id})`}
          placeholder="Select an agent..."
          excludeIds={form.callableAgents.map((c) => c.id)}
        />
      </div>

      {form.callableAgents.length === 0 && allAgents.length === 0 && (
        <p className="text-xs text-fg-subtle">
          Create other agents first to enable multi-agent delegation.
        </p>
      )}
    </div>
  );
}

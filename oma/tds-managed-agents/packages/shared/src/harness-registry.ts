export type HarnessStatus = "stable" | "beta" | "experimental" | "deprecated";

export type HarnessCapabilityCategory =
  | "loop"
  | "tooling"
  | "memory"
  | "multistep"
  | "delegation"
  | "streaming"
  | "observability";

export type HarnessCapabilitySupport = "full" | "partial" | "planned" | "unsupported";

export type HarnessCapabilitySource = "platform" | "harness" | "hybrid";

export interface HarnessCapability {
  key: string;
  label: string;
  category: HarnessCapabilityCategory;
  support: HarnessCapabilitySupport;
  source: HarnessCapabilitySource;
  description: string;
}

export interface HarnessTool {
  key: string;
  label: string;
  kind: "intrinsic" | "bridge";
  configurable: boolean;
  default_enabled: boolean;
  description: string;
  requires?: string[];
}

export interface HarnessManifest {
  id: string;
  display_name: string;
  provider: string;
  version: string;
  status: HarnessStatus;
  description: string;
  docs_url?: string;
  upstream?: {
    name: string;
    attribution: string;
    url: string;
  };
  capabilities: HarnessCapability[];
  tools?: HarnessTool[];
  compatibility?: {
    agent_versions?: string[];
    requires?: string[];
    conflicts?: string[];
    supported_oma_tools?: string[];
  };
  installed: boolean;
  enabled: boolean;
}

export interface HarnessRegistryResponse {
  data: HarnessManifest[];
}

export const BUILTIN_HARNESSES: HarnessManifest[] = [
  {
    id: "default",
    display_name: "Default OMA",
    provider: "Open Managed Agents",
    version: "builtin",
    status: "stable",
    description: "The standard OMA cloud agent loop backed by SessionDO, event log, platform tools, and model cards.",
    docs_url: "/docs/agents#custom-harness",
    installed: true,
    enabled: true,
    capabilities: [
      {
        key: "oma_event_log",
        label: "Session event log",
        category: "observability",
        support: "full",
        source: "platform",
        description: "Session state remains durably persisted in the OMA event log.",
      },
      {
        key: "platform_tools",
        label: "Platform tools",
        category: "tooling",
        support: "full",
        source: "platform",
        description: "Uses the OMA built-in tool surface, MCP toolsets, and tool governance paths.",
      },
      {
        key: "standard_loop",
        label: "Standard agent loop",
        category: "loop",
        support: "full",
        source: "harness",
        description: "Runs the default multi-step model and tool loop.",
      },
      {
        key: "tool_confirmation",
        label: "Tool confirmation",
        category: "tooling",
        support: "full",
        source: "hybrid",
        description: "Pauses always_ask tool calls until the user confirms them through the OMA session event protocol.",
      },
    ],
  },
  {
    id: "strands",
    display_name: "Strands",
    provider: "Strands Agents",
    version: "phase-1",
    status: "beta",
    description: "Optional Strands-backed agent loop hosted inside OMA's platform runtime.",
    docs_url: "https://strandsagents.com/",
    upstream: {
      name: "Strands Agents",
      attribution: "AWS sponsored",
      url: "https://strandsagents.com/",
    },
    installed: true,
    enabled: true,
    compatibility: {
      requires: ["OMA SessionDO", "OMA event log", "OMA buildTools", "OMA model cards"],
    },
    capabilities: [
      {
        key: "strands_loop",
        label: "Strands agent loop",
        category: "loop",
        support: "partial",
        source: "harness",
        description: "Runs a Strands loop through the OMA adapter layer. Phase 1 focuses on the basic text and tool path.",
      },
      {
        key: "platform_tool_adapter",
        label: "Tool adapter",
        category: "tooling",
        support: "partial",
        source: "hybrid",
        description: "Adapts selected OMA tools into Strands-compatible tools while preserving platform ownership.",
      },
      {
        key: "event_bridge",
        label: "OMA event bridge",
        category: "streaming",
        support: "partial",
        source: "hybrid",
        description: "Translates Strands output back into canonical OMA session events.",
      },
      {
        key: "tool_confirmation",
        label: "Tool confirmation",
        category: "tooling",
        support: "full",
        source: "hybrid",
        description: "Uses Strands human-in-the-loop interrupts while OMA persists approvals, executes approved calls, and resumes from the canonical session history.",
      },
      {
        key: "advanced_orchestration",
        label: "Advanced orchestration",
        category: "multistep",
        support: "planned",
        source: "harness",
        description: "Future expansion path for fuller Strands orchestration features.",
      },
    ],
  },
  {
    id: "deepagents",
    display_name: "Deep Agents",
    provider: "deepagents",
    version: "advanced-beta",
    status: "beta",
    description: "DeepAgents advanced beta with native planning, skills, and synchronous subagent delegation inside OMA's platform runtime.",
    docs_url: "https://docs.langchain.com/oss/python/deepagents/overview",
    upstream: {
      name: "Deep Agents",
      attribution: "LangChain",
      url: "https://docs.langchain.com/oss/python/deepagents/overview",
    },
    installed: true,
    enabled: true,
    compatibility: {
      requires: ["OMA event log", "OMA buildTools", "Anthropic Claude model", "Sandbox file tools"],
      conflicts: ["Async DeepAgents tasks"],
    },
    tools: [
      {
        key: "write_todos",
        label: "Planning (write_todos)",
        kind: "intrinsic",
        configurable: true,
        default_enabled: true,
        description: "Maintains a structured task plan using DeepAgents' native todo middleware.",
      },
      {
        key: "task",
        label: "Subagent delegation (task)",
        kind: "intrinsic",
        configurable: true,
        default_enabled: true,
        description: "Delegates focused work to the native general-purpose DeepAgents subagent.",
      },
      {
        key: "native_skills",
        label: "Native skills",
        kind: "intrinsic",
        configurable: true,
        default_enabled: true,
        requires: ["Attached skill with a mounted SKILL.md"],
        description: "Discovers mounted skills through DeepAgents SkillsMiddleware.",
      },
    ],
    capabilities: [
      {
        key: "deepagents_loop",
        label: "deepagents loop",
        category: "loop",
        support: "partial",
        source: "harness",
        description: "Runs the DeepAgents loop with OMA-owned model, sandbox, history, and event lifecycle.",
      },
      {
        key: "deepagents_planning",
        label: "Native planning",
        category: "multistep",
        support: "full",
        source: "harness",
        description: "Exposes DeepAgents write_todos planning with canonical OMA tool events.",
      },
      {
        key: "deepagents_skills",
        label: "Native skills",
        category: "tooling",
        support: "partial",
        source: "hybrid",
        description: "Uses DeepAgents SkillsMiddleware over OMA-mounted SKILL.md files with on-demand asset materialization.",
      },
      {
        key: "tool_confirmation",
        label: "Tool confirmation",
        category: "tooling",
        support: "full",
        source: "hybrid",
        description: "Pauses always_ask tool calls before execution, persists the OMA confirmation event, then rebuilds a fresh DeepAgents graph from canonical history after approval or denial.",
      },
      {
        key: "platform_backend_adapter",
        label: "Backend adapter",
        category: "tooling",
        support: "partial",
        source: "hybrid",
        description: "Adapts deepagents filesystem and execute tools onto selected OMA sandbox tools while preserving platform ownership.",
      },
      {
        key: "supplemental_tools",
        label: "Supplemental OMA tools",
        category: "tooling",
        support: "full",
        source: "hybrid",
        description: "Adapts every executable OMA tool outside the filesystem backend, including MCP tools and call_agent_* delegation tools.",
      },
      {
        key: "event_bridge",
        label: "OMA event bridge",
        category: "streaming",
        support: "partial",
        source: "hybrid",
        description: "Translates deepagents run streams back into canonical OMA session events.",
      },
      {
        key: "deepagents_delegation",
        label: "Subagent delegation",
        category: "delegation",
        support: "partial",
        source: "hybrid",
        description: "Runs the native synchronous task subagent and projects its canonical events into OMA session threads. Thread-scoped live chunks remain planned.",
      },
      {
        key: "deepagents_async_delegation",
        label: "Async subagent tasks",
        category: "delegation",
        support: "planned",
        source: "harness",
        description: "Remote Agent Protocol async task tools are intentionally excluded from this beta.",
      },
    ],
  },
  {
    id: "acp-proxy",
    display_name: "ACP Proxy",
    provider: "Open Managed Agents",
    version: "builtin",
    status: "experimental",
    description: "Delegates the agent loop to a registered local ACP runtime while OMA keeps the session shell.",
    installed: true,
    enabled: true,
    compatibility: {
      requires: ["Local runtime registration", "oma bridge daemon"],
    },
    capabilities: [
      {
        key: "local_runtime_loop",
        label: "Local runtime loop",
        category: "loop",
        support: "full",
        source: "harness",
        description: "Forwards turns to a local ACP agent registered through the bridge daemon.",
      },
      {
        key: "runtime_room_bridge",
        label: "RuntimeRoom bridge",
        category: "streaming",
        support: "full",
        source: "hybrid",
        description: "Uses OMA RuntimeRoom to bridge cloud sessions with the local daemon.",
      },
      {
        key: "platform_history",
        label: "Platform session shell",
        category: "observability",
        support: "partial",
        source: "platform",
        description: "OMA keeps the outer session record while the local ACP agent manages its own inner loop.",
      },
    ],
  },
];

export function listHarnessManifests(): HarnessManifest[] {
  return BUILTIN_HARNESSES.map((manifest) => ({
    ...manifest,
    capabilities: manifest.capabilities.map((capability) => ({ ...capability })),
    tools: manifest.tools?.map((tool) => ({
      ...tool,
      requires: tool.requires ? [...tool.requires] : undefined,
    })),
    compatibility: manifest.compatibility
      ? {
          ...manifest.compatibility,
          requires: manifest.compatibility.requires
            ? [...manifest.compatibility.requires]
            : undefined,
          conflicts: manifest.compatibility.conflicts
            ? [...manifest.compatibility.conflicts]
            : undefined,
          supported_oma_tools: manifest.compatibility.supported_oma_tools
            ? [...manifest.compatibility.supported_oma_tools]
            : undefined,
        }
      : undefined,
  }));
}

export function findHarnessManifest(id?: string): HarnessManifest | undefined {
  const key = id || "default";
  return listHarnessManifests().find((manifest) => manifest.id === key);
}

export interface HarnessAgentConfiguration {
  harness?: string | null;
  tools?: unknown[] | null;
  mcp_servers?: unknown[] | null;
  callable_agents?: unknown[] | null;
  enable_general_subagent?: boolean | null;
}

/**
 * Reject configurations that a harness cannot adapt before a session reaches
 * the execution plane. The structural input keeps this shared across API clients.
 */
export function validateHarnessAgentConfiguration(
  config: HarnessAgentConfiguration,
): string | undefined {
  if (config.harness !== "deepagents") return undefined;
  if (config.enable_general_subagent) {
    return "DeepAgents advanced beta uses its native task tool and does not support OMA general_subagent.";
  }

  for (const rawToolset of config.tools ?? []) {
    if (!rawToolset || typeof rawToolset !== "object") {
      return "DeepAgents advanced beta received an invalid tool configuration.";
    }
    const toolset = rawToolset as {
      type?: string;
      default_config?: { enabled?: boolean };
      configs?: Array<{ name?: string; enabled?: boolean }>;
    };
    if (toolset.type === "mcp_toolset") {
      continue;
    }
    if (toolset.type !== "agent_toolset_20260401") {
      return `DeepAgents advanced beta cannot adapt tool entry type "${toolset.type ?? "unknown"}" yet.`;
    }
  }

  return undefined;
}

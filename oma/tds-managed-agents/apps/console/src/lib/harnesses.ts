export type HarnessStatus = "stable" | "beta" | "experimental" | "deprecated";

export type HarnessCapabilitySupport = "full" | "partial" | "planned" | "unsupported";

export type HarnessCapabilitySource = "platform" | "harness" | "hybrid";

export interface HarnessCapability {
  key: string;
  label: string;
  category: string;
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

export function harnessIdForAgent(agent: { _oma?: { harness?: string } }): string {
  return agent._oma?.harness || "default";
}

export function resolveHarnessManifest(
  manifests: HarnessManifest[] | undefined,
  id: string | undefined,
): HarnessManifest {
  const key = id || "default";
  return manifests?.find((manifest) => manifest.id === key)
    ?? FALLBACK_HARNESSES.find((manifest) => manifest.id === key)
    ?? unknownHarnessManifest(key);
}

export function listSelectableHarnesses(
  manifests: HarnessManifest[] | undefined,
  currentId?: string,
): HarnessManifest[] {
  const base = manifests?.filter((manifest) => manifest.enabled) ?? FALLBACK_HARNESSES;
  const items = [...base];

  if (currentId) {
    const current = resolveHarnessManifest(manifests, currentId);
    if (!items.some((manifest) => manifest.id === current.id)) items.push(current);
  }

  const priority = new Map([
    ["default", 0],
    ["strands", 1],
    ["deepagents", 2],
    ["acp-proxy", 3],
  ]);

  return items.sort((a, b) => {
    const aRank = priority.get(a.id) ?? 100;
    const bRank = priority.get(b.id) ?? 100;
    if (aRank !== bRank) return aRank - bRank;
    return a.display_name.localeCompare(b.display_name);
  });
}

export function unknownHarnessManifest(id: string): HarnessManifest {
  return {
    id,
    display_name: id,
    provider: "Unknown",
    version: "unknown",
    status: "experimental",
    description: "This agent references a harness that is not present in the current registry.",
    installed: false,
    enabled: false,
    capabilities: [],
  };
}

export function harnessStatusClass(status: HarnessStatus): string {
  switch (status) {
    case "stable":
      return "bg-success-subtle text-success";
    case "beta":
      return "bg-info-subtle text-info";
    case "experimental":
      return "bg-warning-subtle text-warning";
    case "deprecated":
      return "bg-danger-subtle text-danger";
  }
}

export function capabilitySupportClass(support: HarnessCapabilitySupport): string {
  switch (support) {
    case "full":
      return "bg-success-subtle text-success";
    case "partial":
      return "bg-info-subtle text-info";
    case "planned":
      return "bg-bg-surface text-fg-muted";
    case "unsupported":
      return "bg-danger-subtle text-danger";
  }
}

/**
 * Resolve a capability through the server registry when available, with a
 * deliberately small fallback for the built-in Harnesses. This keeps a
 * session review safe during an unavailable /v1/harnesses request while
 * avoiding a second, unrelated capability registry in Console.
 */
export function supportsHarnessCapability(
  manifest: HarnessManifest | undefined,
  harnessId: string | undefined,
  capabilityKey: string,
): boolean {
  const advertised = manifest?.capabilities.find((capability) => capability.key === capabilityKey);
  if (advertised) return advertised.support === "full";

  if (capabilityKey === "tool_confirmation") {
    return harnessId === "default" || harnessId === "strands";
  }
  return false;
}

const FALLBACK_HARNESSES: HarnessManifest[] = [
  {
    id: "default",
    display_name: "Default OMA",
    provider: "Open Managed Agents",
    version: "builtin",
    status: "stable",
    description: "The standard OMA cloud agent loop.",
    installed: true,
    enabled: true,
    capabilities: [{
      key: "tool_confirmation",
      label: "Tool confirmation",
      category: "tooling",
      support: "full",
      source: "hybrid",
      description: "Pauses always_ask tool calls until an operator confirms them.",
    }],
  },
  {
    id: "strands",
    display_name: "Strands",
    provider: "Strands Agents",
    version: "phase-1",
    status: "beta",
    description: "Optional Strands-backed agent loop hosted inside OMA.",
    docs_url: "https://strandsagents.com/",
    upstream: {
      name: "Strands Agents",
      attribution: "AWS sponsored",
      url: "https://strandsagents.com/",
    },
    installed: true,
    enabled: true,
    capabilities: [{
      key: "tool_confirmation",
      label: "Tool confirmation",
      category: "tooling",
      support: "full",
      source: "hybrid",
      description: "Pauses always_ask tool calls until an operator confirms them.",
    }],
  },
  {
    id: "deepagents",
    display_name: "Deep Agents",
    provider: "deepagents",
    version: "advanced-beta",
    status: "beta",
    description: "DeepAgents advanced beta with native planning, skills, and synchronous subagent delegation inside OMA.",
    docs_url: "https://docs.langchain.com/oss/python/deepagents/overview",
    upstream: {
      name: "Deep Agents",
      attribution: "LangChain",
      url: "https://docs.langchain.com/oss/python/deepagents/overview",
    },
    installed: true,
    enabled: true,
    capabilities: [{
      key: "tool_confirmation",
      label: "Tool confirmation",
      category: "tooling",
      support: "unsupported",
      source: "hybrid",
      description: "DeepAgents does not yet support pausing and resuming OMA always_ask tools.",
    }],
    tools: [
      {
        key: "write_todos",
        label: "Planning (write_todos)",
        kind: "intrinsic",
        configurable: true,
        default_enabled: true,
        description: "Native structured planning.",
      },
      {
        key: "task",
        label: "Subagent delegation (task)",
        kind: "intrinsic",
        configurable: true,
        default_enabled: true,
        description: "Native synchronous general-purpose subagent.",
      },
      {
        key: "native_skills",
        label: "Native skills",
        kind: "intrinsic",
        configurable: true,
        default_enabled: true,
        description: "Discovers mounted SKILL.md files.",
      },
    ],
    compatibility: {
      supported_oma_tools: ["bash", "read", "write", "edit", "glob", "grep", "declare_artifact"],
    },
  },
  {
    id: "acp-proxy",
    display_name: "ACP Proxy",
    provider: "Open Managed Agents",
    version: "builtin",
    status: "experimental",
    description: "Delegates the agent loop to a registered local ACP runtime.",
    installed: true,
    enabled: true,
    capabilities: [],
  },
];

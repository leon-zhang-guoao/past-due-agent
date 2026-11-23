import type { AgentRow } from "@open-managed-agents/agents-store";
import type { EnvironmentRow } from "@open-managed-agents/environments-store";
import { findHarnessManifest, type AgentDeploymentSnapshotV1 } from "@open-managed-agents/shared";
export type { AgentDeploymentSnapshotV1 } from "@open-managed-agents/shared";

export async function buildAgentDeploymentSnapshot(input: {
  agent: AgentRow;
  environmentId: string;
  environment?: EnvironmentRow | null;
  runtimeBinding?: {
    provider: string;
    capability_fingerprint: string;
    capabilities: Record<string, unknown>;
  } | null;
  /** Resolved at submission from the same model-card service used at runtime.
   * Secrets are redacted before the digest is computed. */
  modelCard?: unknown | null;
  /** Bytes/content resolved from the same skill source that is mounted into
   * the sandbox. Values are digested, never persisted in the snapshot. */
  resolvedSkillContent?: Record<string, unknown>;
  /** Effective MCP tool schemas, if the runtime discovered them before
   * submission. A declared allow-list alone is intentionally not a schema. */
  resolvedMcpToolSchemas?: Record<string, unknown>;
  capturedAt?: string;
}): Promise<AgentDeploymentSnapshotV1> {
  const { agent, environment } = input;
  const model = typeof agent.model === "string" ? { id: agent.model } : agent.model;
  const modelCardId = (agent as AgentRow & { model_card_id?: string }).model_card_id;
  const auxModel = typeof agent.aux_model === "string" ? agent.aux_model : agent.aux_model?.id;
  const skills = await Promise.all((agent.skills ?? []).map(async (skill) => {
    const resolved = input.resolvedSkillContent?.[skill.skill_id];
    return {
      skill_id: skill.skill_id,
      type: skill.type,
      runtime_mode: skill.type === "prompt" ? "prompt_only" as const : "reference_backed" as const,
      ...(skill.version ? { declared_version: skill.version } : {}),
      reference_digest: await digest(skill),
      ...(resolved !== undefined ? { content_digest: await digest(resolved) } : {}),
    };
  }));
  const mcpServers = await Promise.all((agent.mcp_servers ?? []).map(async (server) => {
    const sanitizedServerConfig = {
      name: server.name,
      type: server.type,
      ...(server.url ? { endpoint: sanitizeEndpoint(server.url) } : {}),
      ...(server.stdio ? {
        command: server.stdio.command,
        args_digest: await digest(server.stdio.args ?? []),
        env_keys: Object.keys(server.stdio.env ?? {}).sort(),
      } : {}),
      allowed_tools: [...(server.allowed_tools ?? [])].sort(),
      denied_tools: [...(server.denied_tools ?? [])].sort(),
    };
    const resolvedSchema = input.resolvedMcpToolSchemas?.[server.name];
    return {
      ...sanitizedServerConfig,
      ...(resolvedSchema !== undefined ? { tool_schema_digest: await digest(resolvedSchema) } : {}),
      config_digest: await digest(sanitizedServerConfig),
    };
  }));
  const harnessName = agent.harness ?? "default";
  const harnessConfig = agent.harness_config?.[harnessName] ?? {};
  const harnessManifest = findHarnessManifest(harnessName);
  const runtimeSandbox = input.runtimeBinding ? {
    provider: input.runtimeBinding.provider,
    ...(stringCapability(input.runtimeBinding.capabilities, "worker_runner") ? { runner: stringCapability(input.runtimeBinding.capabilities, "worker_runner") } : {}),
    ...(runtimeImage(input.runtimeBinding.capabilities) ? { image: runtimeImage(input.runtimeBinding.capabilities) } : {}),
  } : undefined;
  const environmentSummary = environment ? {
    id: environment.id,
    config_digest: await digest(environment.config),
    ...((environment.config.sandbox || runtimeSandbox) ? { sandbox: { ...environment.config.sandbox, ...runtimeSandbox } } : {}),
    image_strategy: environment.image_strategy,
    sandbox_capability_fingerprint: input.runtimeBinding?.capability_fingerprint ?? await digest({
      type: environment.config.type,
      sandbox: environment.config.sandbox,
      image_strategy: environment.image_strategy,
      image_handle: environment.image_handle,
    }),
  } : { id: input.environmentId };
  const missing = [
    ...(skills.some((skill) => !skill.content_digest) ? ["resolved_skill_content_digests"] : []),
    ...(mcpServers.some((server) => !server.tool_schema_digest) ? ["resolved_mcp_tool_schema_digests"] : []),
    ...(modelCardId && !input.modelCard ? ["resolved_model_card_config_digest"] : []),
    ...(!harnessManifest ? ["resolved_harness_implementation_digest"] : []),
    ...(!environment ? ["environment_configuration"] : []),
    ...(environment && !runtimeSandbox?.provider && !environment.config.sandbox?.provider ? ["sandbox_provider"] : []),
    ...(environment && runtimeSandbox?.provider && environment.config.sandbox?.provider && runtimeSandbox.provider !== environment.config.sandbox.provider ? ["sandbox_provider_conflict"] : []),
  ];
  const digestMaterial = {
    agent: { id: agent.id, version: agent.version, config_digest: await digest(agent) },
    system_prompt_digest: await digest(agent.system),
    model: { ...model, ...(auxModel ? { aux_model: auxModel } : {}), ...(modelCardId ? { model_card_id: modelCardId } : {}), ...(input.modelCard ? { card_config_digest: await digest(input.modelCard) } : {}), config_digest: await digest({ model: agent.model, aux_model: agent.aux_model, model_card_id: modelCardId, model_card: input.modelCard }) },
    skills,
    tools: {
      definitions_digest: await digest(agent.tools ?? []),
      policy_digest: await digest((agent.tools ?? []).map((tool) => "permission_policy" in tool ? tool.permission_policy : undefined)),
    },
    mcp_servers: mcpServers,
    harness: { name: harnessName, config_digest: await digest(harnessConfig), ...(harnessManifest ? { implementation_digest: await digest(harnessManifest) } : {}) },
    environment: environmentSummary,
    provenance: { status: missing.length ? "partial" as const : "complete" as const, missing },
  };
  return {
    schema_version: "oma.agent-deployment.v1",
    deployment_digest: await digest(digestMaterial),
    captured_at: input.capturedAt ?? new Date().toISOString(),
    ...digestMaterial,
  };
}

function stringCapability(capabilities: Record<string, unknown>, name: string): string | undefined {
  const value = capabilities[name];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function runtimeImage(capabilities: Record<string, unknown>): string | undefined {
  return stringCapability(capabilities, "opensandbox_image") ?? stringCapability(capabilities, "openshell_image");
}

function sanitizeEndpoint(raw: string): string {
  try {
    const parsed = new URL(raw);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/$/, parsed.pathname === "/" ? "/" : "");
  } catch {
    return "invalid-or-relative-endpoint";
  }
}

async function digest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalJson(redact(value)));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return `sha256:${[...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Redacts common credential-bearing keys before hashing. This is defense in
 * depth: callers still construct an allowlisted snapshot and never persist
 * the redacted source object. Canonical key ordering makes equal deployments
 * produce the same digest across runtimes and submission times. */
function redact(value: unknown, key = ""): unknown {
  if (/(authorization|token|secret|password|credential|api[_-]?key|private[_-]?key)/i.test(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([childKey, child]) => [childKey, redact(child, childKey)]));
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

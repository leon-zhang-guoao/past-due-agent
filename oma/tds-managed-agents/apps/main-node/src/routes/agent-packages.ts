import { Hono } from "hono";
import { builderHandoffs, resolveNodeCallableAgent, supportsBuilderHandoff } from "../lib/node-callable-agent.js";
import { listAll, type KvStore } from "@open-managed-agents/kv-store";
import { AgentVersionMismatchError, AgentNotFoundError, type AgentService } from "@open-managed-agents/agents-store";
import { findHarnessManifest, validateHarnessAgentConfiguration, type AgentConfig } from "@open-managed-agents/shared";
import {
  createPackageDraft,
  revisePackageDraft,
  validatePackage,
  type AgentPackageDraft,
  type AgentPackagePublication,
  type AgentPackageInput,
  type PackageValidationIssue,
} from "@open-managed-agents/agent-packages";

type Actor = NonNullable<AgentConfig["created_by"]>;
type Vars = { tenant_id: string; auth_actor?: Actor };
type StoredDraft = AgentPackageDraft & {
  tenant_id: string;
  created_by_type: Actor["type"] | "system";
  created_by_id: string;
};

const key = (tenantId: string, packageId: string) => `t:${tenantId}:agent-package:${packageId}`;
const prefix = (tenantId: string) => `t:${tenantId}:agent-package:`;
const revisionKey = (tenantId: string, packageId: string, revision: number) => `t:${tenantId}:agent-package-revision:${packageId}:${revision}`;
const publicationKey = (tenantId: string, packageId: string, revision: number) =>
  `t:${tenantId}:agent-package-publication:${packageId}:${revision}`;

function isPackageInput(value: unknown): value is AgentPackageInput {
  return !!value && typeof value === "object" && Array.isArray((value as { agents?: unknown }).agents)
    && typeof (value as { name?: unknown }).name === "string"
    && typeof (value as { display_name?: unknown }).display_name === "string";
}

function toApi(draft: StoredDraft) {
  const { tenant_id: _tenantId, created_by_type, created_by_id, ...value } = draft;
  return { ...value, created_by: { type: created_by_type, id: created_by_id } };
}

/** Public OMA control-plane API for portable Builder artifacts. */
export function buildAgentPackageRoutes(deps: {
  kv: KvStore;
  agents: AgentService;
  isConfiguredModel?: (tenantId: string, modelId: string) => Promise<boolean>;
  authorizeAgentCreate?: (input: { tenantId: string; actor?: Actor }) => Promise<boolean>;
  authorizeAgentUpdate?: (input: { tenantId: string; agentId: string; actor?: Actor }) => Promise<boolean>;
  authorizeCallableAgentUse?: (input: { tenantId: string; agentId: string; actor?: Actor }) => Promise<boolean>;
  registerPublishedAgentAccess?: (input: {
    tenantId: string;
    agentId: string;
    actor?: Actor;
    visibility: "private" | "workspace";
  }) => Promise<void>;
  startRestrictedTestSession?: (input: {
    tenantId: string;
    packageId: string;
    publication: AgentPackagePublication;
    agentKey?: string;
    environmentId: string;
    prompt: string;
    actor?: Actor;
  }) => Promise<{ session_id: string }>;
  startRestrictedTestWorkflow?: (input: {
    tenantId: string;
    packageId: string;
    publication: AgentPackagePublication;
    agentKey?: string;
    environmentId: string;
    prompt: string;
    actor?: Actor;
    idempotencyKey?: string;
  }) => Promise<{ workflow_run_id: string }>;
}) {
  const app = new Hono<{ Variables: Vars }>();

  async function checkTarget(tenantId: string, draft: AgentPackageInput, actor?: Actor) {
    const issues: PackageValidationIssue[] = [];
    for (const [index, agent] of draft.agents.entries()) {
      const modelId = typeof agent.model === "string" ? agent.model : agent.model?.id;
      if (typeof modelId !== "string" || !modelId.trim() ||
          (deps.isConfiguredModel && !(await deps.isConfiguredModel(tenantId, modelId)))) {
        issues.push({
          code: "unsupported_field",
          path: `agents[${index}].model`,
          message: "Select a model configured in the target Workspace.",
        });
      }

      const harnessError = !findHarnessManifest(agent.harness)
        ? "Select a Harness supported by the target OMA instance."
        : validateHarnessAgentConfiguration(agent);
      if (harnessError) {
        issues.push({ code: "unsupported_field", path: `agents[${index}].harness`, message: harnessError });
      }

      const handoffs = agent.callable_agent_versions;
      if (handoffs?.length === 0 || (!handoffs && !agent.update_target)) continue;
      if (agent.update_target && deps.authorizeAgentUpdate && !await deps.authorizeAgentUpdate({
        tenantId, agentId: agent.update_target.agent_id, actor,
      })) {
        issues.push({
          code: "unsupported_field", path: `agents[${index}].update_target`,
          message: "You do not have permission to update this coordinator.",
        });
        continue;
      }
      const coordinator = agent.update_target
        ? await deps.agents.get({ tenantId, agentId: agent.update_target.agent_id })
        : null;
      const usesBuilderHandoffs = handoffs?.length || (coordinator && builderHandoffs(coordinator).length);
      const effectiveCoordinator = { harness: agent.harness ?? coordinator?.harness, runtime_binding: coordinator?.runtime_binding };
      if (usesBuilderHandoffs && (!supportsBuilderHandoff(effectiveCoordinator) || coordinator?.enable_general_subagent)) {
        issues.push({
          code: "unsupported_field", path: `agents[${index}].harness`,
          message: "A coordinator requires an OMA Default or Strands Harness without a local runtime or general subagent.",
        });
      }
      for (const [handoffIndex, handoff] of (handoffs ?? []).entries()) {
        const path = `agents[${index}].callable_agent_versions[${handoffIndex}]`;
        let reason: string | undefined;
        if (handoff.agent_id === agent.update_target?.agent_id) {
          reason = "A coordinator cannot call itself, including another version.";
        } else if (!await deps.authorizeCallableAgentUse?.({ tenantId, agentId: handoff.agent_id, actor })) {
          reason = "You do not have permission to use the selected callable Agent, or it is unavailable.";
        } else {
          const target = await resolveNodeCallableAgent(deps.agents, tenantId, handoff.agent_id, handoff.version);
          if (!target || target.metadata?.internal || target.metadata?.restricted_package_test) {
            reason = `Callable Agent version ${handoff.version} is unavailable.`;
          } else if (!supportsBuilderHandoff(target)) {
            reason = "The selected callable Agent version has an incompatible Harness or local runtime.";
          } else if (target.callable_agents?.some((binding) => binding.id === agent.update_target?.agent_id || binding.id === target.id)) {
            reason = "The selected callable Agent version creates a delegation cycle.";
          } else if (target.callable_agents?.length || target.enable_general_subagent) {
            reason = "The selected callable Agent version can delegate further. Composition supports one layer.";
          }
        }
        if (reason) issues.push({ code: "unsupported_field", path, message: reason });
      }
    }
    return issues.length ? { valid: false as const, issues } : { valid: true as const, issues: [] };
  }

  app.post("/", async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!isPackageInput(body)) return c.json({ error: "name, display_name, and agents are required" }, 400);
    const validation = validatePackage(body);
    if (!validation.valid) return c.json(validation, 422);
    const tenantId = c.get("tenant_id");
    const actor = c.get("auth_actor") ?? { type: "system" as const, id: "legacy" };
    const draft: StoredDraft = {
      ...createPackageDraft(body), tenant_id: tenantId,
      created_by_type: actor.type, created_by_id: actor.id,
    };
    await deps.kv.put(key(tenantId, draft.id), JSON.stringify(draft));
    await deps.kv.put(revisionKey(tenantId, draft.id, draft.revision), JSON.stringify(draft));
    return c.json(toApi(draft), 201);
  });

  app.get("/", async (c) => {
    const tenantId = c.get("tenant_id");
    const drafts = (await Promise.all((await listAll(deps.kv, prefix(tenantId))).map(async ({ name }) => {
      const raw = await deps.kv.get(name);
      if (!raw) return null;
      try { return JSON.parse(raw) as StoredDraft; } catch { return null; }
    }))).filter((draft): draft is StoredDraft => draft !== null);
    return c.json({ data: drafts.map(toApi), has_more: false, next_page: null });
  });

  app.post("/:id/validate", async (c) => {
    const raw = await deps.kv.get(key(c.get("tenant_id"), c.req.param("id")));
    if (!raw) return c.json({ error: "Agent package not found" }, 404);
    let draft: StoredDraft;
    try { draft = JSON.parse(raw) as StoredDraft; }
    catch { return c.json({ error: "Stored Agent package is invalid" }, 500); }
    const validation = validatePackage(draft);
    return c.json(validation.valid ? await checkTarget(c.get("tenant_id"), draft, c.get("auth_actor")) : validation);
  });

  /**
   * Install one immutable package revision as formal OMA Agents. The package
   * remains portable; its credential requirements stay deployment metadata
   * and no secret is copied into an Agent record.
   */
  app.post("/:id/publish", async (c) => {
    const tenantId = c.get("tenant_id");
    const packageId = c.req.param("id");
    const raw = await deps.kv.get(key(tenantId, packageId));
    if (!raw) return c.json({ error: "Agent package not found" }, 404);

    let draft: StoredDraft;
    try { draft = JSON.parse(raw) as StoredDraft; }
    catch { return c.json({ error: "Stored Agent package is invalid" }, 500); }

    const validation = validatePackage(draft);
    if (!validation.valid) return c.json(validation, 422);

    const actor = c.get("auth_actor");
    const updateTarget = draft.agents[0]?.update_target;
    if (updateTarget && deps.authorizeAgentUpdate && !(await deps.authorizeAgentUpdate({ tenantId, agentId: updateTarget.agent_id, actor }))) {
      return c.json({ error: "You do not have permission to update this Agent." }, 403);
    }
    if (!updateTarget && deps.authorizeAgentCreate && !(await deps.authorizeAgentCreate({ tenantId, actor }))) {
      return c.json({ error: "You do not have permission to publish agents in this workspace." }, 403);
    }

    const publicationStorageKey = publicationKey(tenantId, draft.id, draft.revision);
    const existingRaw = await deps.kv.get(publicationStorageKey);
    if (existingRaw) {
      try { return c.json(JSON.parse(existingRaw) as AgentPackagePublication); }
      catch { return c.json({ error: "Stored Agent package publication is invalid" }, 500); }
    }

    const targetValidation = await checkTarget(tenantId, draft, actor);
    if (!targetValidation.valid) return c.json(targetValidation, 422);

    const created: Array<{ key: string; agent: Awaited<ReturnType<AgentService["create"]>> }> = [];
    const newlyCreatedAgentIds: string[] = [];
    try {
      for (const definition of draft.agents) {
        const existing = definition.update_target && definition.callable_agent_versions === undefined
          ? await deps.agents.get({ tenantId, agentId: definition.update_target.agent_id })
          : null;
        const savedHandoffs = definition.callable_agent_versions ?? (existing ? builderHandoffs(existing) : []);
        const agentInput = {
          name: definition.name,
          model: toAgentModel(definition.model),
          system: definition.system,
          harness: definition.harness,
          description: draft.description,
          tools: definition.tools as AgentConfig["tools"],
          presentation: definition.presentation,
          ...(definition.callable_agent_versions !== undefined ? {
            callable_agents: definition.callable_agent_versions.map(({ agent_id, version }) => ({
              type: "agent" as const, id: agent_id, version,
            })),
          } : {}),
          skills: definition.skills?.map((skill) => ({
            skill_id: skill.skill_id,
            type: skill.type ?? "custom",
            ...(skill.version ? { version: skill.version } : {}),
          })),
          mcp_servers: definition.mcp_servers?.map((server) => ({
            name: server.name,
            type: server.type ?? "http",
            url: server.url,
            ...(server.allowed_tools ? { allowed_tools: server.allowed_tools } : {}),
            ...(server.denied_tools ? { denied_tools: server.denied_tools } : {}),
          })),
          metadata: {
            agent_package: {
              id: draft.id,
              revision: draft.revision,
              key: definition.key,
              ...(definition.callable_agent_versions !== undefined || savedHandoffs.length ? { callable_agent_versions: savedHandoffs } : {}),
              credential_requirements: draft.credential_requirements?.map((requirement) => requirement.key) ?? [],
            },
          },
        };
        // Target Packages are complete, reviewable desired state for the
        // Business fields they carry. Unlike a generic PATCH, an omitted
        // optional collection means the user removed it in the draft.
        const updateInput = {
          ...agentInput,
          description: draft.description ?? null,
          skills: agentInput.skills ?? [],
          mcp_servers: agentInput.mcp_servers ?? null,
          presentation: definition.presentation ?? null,
        };
        const agent = definition.update_target
          ? await deps.agents.update({
            tenantId,
            agentId: definition.update_target.agent_id,
            expectedVersion: definition.update_target.base_version,
            input: updateInput,
          })
          : await deps.agents.create({ tenantId, input: { ...agentInput, created_by: actor } });
        if (!definition.update_target) {
          await deps.registerPublishedAgentAccess?.({
            tenantId,
            agentId: agent.id,
            actor,
            visibility: draft.visibility ?? "private",
          });
          newlyCreatedAgentIds.push(agent.id);
        }
        created.push({ key: definition.key, agent });
      }

      const agentIdByKey = new Map(created.map(({ key: localKey, agent }) => [localKey, agent.id]));
      const finalAgents = await Promise.all(created.map(async ({ key: localKey, agent }) => {
        const definition = draft.agents.find((candidate) => candidate.key === localKey)!;
        if (!definition.callable_agents?.length) return { key: localKey, agent };
        const updated = await deps.agents.update({
          tenantId,
          agentId: agent.id,
          input: {
            callable_agents: definition.callable_agents.map((targetKey) => ({
              type: "agent" as const,
              id: agentIdByKey.get(targetKey)!,
              version: 1,
            })),
          },
        });
        return { key: localKey, agent: updated };
      }));

      const publication: AgentPackagePublication = {
        id: `pkgpub_${crypto.randomUUID()}`,
        package_id: draft.id,
        revision: draft.revision,
        status: "published",
        created_at: new Date().toISOString(),
        ...(actor ? { created_by: { type: actor.type, id: actor.id } } : {}),
        agents: finalAgents.map(({ key: localKey, agent }) => ({
          key: localKey,
          agent_id: agent.id,
          name: agent.name,
          version: agent.version,
        })),
      };
      await deps.kv.put(publicationStorageKey, JSON.stringify(publication));
      return c.json(publication, 201);
    } catch (error) {
      await Promise.all(newlyCreatedAgentIds.map((agentId) => deps.agents.delete({ tenantId, agentId }).catch(() => undefined)));
      if (error instanceof AgentVersionMismatchError) return c.json({ error: "The coordinator changed after review. Reopen and review the updated Agent version." }, 409);
      if (error instanceof AgentNotFoundError) return c.json({ error: "The coordinator is no longer available." }, 404);
      throw error;
    }
  });

  /**
   * Start an explicitly requested, restricted smoke-test Session after a
   * package has been published. The Console must supply a ready Environment;
   * the implementation deliberately decides the reduced runtime boundary.
   */
  app.post("/:id/test-sessions", async (c) => {
    if (!deps.startRestrictedTestSession && !deps.startRestrictedTestWorkflow) {
      return c.json({ error: "Restricted test sessions are not configured for this runtime." }, 501);
    }
    const tenantId = c.get("tenant_id");
    const packageId = c.req.param("id");
    const raw = await deps.kv.get(key(tenantId, packageId));
    if (!raw) return c.json({ error: "Agent package not found" }, 404);
    let draft: StoredDraft;
    try { draft = JSON.parse(raw) as StoredDraft; }
    catch { return c.json({ error: "Stored Agent package is invalid" }, 500); }
    const publicationRaw = await deps.kv.get(publicationKey(tenantId, packageId, draft.revision));
    if (!publicationRaw) return c.json({ error: "Publish this Agent package before starting a test Session." }, 409);
    let publication: AgentPackagePublication;
    try { publication = JSON.parse(publicationRaw) as AgentPackagePublication; }
    catch { return c.json({ error: "Stored Agent package publication is invalid" }, 500); }
    const body = await c.req.json().catch(() => null) as { environment_id?: unknown; prompt?: unknown; agent_key?: unknown } | null;
    if (!body || typeof body.environment_id !== "string" || !body.environment_id.trim()) {
      return c.json({ error: "environment_id is required" }, 400);
    }
    if (typeof body.prompt !== "string" || !body.prompt.trim()) return c.json({ error: "prompt is required" }, 400);
    if (body.prompt.length > 12_000) return c.json({ error: "prompt exceeds 12000 characters" }, 400);
    if (body.agent_key !== undefined && typeof body.agent_key !== "string") return c.json({ error: "agent_key must be a string" }, 400);
    try {
      const input = {
        tenantId,
        packageId,
        publication,
        agentKey: body.agent_key,
        environmentId: body.environment_id,
        prompt: body.prompt.trim(),
        actor: c.get("auth_actor"),
        idempotencyKey: c.req.header("idempotency-key")?.trim() || undefined,
      };
      if (deps.startRestrictedTestWorkflow) {
        const result = await deps.startRestrictedTestWorkflow(input);
        return c.json({ ...result, package_id: packageId, restricted: true }, 202);
      }
      const result = await deps.startRestrictedTestSession!(input);
      return c.json({ ...result, package_id: packageId, restricted: true }, 201);
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 422);
    }
  });

  app.put("/:id", async (c) => {
    const tenantId = c.get("tenant_id");
    const raw = await deps.kv.get(key(tenantId, c.req.param("id")));
    if (!raw) return c.json({ error: "Agent package not found" }, 404);
    const body = await c.req.json().catch(() => null);
    if (!isPackageInput(body)) return c.json({ error: "name, display_name, and agents are required" }, 400);
    const validation = validatePackage(body);
    if (!validation.valid) return c.json(validation, 422);
    try {
      const current = JSON.parse(raw) as StoredDraft;
      const draft: StoredDraft = {
        ...revisePackageDraft(current, body),
        tenant_id: current.tenant_id,
        created_by_type: current.created_by_type,
        created_by_id: current.created_by_id,
      };
      await deps.kv.put(key(tenantId, draft.id), JSON.stringify(draft));
      await deps.kv.put(revisionKey(tenantId, draft.id, draft.revision), JSON.stringify(draft));
      return c.json(toApi(draft));
    } catch { return c.json({ error: "Stored Agent package is invalid" }, 500); }
  });

  app.get("/:id/revisions/:revision", async (c) => {
    const revision = Number(c.req.param("revision"));
    if (!Number.isInteger(revision) || revision < 1) return c.json({ error: "revision must be a positive integer" }, 400);
    const raw = await deps.kv.get(revisionKey(c.get("tenant_id"), c.req.param("id"), revision));
    if (!raw) return c.json({ error: "Agent package revision not found" }, 404);
    try { return c.json(toApi(JSON.parse(raw) as StoredDraft)); }
    catch { return c.json({ error: "Stored Agent package is invalid" }, 500); }
  });

  app.get("/:id", async (c) => {
    const raw = await deps.kv.get(key(c.get("tenant_id"), c.req.param("id")));
    if (!raw) return c.json({ error: "Agent package not found" }, 404);
    try { return c.json(toApi(JSON.parse(raw) as StoredDraft)); }
    catch { return c.json({ error: "Stored Agent package is invalid" }, 500); }
  });

  return app;
}

function toAgentModel(model: AgentPackageInput["agents"][number]["model"]): AgentConfig["model"] {
  if (typeof model === "string") return model;
  // Package manifests permit a provider-specific speed string. OMA's Agent
  // runtime currently recognizes only these two values, so preserve the id
  // and omit an unsupported hint rather than creating an invalid Agent.
  return model.speed === "standard" || model.speed === "fast"
    ? { id: model.id, speed: model.speed }
    : { id: model.id };
}

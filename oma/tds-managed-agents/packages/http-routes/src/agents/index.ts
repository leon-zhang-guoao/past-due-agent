// Agents — full CRUD with AMA-shape envelope.
//
// Sourced from apps/main/src/routes/agents.ts pre-extract: same AMA shape,
// same `_oma:` envelope, same multiagent → callable_agents transform,
// same field acceptance (no silent body field drops).
//
// Differences vs CF:
//   - validateModel + validateAgentLimits have to be plumbed in by the
//     runtime (services.modelCards isn't on the runtime-agnostic
//     RouteServices because main-node doesn't ship a model_cards-store
//     yet); we accept any model id and skip the cap check.
//   - The DELETE-on-active-sessions check uses sql directly since
//     services.sessions.hasActiveByAgent isn't on the abstract service
//     in the Node port either.

import { Hono } from "hono";
import {
  validateHarnessAgentConfiguration,
  type AgentConfig,
} from "@open-managed-agents/shared";
import {
  AgentNotFoundError,
  AgentVersionMismatchError,
} from "@open-managed-agents/agents-store";
import type { RouteServicesArg } from "../types";
import { resolveServices } from "../types";

interface Vars {
  Variables: {
    tenant_id: string;
    user_id?: string;
    auth_actor?: NonNullable<AgentConfig["created_by"]>;
  };
}

const REDACTED_SECRET = "[REDACTED]";

/** Agent snapshots are returned to the Console for history and comparison.
 * Keep their shape useful while never serializing direct MCP credentials. */
export function redactMcpServers(
  servers: AgentConfig["mcp_servers"],
): AgentConfig["mcp_servers"] {
  return servers?.map((server) => ({
    ...server,
    ...(server.authorization_token ? { authorization_token: REDACTED_SECRET } : {}),
    ...(server.stdio?.env
      ? {
          stdio: {
            ...server.stdio,
            env: Object.fromEntries(
              Object.keys(server.stdio.env).map((name) => [name, REDACTED_SECRET]),
            ),
          },
        }
      : {}),
  }));
}

/** The Console sends an existing configuration back when an Agent is edited.
 * Preserve a direct legacy credential when its redacted placeholder is
 * unchanged; a real replacement value still takes effect. */
function restoreRedactedMcpServers(
  existing: AgentConfig["mcp_servers"],
  incoming: AgentConfig["mcp_servers"] | null | undefined,
): AgentConfig["mcp_servers"] | null | undefined {
  if (!incoming) return incoming;
  const existingByName = new Map((existing ?? []).map((server) => [server.name, server]));
  return incoming.map((server) => {
    const prior = existingByName.get(server.name);
    const authorizationToken = server.authorization_token === REDACTED_SECRET
      ? prior?.authorization_token
      : server.authorization_token;
    const env = server.stdio?.env && prior?.stdio?.env
      ? Object.fromEntries(Object.entries(server.stdio.env).map(([name, value]) => [
          name,
          value === REDACTED_SECRET ? prior.stdio?.env?.[name] ?? value : value,
        ]))
      : server.stdio?.env;
    return {
      ...server,
      ...(authorizationToken ? { authorization_token: authorizationToken } : {}),
      ...(server.stdio && env ? { stdio: { ...server.stdio, env } } : {}),
    };
  });
}

function formatAgent(agent: AgentConfig) {
  const model =
    !agent.model || typeof agent.model === "string"
      ? { id: agent.model || "", speed: "standard" as const }
      : { id: agent.model.id, speed: agent.model.speed || ("standard" as const) };

  // OMA-only fields nest under `_oma:` so AMA SDK consumers ignore them
  // while OMA tooling can read the platform extensions.
  const oma: Record<string, unknown> = {};
  if (agent.aux_model) {
    oma.aux_model =
      typeof agent.aux_model === "string"
        ? { id: agent.aux_model, speed: "standard" as const }
        : { id: agent.aux_model.id, speed: agent.aux_model.speed || ("standard" as const) };
  }
  if (agent.harness) oma.harness = agent.harness;
  if (agent.harness_config) oma.harness_config = agent.harness_config;
  if (agent.runtime_binding) oma.runtime_binding = agent.runtime_binding;
  if (agent.appendable_prompts && agent.appendable_prompts.length > 0) {
    oma.appendable_prompts = agent.appendable_prompts;
  }

  const callable = agent.callable_agents ?? [];
  const multiagent =
    callable.length > 0
      ? {
          type: "coordinator" as const,
          agents: callable.map((c) => ({
            type: "agent" as const,
            id: c.id,
            version: c.version ?? 1,
          })),
        }
      : null;

  const {
    aux_model: _aux,
    harness: _harness,
    harness_config: _harnessConfig,
    runtime_binding: _rb,
    appendable_prompts: _ap,
    callable_agents: _ca,
    notification_destinations: _legacyNotificationDestinations,
    ...rest
  } = agent;

  return {
    type: "agent" as const,
    ...rest,
    // Older platform-conformance Agents predate creator stamping. Their
    // immutable ownership marker is sufficient to identify the source without
    // guessing from a display name.
    ...(rest.created_by ? {} : isEvalRunnerAgent(rest) ? {
      created_by: { type: "app" as const, id: "oma_eval_runner", name: "OMA Eval Runner" },
    } : {}),
    model,
    system: agent.system || null,
    description: agent.description || null,
    skills: agent.skills || [],
    mcp_servers: redactMcpServers(agent.mcp_servers) || [],
    multiagent,
    callable_agents: callable,
    metadata: agent.metadata || {},
    archived_at: agent.archived_at || null,
    ...(Object.keys(oma).length > 0 ? { _oma: oma } : {}),
  };
}

function isEvalRunnerAgent(agent: Pick<AgentConfig, "metadata">): boolean {
  const evaluation = agent.metadata?.evaluation;
  return !!evaluation && typeof evaluation === "object" && !Array.isArray(evaluation)
    && (evaluation as { ownership?: unknown }).ownership === "scenario_owned";
}

function toApiAgent(row: AgentConfig & { tenant_id?: string }) {
  const { tenant_id: _t, ...rest } = row;
  return formatAgent(rest);
}

function multiagentToCallableAgents(
  multiagent: unknown,
): { list: AgentConfig["callable_agents"]; error?: string } {
  if (multiagent === null || multiagent === undefined) return { list: undefined };
  if (typeof multiagent !== "object")
    return { list: [], error: "multiagent must be an object" };
  const m = multiagent as { type?: string; agents?: unknown };
  if (m.type !== "coordinator")
    return { list: [], error: `multiagent.type must be "coordinator"` };
  if (!Array.isArray(m.agents))
    return { list: [], error: "multiagent.agents must be an array" };
  const out: NonNullable<AgentConfig["callable_agents"]> = [];
  for (const entry of m.agents) {
    if (typeof entry === "string") {
      out.push({ type: "agent", id: entry, version: 1 });
      continue;
    }
    if (entry && typeof entry === "object") {
      const e = entry as { type?: string; id?: string; version?: number };
      if (e.type === "self") {
        return { list: [], error: `multiagent.agents: {"type":"self"} is not yet supported` };
      }
      if (e.type === "agent" && typeof e.id === "string") {
        out.push({
          type: "agent",
          id: e.id,
          version: typeof e.version === "number" ? e.version : 1,
        });
        continue;
      }
    }
    return { list: [], error: `multiagent.agents: invalid roster entry ${JSON.stringify(entry)}` };
  }
  return { list: out };
}

export interface AgentRoutesDeps {
  services: RouteServicesArg;
  /** Optional authorization boundary. Node injects workspace RBAC + ownership. */
  authorizeAgent?: (input: {
    tenantId: string;
    actor: NonNullable<AgentConfig["created_by"]> | undefined;
    action: "agent.create" | "agent.update" | "agent.archive" | "agent.delete";
    createdBy?: NonNullable<AgentConfig["created_by"]>;
  }) => Promise<boolean>;
  /**
   * Enables the Anthropic Managed Agents request contract for this route
   * bundle. Kept opt-in so self-hosted Node can evolve independently from
   * other runtime deployments.
   */
  anthropicSdkCompat?: boolean;
  /** Optional model card validation. CF passes a function backed by
   *  services.modelCards; Node passes nothing → validation skipped. */
  validateModel?: (
    tenantId: string,
    model: string | { id: string; speed?: string },
  ) => Promise<{ valid: boolean; error?: string }>;
  /** Optional field-size cap check. CF passes apps/main/src/lib/limits;
   *  Node currently passes nothing. */
  validateAgentLimits?: (body: unknown) => { ok: boolean; error?: string };
  /** Active-sessions guard for DELETE — true means "refuse with 409". */
  hasActiveSessionsByAgent?: (
    tenantId: string,
    agentId: string,
  ) => Promise<boolean>;
  /** Active-evals guard for DELETE — CF blocks while runs target this
   *  agent. Node returns false (no eval runner yet). */
  hasActiveEvalsByAgent?: (
    tenantId: string,
    agentId: string,
  ) => Promise<boolean>;
}

export function buildAgentRoutes(deps: AgentRoutesDeps) {
  const app = new Hono<Vars>();
  const authorizationError = (action: "agent.create" | "agent.update" | "agent.archive" | "agent.delete") => ({
    error: {
      code: "resource_not_owned",
      message: action === "agent.delete"
        ? "Only the creator or a workspace Admin or Owner can delete this agent."
        : action === "agent.update" || action === "agent.archive"
          ? "Only the creator or a workspace Operator, Admin, or Owner can update this agent."
          : "You do not have permission to create agents in this workspace.",
      resource_type: "agent",
      action: action.slice("agent.".length),
    },
  });

  // POST /v1/agents — create
  app.post("/", async (c) => {
    const services = resolveServices(deps.services, c);
    const raw = await c.req.json<{
      name: string;
      model: string | { id: string; speed?: "standard" | "fast" };
      system?: string;
      tools?: AgentConfig["tools"];
      notification_destinations?: AgentConfig["notification_destinations"];
      notification_allowed_email_domains?: AgentConfig["notification_allowed_email_domains"];
      description?: string;
      mcp_servers?: AgentConfig["mcp_servers"];
      skills?: AgentConfig["skills"];
      callable_agents?: AgentConfig["callable_agents"];
      multiagent?: { type: "coordinator"; agents: unknown[] } | null;
      metadata?: Record<string, unknown>;
      presentation?: AgentConfig["presentation"];
      harness?: string;
      enable_general_subagent?: boolean;
      _oma?: {
        aux_model?: string | { id: string; speed?: "standard" | "fast" };
        harness?: string;
        harness_config?: AgentConfig["harness_config"];
        runtime_binding?: AgentConfig["runtime_binding"];
        appendable_prompts?: string[];
      };
    }>();

    const ma = multiagentToCallableAgents(raw.multiagent);
    if (ma.error) return c.json({ error: ma.error }, 422);

    const body = {
      ...raw,
      callable_agents: ma.list ?? raw.callable_agents,
      aux_model: raw._oma?.aux_model,
      harness: raw._oma?.harness ?? raw.harness,
      harness_config: raw._oma?.harness_config,
      runtime_binding: raw._oma?.runtime_binding,
      appendable_prompts: raw._oma?.appendable_prompts,
    };

    if (!body.name) return c.json({ error: "name is required" }, 400);
    if (!body.runtime_binding && !body.model) {
      return c.json({ error: "model is required for cloud agents" }, 400);
    }
    const harnessError = validateHarnessAgentConfiguration(body);
    if (harnessError) return c.json({ error: harnessError }, 422);

    if (deps.validateAgentLimits) {
      const limitCheck = deps.validateAgentLimits(body);
      if (!limitCheck.ok) return c.json({ error: limitCheck.error }, 400);
    }

    const tenantId = c.var.tenant_id;
    if (deps.authorizeAgent && !(await deps.authorizeAgent({ tenantId, actor: c.var.auth_actor, action: "agent.create" }))) {
      return c.json(authorizationError("agent.create"), 403);
    }
    const isLocalRuntime = !!body.runtime_binding;
    if (!isLocalRuntime && deps.validateModel) {
      const r = await deps.validateModel(tenantId, body.model);
      if (!r.valid) return c.json({ error: r.error }, 400);
      if (body.aux_model !== undefined) {
        const aux = body.aux_model ?? body.model;
        const ar = await deps.validateModel(tenantId, aux);
        if (!ar.valid) return c.json({ error: `aux_model: ${ar.error}` }, 400);
      }
    }

    const row = await services.agents.create({
      tenantId,
      input: {
        name: body.name,
        model: body.model ?? "",
        system: body.system,
        tools: body.tools,
        notification_destinations: body.notification_destinations,
        notification_allowed_email_domains: body.notification_allowed_email_domains,
        harness: body.harness,
        harness_config: body.harness_config,
        description: body.description,
        created_by: c.var.auth_actor,
        mcp_servers: body.mcp_servers,
        skills: body.skills,
        callable_agents: body.callable_agents,
        metadata: body.metadata,
        aux_model: body.aux_model,
        appendable_prompts: body.appendable_prompts,
        runtime_binding: body.runtime_binding,
        presentation: body.presentation,
        enable_general_subagent: (body as { enable_general_subagent?: boolean })
          .enable_general_subagent,
      },
    });
    return c.json(toApiAgent(row), 201);
  });

  // GET /v1/agents — cursor-paginated list
  app.get("/", async (c) => {
    const services = resolveServices(deps.services, c);
    const limitStr = c.req.query("limit");
    const limit = limitStr ? Math.min(Math.max(1, Number(limitStr)), 100) : 50;
    const pageToken = c.req.query("page");
    const cursorToken = c.req.query("cursor");
    if (deps.anthropicSdkCompat && pageToken !== undefined && cursorToken !== undefined) {
      return c.json({ error: "Specify either page or cursor, not both" }, 400);
    }
    const cursor = pageToken ?? cursorToken ?? undefined;
    const includeArchivedRaw = c.req.query("include_archived");
    const includeArchived = includeArchivedRaw === "true";
    const q = c.req.query("q") ?? undefined;
    const harness = c.req.query("harness")?.trim() || undefined;
    const model = c.req.query("model")?.trim() || undefined;
    const orderRaw = c.req.query("order");
    if (orderRaw !== undefined && orderRaw !== "asc" && orderRaw !== "desc") {
      return c.json({ error: "order must be asc or desc" }, 400);
    }

    // status: enum filter on archive state. Whitelist strictly — any
    // unknown value is a 400, NOT a silent fallback to "any". Allowing
    // arbitrary strings here would mask client bugs (typo'd "active "
    // returning every row looks like a feature).
    const statusRaw = c.req.query("status");
    let status: "active" | "archived" | "any" | undefined;
    if (statusRaw !== undefined) {
      if (statusRaw === "active" || statusRaw === "archived" || statusRaw === "any") {
        status = statusRaw;
      } else {
        return c.json(
          {
            error: {
              type: "invalid_request_error",
              code: "invalid_status",
              message: `Invalid status '${statusRaw}'; expected one of active|archived|any.`,
            },
          },
          400,
        );
      }
    }

    // created_after / created_before: ISO timestamps → epoch ms. Reject
    // unparseable values explicitly so the client knows it's a malformed
    // request, not just "no results".
    const parseMs = (
      raw: string | undefined,
      field: string,
    ): { value: number | undefined; err?: Response } => {
      if (raw === undefined) return { value: undefined };
      const ms = Date.parse(raw);
      if (Number.isNaN(ms)) {
        return {
          value: undefined,
          err: c.json(
            {
              error: {
                type: "invalid_request_error",
                code: "invalid_timestamp",
                message: `Invalid ${field} '${raw}'; expected ISO-8601 timestamp.`,
              },
            },
            400,
          ),
        };
      }
      return { value: ms };
    };
    const createdAfterRes = parseMs(c.req.query("created_after"), "created_after");
    if (createdAfterRes.err) return createdAfterRes.err;
    const createdBeforeRes = parseMs(c.req.query("created_before"), "created_before");
    if (createdBeforeRes.err) return createdBeforeRes.err;

    const page = await services.agents.listPage({
      tenantId: c.var.tenant_id,
      limit,
      ...(cursor ? { cursor } : {}),
      // Prefer the new `status` filter. Keep includeArchived as a back-
      // compat fallback (used by older console builds that only know the
      // checkbox). The service layer maps includeArchived→status when
      // status is unset, so passing both is fine.
      ...(status !== undefined ? { status } : {}),
      ...(includeArchivedRaw !== undefined ? { includeArchived } : {}),
      ...(q ? { q } : {}),
      ...(harness ? { harness } : {}),
      ...(model ? { model } : {}),
      ...(createdAfterRes.value !== undefined
        ? { createdAfter: createdAfterRes.value }
        : {}),
      ...(createdBeforeRes.value !== undefined
        ? { createdBefore: createdBeforeRes.value }
        : {}),
    });
    const items = [...page.items];
    if (orderRaw === "asc") {
      items.sort((a, b) => {
        const created = a.created_at.localeCompare(b.created_at);
        return created !== 0 ? created : a.id.localeCompare(b.id);
      });
    }
    return c.json({
      data: items.map(toApiAgent),
      ...(deps.anthropicSdkCompat ? { next_page: page.nextCursor ?? null } : {}),
      ...(page.nextCursor ? { next_cursor: page.nextCursor } : {}),
      has_more: !!page.nextCursor,
    });
  });

  // GET /v1/agents/:id — get
  app.get("/:id", async (c) => {
    const services = resolveServices(deps.services, c);
    const row = await services.agents.get({
      tenantId: c.var.tenant_id,
      agentId: c.req.param("id"),
    });
    if (!row) return c.json({ error: "Agent not found" }, 404);
    const requestedVersion = c.req.query("version");
    if (deps.anthropicSdkCompat && requestedVersion !== undefined) {
      const version = Number(requestedVersion);
      if (!Number.isInteger(version) || version < 1) {
        return c.json({ error: "Version not found" }, 404);
      }
      if (version === row.version) return c.json(toApiAgent(row));
      const historical = await services.agents.getVersion({
        tenantId: c.var.tenant_id,
        agentId: row.id,
        version,
      });
      if (!historical) return c.json({ error: "Version not found" }, 404);
      return c.json(formatAgent(historical.snapshot));
    }
    return c.json(toApiAgent(row));
  });

  // POST/PUT /v1/agents/:id — update
  const updateAgent = async (
    c: import("hono").Context<Vars, "/:id">,
  ): Promise<Response> => {
    const services = resolveServices(deps.services, c);
    const id = c.req.param("id");
    const tenantId = c.var.tenant_id;
    const existing = await services.agents.get({ tenantId, agentId: id });
    if (!existing) return c.json({ error: "Agent not found" }, 404);
    if (deps.authorizeAgent && !(await deps.authorizeAgent({ tenantId, actor: c.var.auth_actor, action: "agent.update", createdBy: existing.created_by }))) return c.json(authorizationError("agent.update"), 403);

    const raw = (await c.req.json()) as {
      name?: string;
      model?: string | { id: string; speed?: "standard" | "fast" };
      system?: string | null;
      tools?: AgentConfig["tools"];
      notification_destinations?: AgentConfig["notification_destinations"] | null;
      notification_allowed_email_domains?: AgentConfig["notification_allowed_email_domains"] | null;
      description?: string | null;
      mcp_servers?: AgentConfig["mcp_servers"] | null;
      skills?: AgentConfig["skills"] | null;
      callable_agents?: AgentConfig["callable_agents"] | null;
      multiagent?: { type: "coordinator"; agents: unknown[] } | null;
      metadata?: Record<string, unknown>;
      presentation?: AgentConfig["presentation"] | null;
      version?: number;
      harness?: string;
      enable_general_subagent?: boolean;
      _oma?: {
        aux_model?: string | { id: string; speed?: "standard" | "fast" } | null;
        harness?: string;
        harness_config?: AgentConfig["harness_config"] | null;
        runtime_binding?: AgentConfig["runtime_binding"] | null;
        appendable_prompts?: string[] | null;
      };
    };

    let callableAgents: AgentConfig["callable_agents"] | null | undefined;
    if (raw.multiagent === null) {
      callableAgents = null;
    } else if (raw.multiagent !== undefined) {
      const ma = multiagentToCallableAgents(raw.multiagent);
      if (ma.error) return c.json({ error: ma.error }, 422);
      callableAgents = ma.list;
    } else if (raw.callable_agents !== undefined) {
      callableAgents = raw.callable_agents;
    }

    const body = {
      ...raw,
      callable_agents: callableAgents,
      aux_model: raw._oma?.aux_model,
      harness: raw._oma?.harness ?? raw.harness,
      harness_config: raw._oma?.harness_config,
      runtime_binding: raw._oma?.runtime_binding,
      appendable_prompts: raw._oma?.appendable_prompts,
    };

    if (deps.validateAgentLimits) {
      const limitCheck = deps.validateAgentLimits(body);
      if (!limitCheck.ok) return c.json({ error: limitCheck.error }, 400);
    }

    const effectiveBinding =
      body.runtime_binding === null
        ? null
        : (body.runtime_binding ?? existing.runtime_binding);
    const isLocalRuntime = !!effectiveBinding;
    const harnessError = validateHarnessAgentConfiguration({
      harness: body.harness ?? existing.harness,
      tools: body.tools ?? existing.tools,
      mcp_servers:
        body.mcp_servers === null
          ? []
          : (body.mcp_servers ?? existing.mcp_servers),
      callable_agents:
        body.callable_agents === null
          ? []
          : (body.callable_agents ?? existing.callable_agents),
      enable_general_subagent:
        body.enable_general_subagent ?? existing.enable_general_subagent,
    });
    if (harnessError) return c.json({ error: harnessError }, 422);

    if (!isLocalRuntime && deps.validateModel && body.model !== undefined) {
      const eff = body.model ?? existing.model;
      const r = await deps.validateModel(tenantId, eff);
      if (!r.valid) return c.json({ error: r.error }, 400);
    }
    if (!isLocalRuntime && deps.validateModel && body.aux_model !== undefined) {
      const aux =
        body.aux_model === null ? undefined : (body.aux_model ?? existing.aux_model);
      if (aux !== undefined) {
        const ar = await deps.validateModel(tenantId, aux);
        if (!ar.valid) return c.json({ error: `aux_model: ${ar.error}` }, 400);
      }
    }

    try {
      const row = await services.agents.update({
        tenantId,
        agentId: id,
        expectedVersion: body.version,
        input: {
          name: body.name,
          model: body.model,
          system: body.system,
          tools: body.tools,
          notification_destinations: body.notification_destinations,
          notification_allowed_email_domains: body.notification_allowed_email_domains,
          harness: body.harness,
          harness_config: body.harness_config,
          description: body.description,
          mcp_servers: restoreRedactedMcpServers(existing.mcp_servers, body.mcp_servers),
          skills: body.skills,
          callable_agents: body.callable_agents,
          metadata: body.metadata,
          aux_model: body.aux_model,
          appendable_prompts: body.appendable_prompts,
          runtime_binding: body.runtime_binding,
          presentation: body.presentation,
          enable_general_subagent: (body as { enable_general_subagent?: boolean })
            .enable_general_subagent,
        },
      });
      return c.json(toApiAgent(row));
    } catch (err) {
      if (err instanceof AgentVersionMismatchError) {
        return c.json(
          { error: "Version mismatch. Agent has been updated since you last read it." },
          409,
        );
      }
      if (err instanceof AgentNotFoundError) {
        return c.json({ error: "Agent not found" }, 404);
      }
      throw err;
    }
  };
  app.post("/:id", updateAgent);
  app.put("/:id", updateAgent);

  // GET /v1/agents/:id/versions — list all versions
  app.get("/:id/versions", async (c) => {
    const services = resolveServices(deps.services, c);
    const id = c.req.param("id");
    const tenantId = c.var.tenant_id;
    const exists = await services.agents.get({ tenantId, agentId: id });
    if (!exists) return c.json({ error: "Agent not found" }, 404);
    const versions = await services.agents.listVersions({ tenantId, agentId: id });
    const data = versions
      .map((v) => formatAgent(v.snapshot))
      .sort((a, b) => a.version - b.version);
    return c.json({ data });
  });

  // GET /v1/agents/:id/versions/:version
  app.get("/:id/versions/:version", async (c) => {
    const services = resolveServices(deps.services, c);
    const id = c.req.param("id");
    const v = parseInt(c.req.param("version"), 10);
    if (Number.isNaN(v)) return c.json({ error: "Version not found" }, 404);
    const row = await services.agents.getVersion({
      tenantId: c.var.tenant_id,
      agentId: id,
      version: v,
    });
    if (!row) return c.json({ error: "Version not found" }, 404);
    return c.json(formatAgent(row.snapshot));
  });

  // POST /v1/agents/:id/archive
  app.post("/:id/archive", async (c) => {
    const services = resolveServices(deps.services, c);
    try {
      const existing = await services.agents.get({ tenantId: c.var.tenant_id, agentId: c.req.param("id") });
      if (!existing) return c.json({ error: "Agent not found" }, 404);
      if (deps.authorizeAgent && !(await deps.authorizeAgent({ tenantId: c.var.tenant_id, actor: c.var.auth_actor, action: "agent.archive", createdBy: existing.created_by }))) return c.json(authorizationError("agent.archive"), 403);
      const row = await services.agents.archive({
        tenantId: c.var.tenant_id,
        agentId: c.req.param("id"),
      });
      return c.json(toApiAgent(row));
    } catch (err) {
      if (err instanceof AgentNotFoundError) {
        return c.json({ error: "Agent not found" }, 404);
      }
      throw err;
    }
  });

  // DELETE /v1/agents/:id
  app.delete("/:id", async (c) => {
    const services = resolveServices(deps.services, c);
    const id = c.req.param("id");
    const tenantId = c.var.tenant_id;
    const existing = await services.agents.get({ tenantId, agentId: id });
    if (!existing) return c.json({ error: "Agent not found" }, 404);
    if (deps.authorizeAgent && !(await deps.authorizeAgent({ tenantId, actor: c.var.auth_actor, action: "agent.delete", createdBy: existing.created_by }))) return c.json(authorizationError("agent.delete"), 403);

    if (deps.hasActiveSessionsByAgent) {
      const has = await deps.hasActiveSessionsByAgent(tenantId, id);
      if (has) {
        return c.json(
          {
            error:
              "Cannot delete agent with active sessions. Archive or delete sessions first.",
          },
          409,
        );
      }
    }

    if (deps.hasActiveEvalsByAgent) {
      const has = await deps.hasActiveEvalsByAgent(tenantId, id);
      if (has) {
        return c.json(
          {
            error:
              "Cannot delete agent with active eval runs. Wait for them to finish first.",
          },
          409,
        );
      }
    }

    await services.agents.delete({ tenantId, agentId: id });
    return c.json({ type: "agent_deleted", id });
  });

  return app;
}

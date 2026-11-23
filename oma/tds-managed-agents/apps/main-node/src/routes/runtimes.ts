import { Hono } from "hono";
import {
  mintApiKeyOnStorage,
  sha256Hex,
  type ApiKeyStorage,
  type RouteServices,
} from "@open-managed-agents/http-routes";
import type { AgentConfig } from "@open-managed-agents/shared";
import type { BranchBaselineFile } from "@open-managed-agents/http-routes";
import type {
  OnPremRuntimeAgentRecord,
  OnPremRuntimeRecord,
  OnPremRuntimeWorkRecord,
} from "../lib/on-prem-runtime-registry.js";

type Vars = { tenant_id: string; user_id?: string };

export interface RuntimeRegistry {
  enroll(input: {
    tenantId: string;
    runtimeId: string;
    machineId: string;
    hostname: string;
    os: string;
    connectorVersion: string;
    metadata?: Record<string, unknown>;
  }): Promise<OnPremRuntimeRecord>;
  heartbeat(input: {
    tenantId: string;
    runtimeId: string;
    hostname?: string;
    os?: string;
    connectorVersion?: string;
    status?: "online" | "offline";
    lastError?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<OnPremRuntimeRecord | null>;
  replaceAgents(input: {
    tenantId: string;
    runtimeId: string;
    agents: RuntimeAgentInput[];
  }): Promise<OnPremRuntimeAgentRecord[]>;
  list(input: { tenantId: string }): Promise<OnPremRuntimeRecord[]>;
  get(input: { tenantId: string; runtimeId: string }): Promise<OnPremRuntimeRecord | null>;
  listAgents(input: { tenantId: string; runtimeId: string }): Promise<OnPremRuntimeAgentRecord[]>;
  enqueueWork(input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    message: Record<string, unknown>;
  }): Promise<OnPremRuntimeWorkRecord>;
  pollWork(input: { tenantId: string; runtimeId: string }): Promise<OnPremRuntimeWorkRecord | null>;
  appendWorkEvent(input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    event: unknown;
  }): Promise<OnPremRuntimeWorkRecord | null>;
  completeWork(input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    ok: boolean;
    error?: string | null;
  }): Promise<OnPremRuntimeWorkRecord | null>;
}

export interface RuntimePairingStore {
  mintConnectCode(input: {
    code: string;
    userId: string;
    tenantId: string;
    state: string;
    expiresAt: number;
  }): Promise<void>;
  consumeConnectCode(input: {
    code: string;
    state: string;
    now: number;
  }): Promise<{ userId: string; tenantId: string } | "missing" | "used" | "expired" | "state_mismatch">;
  storeRuntimeToken(input: {
    id: string;
    runtimeId: string;
    tokenHash: string;
    userId: string;
    createdAt: number;
  }): Promise<void>;
  authenticateRuntimeToken(input: {
    tokenHash: string;
  }): Promise<{ runtimeId: string; userId: string } | null>;
  listMemberships(input: {
    userId: string;
    fallbackTenantId: string;
  }): Promise<Array<{ tenantId: string; name: string; role: string }>>;
}

export interface RuntimeRouteDeps {
  registry: RuntimeRegistry;
  pairing?: RuntimePairingStore;
  apiKeys?: ApiKeyStorage;
  services?: RouteServices;
  sessionSecrets?: { get(input: { tenantId: string; sessionId: string; resourceId: string }): Promise<string | null> };
  readBranchBaseline?: (input: { tenantId: string; sessionId: string }) => Promise<BranchBaselineFile[]>;
  ids?: { runtimeId(): string };
  codes?: { code(): string };
  tokens?: { token(): string; tokenId(): string };
  workIds?: { workId(): string };
  onWorkEvent?: (input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    event: unknown;
  }) => Promise<void>;
  onWorkCompleted?: (input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    ok: boolean;
    error?: string | null;
  }) => Promise<void>;
  /**
   * Resolve the complete, version-pinned custom Skill packages selected on
   * an ACP-proxy agent. The daemon receives the returned bytes only after
   * its machine token has been bound to the session's runtime below.
   */
  getSkillFiles?: (input: {
    tenantId: string;
    agent: AgentConfig;
  }) => Promise<Array<{
    skillId: string;
    skillName: string;
    files: Array<{ filename: string; bytes: Uint8Array }>;
  }>>;
}

const CODE_TTL_SECONDS = 5 * 60;

interface RuntimeAgentInput {
  id: string;
  label?: string | null;
  command: string;
  args?: string[];
  cwd?: string | null;
  version?: string | null;
  path?: string | null;
  available?: boolean;
  metadata?: Record<string, unknown>;
}

export function buildRuntimeRoutes(deps: RuntimeRouteDeps) {
  const app = new Hono<{ Variables: Vars }>();

  app.post("/connect-runtime", async (c) => {
    if (!deps.pairing) return c.json({ error: "runtime pairing not configured" }, 501);
    const userId = c.get("user_id");
    const tenantId = c.get("tenant_id");
    if (!userId || !tenantId) return c.json({ error: "unauthorized" }, 401);

    const body = await readJson(c.req.raw);
    const state = stringField(body, "state");
    if (!state || state.length < 8) {
      return c.json({ error: requestError("invalid_runtime_connect_state", "state is required") }, 400);
    }

    const code = deps.codes?.code() ?? randomHex(16);
    const expiresAt = Math.floor(Date.now() / 1000) + CODE_TTL_SECONDS;
    await deps.pairing.mintConnectCode({
      code,
      userId,
      tenantId,
      state,
      expiresAt,
    });
    return c.json({ code, expires_at: expiresAt });
  });

  app.get("/", async (c) => {
    const tenantId = c.get("tenant_id");
    const records = await deps.registry.list({ tenantId });
    const runtimes = [];
    for (const runtime of records) {
      const agents = await deps.registry.listAgents({ tenantId, runtimeId: runtime.id });
      runtimes.push(toConsoleRuntime(runtime, agents));
    }
    return c.json({ runtimes, data: runtimes });
  });

  app.post("/enroll", async (c) => {
    const body = await readJson(c.req.raw);
    const machineId = stringField(body, "machine_id");
    const hostname = stringField(body, "hostname");
    const os = stringField(body, "os");
    if (!machineId || !hostname || !os) {
      return c.json({
        error: requestError(
          "invalid_runtime_enrollment",
          "machine_id, hostname, and os are required",
        ),
      }, 400);
    }
    const runtime = await deps.registry.enroll({
      tenantId: c.get("tenant_id"),
      runtimeId: stringField(body, "runtime_id") ?? deps.ids?.runtimeId() ?? `rt_${crypto.randomUUID()}`,
      machineId,
      hostname,
      os,
      connectorVersion: stringField(body, "connector_version") ?? "unknown",
      metadata: objectField(body, "metadata"),
    });
    return c.json({ runtime }, 201);
  });

  app.get("/:runtimeId", async (c) => {
    const tenantId = c.get("tenant_id");
    const runtimeId = c.req.param("runtimeId");
    const runtime = await deps.registry.get({ tenantId, runtimeId });
    if (!runtime) return c.json({ error: "Runtime not found" }, 404);
    const agents = await deps.registry.listAgents({ tenantId, runtimeId });
    return c.json({ runtime: toConsoleRuntime(runtime, agents), agents });
  });

  app.get("/:runtimeId/agents", async (c) => {
    const tenantId = c.get("tenant_id");
    const runtimeId = c.req.param("runtimeId");
    const runtime = await deps.registry.get({ tenantId, runtimeId });
    if (!runtime) return c.json({ error: "Runtime not found" }, 404);
    const agents = await deps.registry.listAgents({ tenantId, runtimeId });
    return c.json({ agents, data: agents });
  });

  app.post("/:runtimeId/heartbeat", async (c) => {
    const body = await readJson(c.req.raw);
    const status = body.status === "offline" ? "offline" : "online";
    const runtime = await deps.registry.heartbeat({
      tenantId: c.get("tenant_id"),
      runtimeId: c.req.param("runtimeId"),
      hostname: stringField(body, "hostname") ?? undefined,
      os: stringField(body, "os") ?? undefined,
      connectorVersion: stringField(body, "connector_version") ?? undefined,
      status,
      lastError: stringField(body, "last_error"),
      metadata: objectField(body, "metadata"),
    });
    if (!runtime) return c.json({ error: "Runtime not found" }, 404);
    return c.json({ runtime });
  });

  app.post("/:runtimeId/capabilities", async (c) => {
    const body = await readJson(c.req.raw);
    const rawAgents = Array.isArray(body.agents) ? body.agents : null;
    if (!rawAgents) {
      return c.json({
        error: requestError(
          "invalid_runtime_capabilities",
          "agents must be an array",
        ),
      }, 400);
    }
    const agents: RuntimeAgentInput[] = [];
    for (const raw of rawAgents) {
      const agent = parseAgentInput(raw);
      if (!agent) {
        return c.json({
          error: requestError(
            "invalid_runtime_agent",
            "each agent requires id and command",
          ),
        }, 400);
      }
      agents.push(agent);
    }
    const tenantId = c.get("tenant_id");
    const runtimeId = c.req.param("runtimeId");
    const runtime = await deps.registry.get({ tenantId, runtimeId });
    if (!runtime) return c.json({ error: "Runtime not found" }, 404);
    const storedAgents = await deps.registry.replaceAgents({
      tenantId,
      runtimeId,
      agents,
    });
    return c.json({ agents: storedAgents, data: storedAgents });
  });

  app.post("/:runtimeId/work", async (c) => {
    const body = await readJson(c.req.raw);
    const message = objectField(body, "message");
    if (!message || typeof message.type !== "string") {
      return c.json({
        error: requestError(
          "invalid_runtime_work",
          "message with string type is required",
        ),
      }, 400);
    }
    const tenantId = c.get("tenant_id");
    const runtimeId = c.req.param("runtimeId");
    const runtime = await deps.registry.get({ tenantId, runtimeId });
    if (!runtime) return c.json({ error: "Runtime not found" }, 404);
    const work = await deps.registry.enqueueWork({
      tenantId,
      runtimeId,
      workId: stringField(body, "work_id") ?? deps.workIds?.workId() ?? `rtw_${crypto.randomUUID()}`,
      message,
    });
    return c.json({ work }, 201);
  });

  app.get("/:runtimeId/work/poll", async (c) => {
    const tenantId = c.get("tenant_id");
    const runtimeId = c.req.param("runtimeId");
    const runtime = await deps.registry.get({ tenantId, runtimeId });
    if (!runtime) return c.json({ error: "Runtime not found" }, 404);
    const work = await deps.registry.pollWork({ tenantId, runtimeId });
    if (!work) return c.body(null, 204);
    return c.json({ work });
  });

  app.post("/:runtimeId/work/:workId/events", async (c) => {
    const body = await readJson(c.req.raw);
    if (!("event" in body)) {
      return c.json({
        error: requestError("invalid_runtime_work_event", "event is required"),
      }, 400);
    }
    const tenantId = c.get("tenant_id");
    const runtimeId = c.req.param("runtimeId");
    const workId = c.req.param("workId");
    const work = await deps.registry.appendWorkEvent({
      tenantId,
      runtimeId,
      workId,
      event: body.event,
    });
    if (!work) return c.json({ error: "Runtime work not found" }, 404);
    await deps.onWorkEvent?.({
      tenantId,
      runtimeId,
      workId,
      event: body.event,
    });
    return c.json({ work });
  });

  app.post("/:runtimeId/work/:workId/complete", async (c) => {
    const body = await readJson(c.req.raw);
    if (typeof body.ok !== "boolean") {
      return c.json({
        error: requestError("invalid_runtime_work_completion", "ok boolean is required"),
      }, 400);
    }
    const tenantId = c.get("tenant_id");
    const runtimeId = c.req.param("runtimeId");
    const workId = c.req.param("workId");
    const error = stringField(body, "error");
    const work = await deps.registry.completeWork({
      tenantId,
      runtimeId,
      workId,
      ok: body.ok,
      error,
    });
    if (!work) return c.json({ error: "Runtime work not found" }, 404);
    await deps.onWorkCompleted?.({
      tenantId,
      runtimeId,
      workId,
      ok: body.ok,
      error,
    });
    return c.json({ work });
  });

  return app;
}

export function buildRuntimeDaemonRoutes(deps: RuntimeRouteDeps) {
  const app = new Hono();

  app.post("/exchange", async (c) => {
    if (!deps.pairing || !deps.apiKeys) {
      return c.json({ error: "runtime pairing not configured" }, 501);
    }

    const body = await readJson(c.req.raw);
    const code = stringField(body, "code");
    const state = stringField(body, "state");
    const machineId = stringField(body, "machine_id");
    const hostname = stringField(body, "hostname");
    const os = stringField(body, "os");
    const version = stringField(body, "version");
    const multiTenant = body.multi_tenant === true;
    if (!code || !state || !machineId || !hostname || !os || !version) {
      return c.json({
        error: "code, state, machine_id, hostname, os, version all required",
      }, 400);
    }

    const consumed = await deps.pairing.consumeConnectCode({
      code,
      state,
      now: Math.floor(Date.now() / 1000),
    });
    if (consumed === "missing") return c.json({ error: "invalid code" }, 400);
    if (consumed === "used") return c.json({ error: "code already used" }, 400);
    if (consumed === "expired") return c.json({ error: "code expired" }, 400);
    if (consumed === "state_mismatch") return c.json({ error: "state mismatch" }, 400);

    const runtimeId = deps.ids?.runtimeId() ?? `rt_${crypto.randomUUID()}`;
    const enrolled = await deps.registry.enroll({
      tenantId: consumed.tenantId,
      runtimeId,
      machineId,
      hostname,
      os,
      connectorVersion: version,
      metadata: { source: "oma-bridge-setup" },
    });
    const persistedRuntimeId = enrolled.id;

    const tokenPlain = deps.tokens?.token() ?? `sk_machine_${randomHex(30)}`;
    const tokenHash = await sha256Hex(tokenPlain);
    await deps.pairing.storeRuntimeToken({
      id: deps.tokens?.tokenId() ?? `rtt_${crypto.randomUUID()}`,
      runtimeId: persistedRuntimeId,
      tokenHash,
      userId: consumed.userId,
      createdAt: Date.now(),
    });

    const memberships = await deps.pairing.listMemberships({
      userId: consumed.userId,
      fallbackTenantId: consumed.tenantId,
    });
    const tenants = [];
    for (const membership of memberships) {
      const minted = await mintApiKeyOnStorage(deps.apiKeys, {
        tenantId: membership.tenantId,
        userId: consumed.userId,
        name: `Local runtime (${hostname})`,
        source: "local_runtime",
      });
      tenants.push({
        id: membership.tenantId,
        name: membership.name,
        role: membership.role,
        agent_api_key: minted.key,
      });
    }

    if (multiTenant) {
      return c.json({ runtime_id: persistedRuntimeId, token: tokenPlain, tenants });
    }
    const activeTenant = tenants.find((t) => t.id === consumed.tenantId) ?? tenants[0];
    return c.json({
      runtime_id: persistedRuntimeId,
      token: tokenPlain,
      agent_api_key: activeTenant?.agent_api_key,
    });
  });

  app.get("/sessions/:sid/bundle", async (c) => {
    if (!deps.pairing || !deps.services) {
      return c.json({ error: "runtime bundle not configured" }, 501);
    }
    const auth = c.req.header("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : auth;
    if (!token.startsWith("sk_machine_")) return c.json({ error: "unauthorized" }, 401);
    const runtimeAuth = await deps.pairing.authenticateRuntimeToken({
      tokenHash: await sha256Hex(token),
    });
    if (!runtimeAuth) return c.json({ error: "unauthorized" }, 401);

    const sessionId = c.req.param("sid");
    const acpAgentId = c.req.query("agent_id");
    if (!acpAgentId) return c.json({ error: "agent_id query required" }, 400);

    const session = await deps.services.sessions.getById({ sessionId }).catch(() => null);
    const agent = session?.agent_snapshot as AgentConfig | null | undefined;
    if (!session || !agent?.runtime_binding) {
      return c.json({ error: "session not found" }, 404);
    }
    if (session.agent_snapshot?.runtime_binding?.runtime_id !== runtimeAuth.runtimeId) {
      return c.json({ error: "session not found" }, 404);
    }
    if (session.agent_snapshot.runtime_binding.acp_agent_id !== acpAgentId) {
      return c.json({ error: "agent_id does not match session runtime binding" }, 409);
    }

    const skillPackages = await deps.getSkillFiles?.({
      tenantId: session.tenant_id,
      agent,
    }).catch(() => []) ?? [];
    return c.json({
      files: renderSessionBundle(agent, skillPackages),
      branch_baseline: await deps.readBranchBaseline?.({ tenantId: session.tenant_id, sessionId }) ?? [],
      local_skill_blocklist: agent.runtime_binding.local_skill_blocklist ?? [],
      mcp_servers: rewriteMcpServers(agent, sessionId, new URL(c.req.url).origin),
      env: await loadSessionEnv(deps.services, deps.sessionSecrets, session.tenant_id, sessionId),
    });
  });

  return app;
}

async function loadSessionEnv(
  services: RuntimeRouteDeps["services"],
  secrets: RuntimeRouteDeps["sessionSecrets"],
  tenantId: string,
  sessionId: string,
): Promise<Array<{ name: string; value: string }>> {
  if (!services || !secrets) return [];
  const rows = await services.sessions.listResourcesBySession({ sessionId });
  const env: Array<{ name: string; value: string }> = [];
  for (const row of rows) {
    const resource = row.resource as { type?: string; name?: string };
    if ((resource.type !== "env" && resource.type !== "env_secret") || !resource.name) continue;
    const value = await secrets.get({ tenantId, sessionId, resourceId: row.id });
    if (value !== null) env.push({ name: resource.name, value });
  }
  return env;
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed = await request.json() as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function randomHex(bytes: number): string {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return Array.from(data).map((b) => b.toString(16).padStart(2, "0")).join("");
}

type RuntimeBundleFile = {
  path: string;
  content: string;
  encoding?: "base64";
};

function renderSessionBundle(
  agent: AgentConfig,
  skillPackages: Array<{
    skillId: string;
    skillName: string;
    files: Array<{ filename: string; bytes: Uint8Array }>;
  }>,
): RuntimeBundleFile[] {
  let agentsMd = `# ${agent.name ?? "OMA Agent"}\n\n`;
  if (agent.description) agentsMd += `${agent.description}\n\n`;
  if (agent.system) agentsMd += `## System Instructions\n\n${agent.system}\n\n`;
  agentsMd +=
    `## Response Rules\n\n` +
    `- Treat tool output as raw evidence, not user-facing prose.\n` +
    `- Do not echo terminal output, file contents, or JSON-RPC payloads unless the user explicitly asks.\n` +
    `- If the user requests a short answer, return only that answer and nothing else.\n` +
    `- Keep final responses clean and readable; avoid mixing tool traces with the final reply.\n\n`;
  for (const prompt of agent.appendable_prompts ?? []) {
    agentsMd += `## ${prompt}\n\n(appendable prompt: ${prompt})\n\n`;
  }
  if (skillPackages.length > 0) {
    agentsMd += "## OMA-managed Skills\n\n";
    agentsMd += "The selected Skill packages are materialized under `.agents/skills/`. "
      + "When a task matches a Skill, read its `SKILL.md` before applying it.\n\n";
    for (const skill of skillPackages) {
      agentsMd += `- ${skill.skillName} — \.agents/skills/${safeBundleSegment(skill.skillId)}/SKILL.md\n`;
    }
    agentsMd += "\n";
  }
  const files: RuntimeBundleFile[] = [{ path: "AGENTS.md", content: agentsMd }];
  for (const skill of skillPackages) {
    const skillRoot = `.agents/skills/${safeBundleSegment(skill.skillId)}`;
    for (const file of skill.files) {
      const relativePath = safeBundleRelativePath(file.filename);
      if (!relativePath) continue;
      files.push({
        path: `${skillRoot}/${relativePath}`,
        content: Buffer.from(file.bytes).toString("base64"),
        encoding: "base64",
      });
    }
  }
  return files;
}

function safeBundleSegment(value: string): string {
  const safe = value.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return safe || "skill";
}

function safeBundleRelativePath(filename: string): string | null {
  const parts = filename.replace(/\\/g, "/").split("/").filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === "..")) return null;
  return parts.join("/");
}

function rewriteMcpServers(
  agent: AgentConfig,
  sessionId: string,
  serverBase: string,
): Array<{ type: "http"; name: string; url: string }> {
  return (agent.mcp_servers ?? [])
    .filter((server) => !!server.url || (server.type !== "stdio" && server.type !== "stdio_proxy"))
    .map((server) => ({
      type: "http" as const,
      name: server.name,
      url: `${serverBase}/v1/mcp-proxy/${encodeURIComponent(sessionId)}/${encodeURIComponent(server.name)}`,
    }));
}

function toConsoleRuntime(
  runtime: OnPremRuntimeRecord,
  agents: OnPremRuntimeAgentRecord[],
) {
  return {
    id: runtime.id,
    machine_id: runtime.machine_id,
    hostname: runtime.hostname,
    os: runtime.os,
    agents: agents.map((agent) => ({
      id: agent.agent_id,
      binary: agent.command,
      label: agent.label,
      command: agent.command,
      args: agent.args,
      cwd: agent.cwd,
      version: agent.version,
      path: agent.path,
      available: agent.available,
      metadata: agent.metadata,
    })),
    local_skills: readLocalSkills(runtime.metadata),
    version: runtime.connector_version,
    status: runtime.status === "online" ? "online" : "offline",
    last_heartbeat: toUnixSeconds(runtime.last_heartbeat),
    created_at: toUnixSeconds(runtime.first_seen_at) ?? 0,
  };
}

function readLocalSkills(metadata: Record<string, unknown>): Record<string, unknown[]> {
  const localSkills = metadata.local_skills;
  return localSkills && typeof localSkills === "object" && !Array.isArray(localSkills)
    ? localSkills as Record<string, unknown[]>
    : {};
}

function toUnixSeconds(value: string | null): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function stringField(body: Record<string, unknown>, key: string): string | null {
  const value = body[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function objectField(body: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = body[key];
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function parseAgentInput(raw: unknown): RuntimeAgentInput | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = stringField(obj, "id");
  const command = stringField(obj, "command");
  if (!id || !command) return null;
  const rawArgs = obj.args;
  return {
    id,
    label: stringField(obj, "label"),
    command,
    args: Array.isArray(rawArgs) ? rawArgs.filter((v): v is string => typeof v === "string") : [],
    cwd: stringField(obj, "cwd"),
    version: stringField(obj, "version"),
    path: stringField(obj, "path"),
    available: typeof obj.available === "boolean" ? obj.available : true,
    metadata: objectField(obj, "metadata"),
  };
}

function requestError(type: string, message: string) {
  return { type: "invalid_request_error", code: type, message };
}

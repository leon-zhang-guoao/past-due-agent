import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import type { SqlClient } from "@open-managed-agents/sql-client";
import { BUILTIN_DOCUMENT_SKILL_IDS, resolveModelTokenPrice } from "@open-managed-agents/shared";
import { NodeTokenUsageStore } from "../lib/token-usage-store.js";
import { isInternalAskOmaSession } from "../lib/ask-oma-internal-session.js";

type AnalyticsVariables = { tenant_id: string; auth_actor?: AuthActor };
type AnalyticsAccess = { role: string } | null;
type ResourceUsageWindow = "7d" | "30d" | "90d" | "all";

type ResourceUsageOptions = {
  context?: (tenantId: string, actor?: AuthActor) => Promise<AnalyticsAccess>;
  agentUsageScope: (tenantId: string, actor: AuthActor) => Promise<{ agentIds?: string[]; sessionIds?: string[] }>;
  sessionEvidenceScope?: (tenantId: string, actor: AuthActor, sessionId: string) => Promise<"text" | "detail" | null>;
  now?: () => number;
};

type UsageRecord = { id: string; name: string; count: number; measure?: string; sample_size?: number };

// These are routine sandbox/file operations rather than workspace resources.
// Keep other toolset extensions (for example decide/send_notification) visible.
const EXCLUDED_TOOL_USAGE = new Set(["bash", "read", "write", "edit", "glob", "grep"]);

function parseJsonRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

function resourceName(value: unknown, fallback: string): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return fallback;
  const record = value as Record<string, unknown>;
  return typeof record.name === "string" && record.name.trim() ? record.name.trim() : fallback;
}

function resourceId(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = (value as Record<string, unknown>).id;
  return typeof id === "string" && id ? id : null;
}

function isInternalAgentSnapshot(raw: unknown): boolean {
  const metadata = parseJsonRecord(raw)?.metadata;
  return !!metadata && typeof metadata === "object" && !Array.isArray(metadata)
    && (metadata as Record<string, unknown>).internal === true;
}

function isSyntheticSessionExample(session: { agent_snapshot: string | null; metadata?: string | null }): boolean {
  const agentMetadata = parseJsonRecord(session.agent_snapshot)?.metadata;
  const agentIsSynthetic = !!agentMetadata && typeof agentMetadata === "object" && !Array.isArray(agentMetadata)
    && ((agentMetadata as Record<string, unknown>).internal === true || (agentMetadata as Record<string, unknown>).restricted_package_test === true);
  const sessionMetadata = parseJsonRecord(session.metadata);
  return agentIsSynthetic || !!sessionMetadata?.eval || isInternalAskOmaSession(sessionMetadata);
}

async function resourceUsage(sql: SqlClient, tenantId: string, window: ResourceUsageWindow, now: number) {
  const startingAt = window === "all" ? null : now - Number(window.slice(0, -1)) * 86400000;
  const sessions = await sql.prepare(`
    SELECT id, agent_id, environment_id, agent_snapshot, environment_snapshot
      FROM sessions
     WHERE tenant_id = ? AND created_at < ? ${startingAt === null ? "" : "AND created_at >= ?"}
     ORDER BY created_at DESC
  `).bind(...(startingAt === null ? [tenantId, now] : [tenantId, now, startingAt])).all<{
    id: string; agent_id: string | null; environment_id: string | null;
    agent_snapshot: string | null; environment_snapshot: string | null;
  }>();
  const allSessions = (sessions.results ?? []).filter((session) => !isInternalAgentSnapshot(session.agent_snapshot));
  const counts = (key: "agent" | "environment") => {
    const values = new Map<string, UsageRecord>();
    for (const session of allSessions) {
      const snapshot = parseJsonRecord(key === "agent" ? session.agent_snapshot : session.environment_snapshot);
      const id = (key === "agent" ? session.agent_id : session.environment_id) ?? resourceId(snapshot);
      if (!id) continue;
      const name = resourceName(snapshot, id);
      const current = values.get(id) ?? { id, name, count: 0 };
      current.count++;
      values.set(id, current);
    }
    return [...values.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  };
  const eventBounds = startingAt === null ? "" : "AND e.ts >= ?";
  const eventParams = startingAt === null ? [tenantId, now] : [tenantId, now, startingAt];
  const events = await sql.prepare(`
    SELECT e.session_id, e.type, e.data, s.agent_snapshot
      FROM session_events e JOIN sessions s ON s.id = e.session_id
     WHERE s.tenant_id = ?
       AND e.type IN ('agent.mcp_tool_use', 'agent.custom_tool_use', 'agent.tool_use') AND e.ts < ? ${eventBounds}
  `).bind(...eventParams).all<{ session_id: string; type: string; data: string; agent_snapshot: string | null }>();
  const eventGroups = new Map<string, { count: number; sessions: Set<string> }>();
  for (const event of events.results ?? []) {
    if (isInternalAgentSnapshot(event.agent_snapshot)) continue;
    const data = parseJsonRecord(event.data);
    if (!data) continue;
    const isMcp = event.type === "agent.mcp_tool_use";
    const name = isMcp
      ? (typeof data.mcp_server_name === "string" && data.mcp_server_name.trim() ? data.mcp_server_name.trim() : "Unnamed MCP server")
      : (typeof data.name === "string" && data.name.trim() ? data.name.trim() : "Unnamed custom tool");
    if (!isMcp && EXCLUDED_TOOL_USAGE.has(name)) continue;
    const key = `${isMcp ? "mcp" : "custom"}\0${name}`;
    const group = eventGroups.get(key) ?? { count: 0, sessions: new Set<string>() };
    group.count++;
    group.sessions.add(event.session_id);
    eventGroups.set(key, group);
  }
  const eventRecords = (kind: "mcp" | "custom") => [...eventGroups.entries()]
    .filter(([key]) => key.startsWith(`${kind}\0`))
    .map(([key, group]) => ({ id: key.slice(kind.length + 1), name: key.slice(kind.length + 1), count: group.count, sample_size: group.sessions.size, measure: "observed_calls" }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // The on-prem event contract has no reliable signal for whether a model
  // followed a Skill's instructions. Count non-Anthropic custom Skills bound
  // to Sessions in the selected window as an adoption proxy, once per Session.
  const skillBindings = new Map<string, { count: number; sessions: Set<string> }>();
  for (const session of allSessions) {
    const snapshot = parseJsonRecord(session.agent_snapshot);
    if (!Array.isArray(snapshot?.skills)) continue;
    const seen = new Set<string>();
    for (const binding of snapshot.skills) {
      if (!binding || typeof binding !== "object" || Array.isArray(binding)) continue;
      const record = binding as Record<string, unknown>;
      const id = record.skill_id;
      const type = record.type;
      if (typeof id !== "string" || !id || type === "anthropic" || BUILTIN_DOCUMENT_SKILL_IDS.has(id) || seen.has(id)) continue;
      seen.add(id);
      const group = skillBindings.get(id) ?? { count: 0, sessions: new Set<string>() };
      group.count++;
      group.sessions.add(session.id);
      skillBindings.set(id, group);
    }
  }
  return {
    window, starting_at: startingAt === null ? null : new Date(startingAt).toISOString(), ending_at: new Date(now).toISOString(),
    sample_size: allSessions.length,
    agents: counts("agent"),
    skills: [...skillBindings].map(([id, group]) => ({ id, name: id, count: group.count, sample_size: group.sessions.size, measure: "session_usage_proxy" })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    mcp: eventRecords("mcp"), custom_tools: eventRecords("custom"), environments: counts("environment"),
  };
}

async function agentUsage(sql: SqlClient, tenantId: string, now: number, scope: { agentIds?: string[]; sessionIds?: string[] }) {
  const startingAt = now - 30 * 86400000;
  const permittedAgents = scope.agentIds === undefined ? null : new Set(scope.agentIds);
  const permittedSessions = scope.sessionIds === undefined ? null : new Set(scope.sessionIds);
  const sessions = await sql.prepare(`
    SELECT id, agent_id, agent_snapshot FROM sessions
     WHERE tenant_id = ? AND created_at >= ? AND created_at < ?
     ORDER BY created_at DESC
  `).bind(tenantId, startingAt, now).all<{
    id: string; agent_id: string | null; agent_snapshot: string | null;
  }>();
  const counts = new Map<string, number>();
  let sampleSize = 0;
  for (const session of sessions.results ?? []) {
    if (isInternalAgentSnapshot(session.agent_snapshot)) continue;
    if (permittedSessions && !permittedSessions.has(session.id)) continue;
    const agentId = session.agent_id ?? resourceId(parseJsonRecord(session.agent_snapshot));
    if (!agentId || (permittedAgents && !permittedAgents.has(agentId))) continue;
    counts.set(agentId, (counts.get(agentId) ?? 0) + 1);
    sampleSize++;
  }
  return {
    window: "30d" as const,
    starting_at: new Date(startingAt).toISOString(),
    ending_at: new Date(now).toISOString(),
    sample_size: sampleSize,
    agents: [...counts].map(([agent_id, session_count]) => ({ agent_id, session_count }))
      .sort((a, b) => b.session_count - a.session_count || a.agent_id.localeCompare(b.agent_id)),
  };
}

type ExampleTask = "Data & reporting" | "Research & writing" | "Engineering & IT" | "Customer & operations" | "General work";
type EnvironmentCategory = "Cloud environment" | "Self-hosted environment" | "Built-in local environment" | "Other environment" | "Environment not recorded";
type SessionExample = {
  task_type: ExampleTask;
  session_count: number;
  resources: { agent: boolean; skills: number; mcp_servers: number; mcp_calls: number; custom_tools: number; custom_tool_calls: number };
  environment_category: EnvironmentCategory;
  output_type: "Text response observed" | "Structured presentation observed" | "Text and structured presentation observed" | "No output event observed";
  result_signal: "Reached idle" | "Outcome evaluation recorded" | "Reached idle; outcome evaluation recorded" | "No lifecycle signal observed";
  source_session_url?: string;
};

function nonNegativeCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

function classifyEnvironment(raw: unknown): EnvironmentCategory {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "Environment not recorded";
  const config = (raw as Record<string, unknown>).config;
  const configuration = config && typeof config === "object" && !Array.isArray(config) ? config as Record<string, unknown> : {};
  const type = typeof configuration.type === "string" ? configuration.type.toLowerCase() : "";
  const kind = typeof configuration.kind === "string" ? configuration.kind.toLowerCase() : "";
  if (type === "cloud") return "Cloud environment";
  if (type === "local_subprocess" || kind === "built_in") return "Built-in local environment";
  if (type === "self_hosted" || kind === "self_hosted") return "Self-hosted environment";
  if (!type && !kind) return "Environment not recorded";
  return "Other environment";
}

function classifyExampleTask(toolNames: string[]): ExampleTask {
  const haystack = toolNames.join(" ").toLowerCase();
  if (/(spreadsheet|csv|data|report|sql|database|export|chart)/.test(haystack)) return "Data & reporting";
  if (/(search|browser|web|document|write|summar)/.test(haystack)) return "Research & writing";
  if (/(bash|shell|git|repo|code|terminal|debug)/.test(haystack)) return "Engineering & IT";
  if (/(crm|customer|ticket|support|service|email|workflow)/.test(haystack)) return "Customer & operations";
  return "General work";
}

function sessionExamplesFromData(input: {
  session: { id: string; agent_id: string | null; agent_snapshot: string | null; environment_snapshot: string | null };
  events: Array<{ type: string; data?: string | null }>;
}): Omit<SessionExample, "session_count" | "source_session_url"> & { source_session_id: string } {
  const agent = parseJsonRecord(input.session.agent_snapshot);
  const environment = parseJsonRecord(input.session.environment_snapshot);
  const toolNames: string[] = [];
  let mcpCalls = 0;
  let customToolCalls = 0;
  let idle = false;
  let textResponse = false;
  let presentation = false;
  let outcomeEvaluation = false;
  for (const event of input.events) {
    if (event.type === "session.status_idle") idle = true;
    if (event.type === "agent.message") textResponse = true;
    if (event.type === "agent.presentation") presentation = true;
    if (event.type === "session.outcome_evaluated") outcomeEvaluation = true;
    if (event.type !== "agent.tool_use" && event.type !== "agent.mcp_tool_use" && event.type !== "agent.custom_tool_use") continue;
    const data = parseJsonRecord(event.data);
    if (!data) continue;
    if (event.type === "agent.mcp_tool_use") mcpCalls++;
    if (event.type === "agent.custom_tool_use") customToolCalls++;
    // Tool names are used only to select from the fixed task taxonomy; raw
    // inputs, outputs, prompts, and configured resource labels are discarded.
    for (const key of ["name", "mcp_server_name"]) {
      if (typeof data[key] === "string") toolNames.push(data[key] as string);
    }
  }
  const tools = Array.isArray(agent?.tools) ? agent.tools : [];
  for (const tool of tools) {
    if (tool && typeof tool === "object" && !Array.isArray(tool) && typeof (tool as Record<string, unknown>).name === "string") {
      toolNames.push((tool as Record<string, string>).name);
    }
  }
  const mcpBindings = Array.isArray(agent?.mcp_servers) ? agent.mcp_servers : [];
  for (const binding of mcpBindings) {
    if (binding && typeof binding === "object" && !Array.isArray(binding) && typeof (binding as Record<string, unknown>).name === "string") {
      toolNames.push((binding as Record<string, string>).name);
    }
  }
  const customTools = tools.filter((tool) => !!tool && typeof tool === "object" && !Array.isArray(tool) && (tool as Record<string, unknown>).type === "custom").length;
  const mcpServers = mcpBindings.length;
  const outputType = textResponse && presentation
    ? "Text and structured presentation observed"
    : presentation ? "Structured presentation observed"
      : textResponse ? "Text response observed" : "No output event observed";
  const resultSignal = idle && outcomeEvaluation ? "Reached idle; outcome evaluation recorded"
    : idle ? "Reached idle" : outcomeEvaluation ? "Outcome evaluation recorded" : "No lifecycle signal observed";
  return {
    task_type: classifyExampleTask(toolNames),
    resources: {
      agent: !!input.session.agent_id || typeof agent?.id === "string",
      skills: nonNegativeCount(agent?.skills),
      mcp_servers: mcpServers,
      mcp_calls: mcpCalls,
      custom_tools: customTools,
      custom_tool_calls: customToolCalls,
    },
    environment_category: classifyEnvironment(environment),
    output_type: outputType,
    result_signal: resultSignal,
    source_session_id: input.session.id,
  };
}

function exampleFingerprint(example: Omit<SessionExample, "session_count" | "source_session_url"> & { source_session_id: string }): string {
  const { source_session_id: _source, ...publicExample } = example;
  return JSON.stringify(publicExample);
}

async function sessionExamples(sql: SqlClient, tenantId: string, window: ResourceUsageWindow, now: number, actor: AuthActor, sessionEvidenceScope?: ResourceUsageOptions["sessionEvidenceScope"]): Promise<{ examples: SessionExample[]; sampleSize: number }> {
  const startingAt = window === "all" ? null : now - Number(window.slice(0, -1)) * 86400000;
  const selectedSessions: Array<{ id: string; agent_id: string | null; agent_snapshot: string | null; environment_snapshot: string | null; metadata: string | null }> = [];
  const pageSize = 500;
  let offset = 0;
  while (selectedSessions.length < 300) {
    const page = await sql.prepare(`
      SELECT id, agent_id, agent_snapshot, environment_snapshot, metadata
        FROM sessions
       WHERE tenant_id = ? AND created_at < ? ${startingAt === null ? "" : "AND created_at >= ?"}
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
    `).bind(...(startingAt === null ? [tenantId, now, pageSize, offset] : [tenantId, now, startingAt, pageSize, offset])).all<{
      id: string; agent_id: string | null; agent_snapshot: string | null; environment_snapshot: string | null; metadata: string | null;
    }>();
    const rows = page.results ?? [];
    selectedSessions.push(...rows.filter((session) => !isSyntheticSessionExample(session)).slice(0, 300 - selectedSessions.length));
    if (rows.length < pageSize) break;
    offset += rows.length;
  }
  const sessionIds = selectedSessions.map((session) => session.id);
  const eventRows = sessionIds.length ? await sql.prepare(`
    SELECT session_id, type, data FROM session_events
     WHERE session_id IN (${sessionIds.map(() => "?").join(",")})
       AND type IN ('agent.tool_use', 'agent.mcp_tool_use', 'agent.custom_tool_use', 'session.status_idle', 'agent.message', 'agent.presentation', 'session.outcome_evaluated')
       AND ts < ? ${startingAt === null ? "" : "AND ts >= ?"}
  `).bind(...sessionIds, now, ...(startingAt === null ? [] : [startingAt])).all<{ session_id: string; type: string; data?: string | null }>() : { results: [] };
  const eventsBySession = new Map<string, Array<{ type: string; data?: string | null }>>();
  for (const event of eventRows.results ?? []) {
    const rows = eventsBySession.get(event.session_id) ?? [];
    rows.push(event);
    eventsBySession.set(event.session_id, rows);
  }
  const groups = new Map<string, { example: SessionExample; sourceIds: string[] }>();
  for (const session of selectedSessions) {
    const example = sessionExamplesFromData({ session, events: eventsBySession.get(session.id) ?? [] });
    const fingerprint = exampleFingerprint(example);
    const { source_session_id: _sourceId, ...publicExample } = example;
    const current = groups.get(fingerprint) ?? { example: { ...publicExample, session_count: 0 }, sourceIds: [] };
    current.example.session_count++;
    current.sourceIds.push(session.id);
    groups.set(fingerprint, current);
  }
  const output = [...groups.values()].sort((a, b) => b.example.session_count - a.example.session_count || a.example.task_type.localeCompare(b.example.task_type)).slice(0, 12);
  for (const group of output) {
    const result: SessionExample = group.example;
    if (actor.type === "user" && sessionEvidenceScope) {
      // Check a small set of the newest examples so authorization stays live
      // without turning discovery into a per-Session review workflow.
      for (const sessionId of group.sourceIds.slice(0, 10)) {
        if (await sessionEvidenceScope(tenantId, actor, sessionId) === "detail") {
          result.source_session_url = `/sessions/${encodeURIComponent(sessionId)}`;
          break;
        }
      }
    }
  }
  return { examples: output.map((group) => group.example), sampleSize: selectedSessions.length };
}

async function withDisplayNames(sql: SqlClient, tenantId: string, rows: Array<Record<string, unknown>>) {
  const appIds = rows.map((row) => row.app_id).filter((id): id is string => typeof id === "string");
  const accountIds = rows.map((row) => row.account_id).filter((id): id is string => typeof id === "string");
  const [apps, users, workspace] = await Promise.all([
    appIds.length ? sql.prepare(`SELECT id, name FROM apps WHERE tenant_id = ? AND id IN (${appIds.map(() => "?").join(",")})`).bind(tenantId, ...appIds).all<{ id: string; name: string }>().catch(() => ({ results: [] })) : Promise.resolve({ results: [] }),
    accountIds.length ? sql.prepare(`SELECT id, name, email FROM "user" WHERE id IN (${accountIds.map(() => "?").join(",")})`).bind(...accountIds).all<{ id: string; name: string; email: string }>().catch(() => ({ results: [] })) : Promise.resolve({ results: [] }),
    sql.prepare(`SELECT name FROM tenant WHERE id = ? LIMIT 1`).bind(tenantId).first<{ name: string }>().catch(() => null),
  ]);
  const appNames = new Map((apps.results ?? []).map((row) => [row.id, row.name]));
  const userNames = new Map((users.results ?? []).map((row) => [row.id, row.name || row.email]));
  return rows.map((row) => ({ ...row,
    app_name: typeof row.app_id === "string" ? appNames.get(row.app_id) ?? null : null,
    account_name: typeof row.account_id === "string" ? userNames.get(row.account_id) ?? null : null,
    workspace_name: workspace?.name ?? null,
  }));
}

export async function ensureTokenUsageSchema(sql: SqlClient, dialect: "sqlite" | "postgres" = "sqlite"): Promise<void> {
  const idDefinition = dialect === "postgres" ? "BIGSERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT";
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS token_usage_events (
      id ${idDefinition},
      tenant_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      api_key_id TEXT,
      account_id TEXT,
      app_id TEXT,
      model TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
      source_event_id TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  for (const statement of [
    "ALTER TABLE token_usage_events ADD COLUMN app_id TEXT",
    "ALTER TABLE token_usage_events ADD COLUMN source_event_id TEXT",
  ]) {
    try { await sql.exec(statement); } catch { /* already present */ }
  }
  await sql.exec(`
    CREATE INDEX IF NOT EXISTS idx_token_usage_tenant_time ON token_usage_events (tenant_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_token_usage_api_key_time ON token_usage_events (tenant_id, api_key_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_token_usage_account_time ON token_usage_events (tenant_id, account_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_token_usage_app_time ON token_usage_events (tenant_id, app_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_token_usage_source_event ON token_usage_events (tenant_id, source_event_id);
  `);
}

function numberParam(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function list(value: string | undefined): string[] | undefined {
  const items = value?.split(",").map((item) => item.trim()).filter(Boolean);
  return items?.length ? items : undefined;
}

function groups(value: string | undefined): Array<"api_key_id" | "account_id" | "workspace_id" | "model" | "app_id"> {
  const allowed = new Set(["api_key_id", "account_id", "workspace_id", "model", "app_id"]);
  return Array.from(new Set((value ?? "").split(",").filter((item): item is "api_key_id" | "account_id" | "workspace_id" | "model" | "app_id" => allowed.has(item))));
}

type HistoricalEvent = {
  session_id: string;
  seq: number;
  data: string;
  ts: number;
  created_by_type: string | null;
  created_by_id: string | null;
  account_id: string | null;
  app_id: string | null;
};

/** Import model spans emitted before the Node ledger writer was installed. */
async function backfillRecentEvents(sql: SqlClient, dialect: "sqlite" | "postgres", tenantId: string, startingAt: number, endingAt: number): Promise<void> {
  const rows = await sql.prepare(`
    SELECT e.session_id, e.seq, e.data, e.ts,
           s.created_by_type, s.created_by_id,
           CASE WHEN s.created_by_type = 'user' THEN s.created_by_id ELSE k.user_id END AS account_id,
           a.app_id
      FROM session_events e
      JOIN sessions s ON s.id = e.session_id AND s.tenant_id = ?
      LEFT JOIN api_keys k ON k.id = s.created_by_id
      LEFT JOIN app_sessions a ON a.tenant_id = s.tenant_id AND a.session_id = s.id
     WHERE e.type = 'span.model_request_end' AND e.ts >= ? AND e.ts < ?
  `).bind(tenantId, startingAt, endingAt).all<HistoricalEvent>();
  const store = new NodeTokenUsageStore(sql, dialect);
  for (const row of rows.results ?? []) {
    let event: Record<string, unknown>;
    try { event = JSON.parse(row.data) as Record<string, unknown>; } catch { continue; }
    const usage = event.model_usage as Record<string, unknown> | undefined;
    if (!usage) continue;
    await store.recordTokenUsage({
      tenantId,
      sessionId: row.session_id,
      apiKeyId: row.created_by_type === "api_key" ? row.created_by_id : null,
      accountId: row.account_id,
      appId: row.app_id,
      model: typeof event.model === "string" ? event.model : null,
      inputTokens: Number(usage.input_tokens ?? 0),
      outputTokens: Number(usage.output_tokens ?? 0),
      cacheReadInputTokens: Number(usage.cache_read_input_tokens ?? 0),
      cacheCreationInputTokens: Number(usage.cache_creation_input_tokens ?? 0),
      sourceEventId: `${row.session_id}:${row.seq}`,
      createdAt: row.ts,
    });
  }
}

export function buildAnalyticsRoutes(sql: SqlClient, dialect: "sqlite" | "postgres", options: ResourceUsageOptions) {
  const app = new Hono<{ Variables: AnalyticsVariables }>();
  const store = new NodeTokenUsageStore(sql, dialect);

  app.get("/usage_report", async (c) => {
    const now = Date.now();
    const startingAt = numberParam(c.req.query("starting_at"), now - 30 * 86400000);
    const endingAt = numberParam(c.req.query("ending_at"), now);
    if (endingAt <= startingAt) return c.json({ error: "ending_at must be after starting_at" }, 400);
    await backfillRecentEvents(sql, dialect, c.var.tenant_id, startingAt, endingAt);
    const width = c.req.query("bucket_width");
    const data = await store.reportTokenUsage({
      tenantId: c.var.tenant_id, startingAt, endingAt,
      bucketWidth: width === "1h" || width === "1m" || width === "1d" ? width : "1d",
      apiKeyIds: list(c.req.query("api_key_ids")), accountIds: list(c.req.query("account_ids")), appIds: list(c.req.query("app_ids")),
      groupBy: groups(c.req.query("group_by")),
    });
    return c.json({ data: await withDisplayNames(sql, c.var.tenant_id, data), data_refreshed_at: new Date().toISOString(), has_more: false, next_page: null });
  });

  app.get("/resource_usage", async (c) => {
    const actor = c.var.auth_actor;
    const access = await options.context?.(c.var.tenant_id, actor);
    if (!actor || !access || (access.role !== "admin" && access.role !== "owner")) {
      return c.json({ error: "Workspace administrator required" }, 403);
    }
    const rawWindow = c.req.query("window") ?? "30d";
    if (rawWindow !== "7d" && rawWindow !== "30d" && rawWindow !== "90d" && rawWindow !== "all") {
      return c.json({ error: "window must be 7d, 30d, 90d, or all" }, 400);
    }
    const now = options.now?.() ?? Date.now();
    const data = await resourceUsage(sql, c.var.tenant_id, rawWindow, now);
    return c.json({ data, data_refreshed_at: new Date(now).toISOString() });
  });

  app.get("/agent_usage", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const actor = c.var.auth_actor;
    if (!actor || actor.type !== "user") return c.json({ error: "Workspace member authentication is required" }, actor ? 403 : 401);
    const access = await options.context?.(c.var.tenant_id, actor);
    if (!access) return c.json({ error: "Workspace membership required" }, 403);
    const now = options.now?.() ?? Date.now();
    const scope = await options.agentUsageScope(c.var.tenant_id, actor);
    return c.json({ data: await agentUsage(sql, c.var.tenant_id, now, scope), data_refreshed_at: new Date(now).toISOString() });
  });

  app.get("/session_examples", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const actor = c.var.auth_actor;
    if (!actor || actor.type !== "user") return c.json({ error: "Workspace member authentication is required" }, actor ? 403 : 401);
    const access = await options.context?.(c.var.tenant_id, actor);
    if (!access) return c.json({ error: "Workspace membership required" }, 403);
    const rawWindow = c.req.query("window") ?? "30d";
    if (rawWindow !== "7d" && rawWindow !== "30d" && rawWindow !== "90d" && rawWindow !== "all") {
      return c.json({ error: "window must be 7d, 30d, 90d, or all" }, 400);
    }
    const now = options.now?.() ?? Date.now();
    const data = await sessionExamples(sql, c.var.tenant_id, rawWindow, now, actor, options.sessionEvidenceScope);
    return c.json({ data: { window: rawWindow, sample_size: data.sampleSize, examples: data.examples }, data_refreshed_at: new Date(now).toISOString() });
  });

  app.get("/cost_report", async (c) => {
    const now = Date.now();
    const startingAt = numberParam(c.req.query("starting_at"), now - 30 * 86400000);
    const endingAt = numberParam(c.req.query("ending_at"), now);
    if (endingAt <= startingAt) return c.json({ error: "ending_at must be after starting_at" }, 400);
    await backfillRecentEvents(sql, dialect, c.var.tenant_id, startingAt, endingAt);
    const width = c.req.query("bucket_width");
    const requested = groups(c.req.query("group_by"));
    const data = await store.reportTokenUsage({
      tenantId: c.var.tenant_id, startingAt, endingAt,
      bucketWidth: width === "1h" || width === "1m" || width === "1d" ? width : "1d",
      apiKeyIds: list(c.req.query("api_key_ids")), accountIds: list(c.req.query("account_ids")), appIds: list(c.req.query("app_ids")),
      groupBy: requested.includes("model") ? requested : [...requested, "model"],
    });
    return c.json({
      data: await withDisplayNames(sql, c.var.tenant_id, data.map((row) => {
        const model = typeof row.model === "string" ? row.model : undefined;
        const price = resolveModelTokenPrice(model);
        const inputTokens = Number(row.input_tokens ?? 0);
        const outputTokens = Number(row.output_tokens ?? 0);
        const cachedTokens = Math.min(inputTokens, Number(row.cache_read_input_tokens ?? 0));
        const tokenCost = price
          ? ((inputTokens - cachedTokens) * price.input + cachedTokens * (price.cachedInput ?? price.input) + outputTokens * price.output) / 1_000_000
          : 0;
        return { ...row, currency: "USD", token_cost: tokenCost, cost: tokenCost, list_cost: tokenCost };
      })),
      data_refreshed_at: new Date().toISOString(), has_more: false, next_page: null,
    });
  });

  return app;
}

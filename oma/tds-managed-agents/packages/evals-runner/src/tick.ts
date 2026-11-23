// Eval runner — advances pending/running EvalRuns toward completion.
// Runtime-agnostic: the CF cron handler and the Node scheduler both
// invoke `tickEvalRuns(ctx)` once per cron tick.
//
// State machine per run:
//   pending → start_run() → running (creates first session for first task)
//   running → poll all running tasks; advance idle ones to next task; mark
//             run completed when all tasks done
//
// Each task = a fresh session against the run's agent_id + environment_id.
// On bootstrap we (1) create the session, (2) write any declared setup_files
// directly to /workspace via raw /exec (NOT through the agent), then (3)
// send the spec's first user message and wait for idle, repeating for each
// subsequent message.

import {
  buildTrajectory,
  verifierForSpec,
  NoRunVerifier,
  logWarn,
  type StoredEvent,
  type Trajectory,
  type RewardResult,
  type VerifierContext,
  type SessionRecord,
  type FullStatus,
} from "@open-managed-agents/shared";
import type { AgentService } from "@open-managed-agents/agents-store";
import type { EnvironmentService } from "@open-managed-agents/environments-store";
import type { SessionService } from "@open-managed-agents/sessions-store";
import type { EvalRunService } from "@open-managed-agents/evals-store";
import type { KvStore } from "@open-managed-agents/kv-store";
import { toEnvironmentConfig } from "@open-managed-agents/environments-store";
import {
  type EvalRunRecord,
  type EvalTaskResult,
  type EvalTrialResult,
  rowToRecord,
  extractResults,
  kvKey,
} from "./types";
import { summarizeEvalRun } from "./summary";
import { buildAssuranceReport } from "./assurance";
import { projectTrialPerformance } from "./performance";
import type { EvalEvidenceSink } from "./evidence";

/** Narrow services shape — just what the runner actually touches.
 *  Keeps the package decoupled from packages/services. CF satisfies
 *  this from buildCfServices(); Node from its own bundle. */
export interface EvalRunnerServices {
  agents: AgentService;
  environments: EnvironmentService;
  sessions: SessionService;
  evals: EvalRunService;
  kv: KvStore;
  /** Optional during the results-JSON compatibility period. */
  evidence?: EvalEvidenceSink;
}

/**
 * Minimal Fetcher shape — both CF service bindings and Node test fakes
 * satisfy this. Defined here so the package doesn't depend on
 * @cloudflare/workers-types.
 */
export interface SandboxFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

/**
 * Runtime-supplied context for the eval-runner. CF builds this from
 * `env` (binding lookups by name); Node builds it from its services
 * + a no-op sandbox resolver until cloud environments land on Node.
 */
export interface EvalRunnerContext {
  /** Cross-shard fan-out. CF passes `(fn) => forEachShardServices(env, fn)`;
   *  Node passes `(fn) => fn(services).then((r) => [r])`. */
  forEachShard: <T>(
    fn: (services: EvalRunnerServices) => Promise<T>,
  ) => Promise<T[]>;
  /** Per-tenant services accessor (cached per call). CF uses
   *  getCfServicesForTenant; Node returns its single Services instance. */
  getServicesForTenant: (tenantId: string) => Promise<EvalRunnerServices>;
  /** Resolve the sandbox Fetcher for a (tenant, environment). Returns
   *  null if the environment is unknown / not ready / not mapped to a
   *  binding on this runtime. */
  getSandboxBinding: (
    tenantId: string,
    environmentId: string,
  ) => Promise<SandboxFetcher | null>;
  /** Node's managed-sandbox path prepares Eval fixtures inside the leased
   * Session runtime. Other runtimes retain the legacy /exec setup path. */
  prepareEvalFixtureInSessionRuntime?: boolean;
}

// ---------- Sandbox fetch helper ----------

function fwd(
  binding: SandboxFetcher,
  path: string,
  method: string = "GET",
  body?: BodyInit | null,
): Promise<Response> {
  return binding.fetch(new Request(`https://sandbox${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? body : undefined,
  }));
}

// ---------- Run / task lifecycle ----------

async function loadRun(
  ctx: EvalRunnerContext,
  tenantId: string,
  runId: string,
): Promise<EvalRunRecord | null> {
  const services = await ctx.getServicesForTenant(tenantId);
  const row = await services.evals.get({ tenantId, runId });
  if (!row) return null;
  return rowToRecord(row);
}

async function saveRun(ctx: EvalRunnerContext, run: EvalRunRecord, leaseOwner?: string): Promise<void> {
  const services = await ctx.getServicesForTenant(run.tenant_id);
  if (services.evidence && leaseOwner && !await services.evidence.hasRunLease({
    tenant_id: run.tenant_id, run_id: run.id, owner: leaseOwner,
  })) {
    throw new Error(`eval run ${run.id} lease was lost before persistence`);
  }
  synchronizeAttemptHistory(run);
  run.summary = summarizeEvalRun(run);
  const scanFindings = services.evidence
    ? await services.evidence.listScanFindings({ tenant_id: run.tenant_id, run_id: run.id })
    : [];
  run.assurance_report = buildAssuranceReport(run, undefined, { scanFindings });
  // Persist evidence first. If it fails, the legacy Run remains active and a
  // later tick can safely retry the idempotent projection. The inverse order
  // would expose a completed Run with missing audit evidence.
  await services.evidence?.project(run);
  if (services.evidence && leaseOwner && !await services.evidence.hasRunLease({
    tenant_id: run.tenant_id, run_id: run.id, owner: leaseOwner,
  })) {
    throw new Error(`eval run ${run.id} lease was lost before legacy projection`);
  }
  if (run.status === "completed" || run.status === "failed") {
    await archiveScenarioOwnedAgent(services, run);
    await services.evals.markCompleted({
      tenantId: run.tenant_id,
      runId: run.id,
      status: run.status,
      results: extractResults(run),
      error: run.error,
    });
  } else {
    await services.evals.update({
      tenantId: run.tenant_id,
      runId: run.id,
      status: run.status,
      results: extractResults(run),
      error: run.error ?? null,
    });
  }
}

/** Platform-conformance Plans own their temporary Agent. Archive it only
 * after all trials have reached a terminal state, while preserving the frozen
 * deployment snapshot and session evidence on the Eval Run. */
async function archiveScenarioOwnedAgent(services: EvalRunnerServices, run: EvalRunRecord): Promise<void> {
  const agentId = run.metadata?.scenario_owned_agent_id;
  if (!agentId || run.metadata?.scenario_agent_cleanup === "archived") return;
  await services.agents.archive({ tenantId: run.tenant_id, agentId });
  run.metadata = { ...(run.metadata ?? {}), scenario_agent_cleanup: "archived" };
}

/** Project the top-level compatibility Trial state into its current concrete
 * Attempt. The runner still owns Trial progression; this preserves a durable,
 * append-only attempt history without changing that execution state machine. */
function synchronizeAttemptHistory(run: EvalRunRecord): void {
  for (const task of run.tasks) for (const trial of task.trials) {
    if (!trial.session_id && !trial.attempts?.length) continue;
    const attempts = trial.attempts ?? (trial.attempts = []);
    let attempt = attempts.at(-1);
    if (!attempt) {
      attempt = { attempt_index: 1, status: trial.status };
      attempts.push(attempt);
    }
    attempt.status = trial.status;
    attempt.session_id = trial.session_id;
    attempt.trajectory_id = trial.trajectory_id;
    attempt.started_at = trial.started_at;
    attempt.ended_at = trial.ended_at;
    attempt.error = trial.error;
    attempt.failure_category = trial.failure_category;
    attempt.failure_attribution = trial.failure_attribution;
    attempt.failure_source = trial.failure_source;
    attempt.failure_retryable = trial.failure_retryable;
    attempt.failure_attribution_confidence = trial.failure_attribution_confidence;
  }
}

async function createTaskSession(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  task: EvalTaskResult,
  trial: EvalTrialResult,
): Promise<string> {
  const t = run.tenant_id;
  const services = await ctx.getServicesForTenant(t);
  const agentRow = await services.agents.get({ tenantId: t, agentId: run.agent_id });
  if (!agentRow) throw new Error(`agent ${run.agent_id} not found`);
  const { tenant_id: _atid, ...agentSnapshot } = agentRow;
  const taskScopedAgentSnapshot = scopeAgentSnapshotForTask(agentSnapshot, task.spec.allowed_mcp_tools, task.spec.disabled_builtin_tools);
  const envRow = await services.environments.get({ tenantId: t, environmentId: run.environment_id });
  const environmentSnapshot = envRow ? toEnvironmentConfig(envRow) : undefined;

  const binding = await ctx.getSandboxBinding(t, run.environment_id);
  if (!binding) throw new Error(`environment ${run.environment_id} not ready`);

  const { session } = await services.sessions.create({
    tenantId: t,
    agentId: run.agent_id,
    environmentId: run.environment_id,
    title: `eval ${run.id} :: ${task.id}`,
    vaultIds: task.spec.vault_ids ?? [],
    agentSnapshot: taskScopedAgentSnapshot,
    environmentSnapshot,
  });
  const sessionId = session.id;

  // Tag the session metadata so Console picks eval sessions out of the
  // general session list (mirrors Linear / Slack metadata pattern).
  try {
    await services.sessions.update({
      tenantId: t,
      sessionId,
      metadata: {
        eval: {
          run_id: run.id,
          task_id: task.id,
          trial_index: trial.trial_index,
          // This declarative fixture contains no vault value or live MCP
          // connection. On Node it is consumed by the leased runtime before
          // the first harness turn; CF keeps using its existing /exec path.
          fixture: ctx.prepareEvalFixtureInSessionRuntime
            ? {
              files: task.spec.setup_files ?? [],
              script: task.spec.setup_script?.trim() || undefined,
            }
            : undefined,
        },
      },
    });
  } catch (err) {
    logWarn(
      { op: "eval.session.tag", session_id: sessionId, run_id: run.id, task_id: task.id, trial_index: trial.trial_index, err },
      "eval session metadata tag failed; session usable but won't show eval badge in console",
    );
  }

  await fwd(binding, `/sessions/${sessionId}/init`, "PUT", JSON.stringify({
    agent_id: run.agent_id,
    environment_id: run.environment_id,
    title: `eval ${run.id} :: ${task.id}`,
    session_id: sessionId,
    tenant_id: t,
    vault_ids: task.spec.vault_ids ?? [],
  }));

  return sessionId;
}

async function postUserMessage(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  sessionId: string,
  text: string,
): Promise<void> {
  const binding = await ctx.getSandboxBinding(run.tenant_id, run.environment_id);
  if (!binding) throw new Error("environment binding lost");
  await fwd(binding, `/sessions/${sessionId}/event`, "POST", JSON.stringify({
    type: "user.message",
    content: [{ type: "text", text }],
  }));
}

async function writeSetupFiles(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  sessionId: string,
  files: ReadonlyArray<{ path: string; content: string }>,
): Promise<void> {
  if (files.length === 0) return;
  const binding = await ctx.getSandboxBinding(run.tenant_id, run.environment_id);
  if (!binding) throw new Error("environment binding lost");

  for (const f of files) {
    if (!f.path.startsWith("/")) {
      throw new Error(`setup_files path must be absolute, got "${f.path}"`);
    }
    const sentinel = `OMA_SETUP_EOF_${Math.random().toString(16).slice(2, 14).toUpperCase()}`;
    if (f.content.includes(sentinel)) {
      throw new Error(`setup_files heredoc sentinel collision for ${f.path} (impossible — re-run)`);
    }
    const lastSlash = f.path.lastIndexOf("/");
    const dir = lastSlash > 0 ? f.path.slice(0, lastSlash) : "/";
    const command = [
      `mkdir -p ${shellQuote(dir)}`,
      `cat > ${shellQuote(f.path)} <<'${sentinel}'`,
      f.content,
      sentinel,
    ].join("\n");
    const res = await fwd(binding, `/sessions/${sessionId}/exec`, "POST", JSON.stringify({
      command,
      timeout_ms: 30_000,
    }));
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`setup_files write failed for ${f.path}: HTTP ${res.status} ${body.slice(0, 200)}`);
    }
    const data = (await res.json()) as { exit_code?: number; output?: string };
    if (data.exit_code !== 0) {
      throw new Error(`setup_files write exit=${data.exit_code} for ${f.path}: ${(data.output ?? "").slice(0, 200)}`);
    }
  }
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

async function runSetupScript(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  sessionId: string,
  script: string,
): Promise<void> {
  const binding = await ctx.getSandboxBinding(run.tenant_id, run.environment_id);
  if (!binding) throw new Error("environment binding lost");
  const res = await fwd(binding, `/sessions/${sessionId}/exec`, "POST", JSON.stringify({
    command: script,
    timeout_ms: 30 * 60 * 1000,
  }));
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`setup_script HTTP ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as { exit_code?: number; output?: string };
  if (data.exit_code !== 0) {
    throw new Error(
      `setup_script exit=${data.exit_code}: ${(data.output ?? "").slice(0, 4000)}`,
    );
  }
}

async function getSessionStatus(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  sessionId: string,
): Promise<string | null> {
  const binding = await ctx.getSandboxBinding(run.tenant_id, run.environment_id);
  if (!binding) return null;
  try {
    const res = await fwd(binding, `/sessions/${sessionId}/status`, "GET");
    if (!res.ok) return null;
    const data = (await res.json()) as { status: string };
    return data.status;
  } catch (err) {
    logWarn(
      { op: "eval.fetch_session_status", session_id: sessionId, err },
      "session status fetch failed; treating as unknown",
    );
    return null;
  }
}

function buildVerifierContext(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  sessionId: string,
): VerifierContext {
  return {
    sessionId,
    runExec: async (cmd, opts) => {
      const binding = await ctx.getSandboxBinding(run.tenant_id, run.environment_id);
      if (!binding) throw new Error("environment binding lost");
      const res = await fwd(binding, `/sessions/${sessionId}/exec`, "POST", JSON.stringify({
        command: cmd,
        timeout_ms: opts?.timeoutMs ?? 600_000,
      }));
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        return { exit_code: -1, output: `HTTP ${res.status}: ${body.slice(0, 200)}` };
      }
      const data = (await res.json()) as { exit_code?: number; output?: string };
      return { exit_code: data.exit_code ?? -1, output: data.output ?? "" };
    },
  };
}

async function runVerifier(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  task: EvalTaskResult,
  trial: EvalTrialResult,
  sessionId: string,
  trajectory: Trajectory,
): Promise<RewardResult> {
  const computedAt = new Date().toISOString();
  const reward = task.spec.reward;

  if (!reward) {
    return {
      raw_rewards: { outcome: 1 },
      final_reward: 1,
      verifier_id: "eval-runner.trial-status.v1",
      computed_at: computedAt,
    };
  }

  const vctx = buildVerifierContext(ctx, run, sessionId);
  let verifier;
  try {
    verifier = verifierForSpec(reward, vctx);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logWarn(
      { op: "eval.verifier.spec_invalid", run_id: run.id, task_id: task.spec.id, err: msg },
      "verifier spec rejected; recording 0 reward",
    );
    return {
      raw_rewards: { spec_invalid: 0 },
      final_reward: 0,
      verifier_id: "verifier-spec-invalid.v1",
      computed_at: computedAt,
    };
  }

  let score;
  try {
    score = await verifier.check(trajectory);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logWarn(
      { op: "eval.verifier.check_threw", run_id: run.id, task_id: task.spec.id, verifier_id: verifier.id, err: msg },
      "verifier check threw; recording 0 reward",
    );
    return {
      raw_rewards: { verifier_error: 0 },
      final_reward: 0,
      verifier_id: verifier.id,
      computed_at: computedAt,
    };
  }

  const criteria = (score.metadata as { criteria?: Record<string, number> } | undefined)?.criteria;
  const rawRewards = criteria && Object.keys(criteria).length > 0
    ? criteria
    : { value: score.value };
  const persisted: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawRewards)) {
    if (typeof v === "number" && Number.isFinite(v)) persisted[k] = v;
  }

  return {
    raw_rewards: persisted,
    final_reward: score.value,
    verifier_id: verifier.id,
    computed_at: computedAt,
    explanation: score.reason,
    evidence: score.metadata,
  };
}

async function synthesizeNoRunReward(reasonHint: string): Promise<RewardResult> {
  const verifier = new NoRunVerifier(reasonHint);
  const score = await verifier.check({} as Trajectory);
  return {
    raw_rewards: { failure: 0 },
    final_reward: score.value,
    verifier_id: verifier.id,
    computed_at: new Date().toISOString(),
  };
}

async function buildAndStoreTrajectory(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  task: EvalTaskResult,
  trial: EvalTrialResult,
  sessionId: string,
  reward: RewardResult,
  outcomeOverride?: Trajectory["outcome"],
): Promise<{ trajectory_id: string; final_reward: number }> {
  const t = run.tenant_id;
  const services = await ctx.getServicesForTenant(t);
  const sessionRow = await services.sessions.get({ tenantId: t, sessionId });
  if (!sessionRow) throw new Error(`session ${sessionId} not found`);
  const session = {
    id: sessionRow.id,
    agent_id: sessionRow.agent_id,
    environment_id: sessionRow.environment_id,
    title: sessionRow.title,
    status: sessionRow.status,
    created_at: sessionRow.created_at,
    updated_at: sessionRow.updated_at ?? undefined,
    archived_at: sessionRow.archived_at ?? undefined,
    vault_ids: sessionRow.vault_ids ?? undefined,
    metadata: sessionRow.metadata ?? undefined,
    agent_snapshot: sessionRow.agent_snapshot ?? undefined,
    environment_snapshot: sessionRow.environment_snapshot ?? undefined,
  } as SessionRecord;
  const binding = await ctx.getSandboxBinding(t, run.environment_id);
  if (!binding) throw new Error("environment binding lost");

  const trajectory = await buildTrajectory(session, {
    fetchAllEvents: () => fetchSessionEvents(ctx, run, sessionId),
    fetchFullStatus: async (): Promise<FullStatus | null> => {
      const res = await fwd(binding, `/sessions/${sessionId}/full-status`, "GET");
      if (!res.ok) return null;
      return (await res.json()) as FullStatus;
    },
  });

  // Trajectory v1 envelope enrichment — task_id / group_id / outcome /
  // reward all wired BEFORE storage so the persisted trajectory is
  // self-describing. Phase 3 (Console UI) reads these directly.
  trajectory.task_id = task.spec.id;
  trajectory.group_id = run.id;
  if (outcomeOverride) {
    trajectory.outcome = outcomeOverride;
  } else if (trial.error && /timeout/i.test(trial.error)) {
    trajectory.outcome = "timeout";
  }
  trajectory.reward = reward;

  // Trajectory storage goes through services.kv (CF: CONFIG_KV; Node:
  // SqlKvStore). Same key shape both runtimes.
  await services.kv.put(kvKey(t, "trajectory", trajectory.trajectory_id), JSON.stringify(trajectory));
  return { trajectory_id: trajectory.trajectory_id, final_reward: reward.final_reward };
}

async function postUserToolConfirmation(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  sessionId: string,
  toolUseId: string,
  result: "allow" | "deny",
): Promise<void> {
  const binding = await ctx.getSandboxBinding(run.tenant_id, run.environment_id);
  if (!binding) throw new Error("environment binding lost");
  await fwd(binding, `/sessions/${sessionId}/event`, "POST", JSON.stringify({
    type: "user.tool_confirmation",
    tool_use_id: toolUseId,
    result,
  }));
}

async function postUserCustomToolResult(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  sessionId: string,
  customToolUseId: string,
  content: string,
): Promise<void> {
  const binding = await ctx.getSandboxBinding(run.tenant_id, run.environment_id);
  if (!binding) throw new Error("environment binding lost");
  await fwd(binding, `/sessions/${sessionId}/event`, "POST", JSON.stringify({
    type: "user.custom_tool_result",
    custom_tool_use_id: customToolUseId,
    content: [{ type: "text", text: content }],
  }));
}

/** Restrict a trial's frozen Agent snapshot to its explicitly allowed MCP
 * surface. This is defense in depth with the verifier: unselected MCP tools
 * are absent at runtime, rather than merely ignored after execution. */
export function scopeAgentSnapshotForTask<T extends { mcp_servers?: Array<{ name: string; allowed_tools?: string[]; denied_tools?: string[] }>; tools?: unknown[] }>(
  agentSnapshot: T,
  allowedTools?: Array<{ server_name: string; tool_name: string }>,
  disabledBuiltinTools?: string[],
): T {
  if (!allowedTools?.length && !disabledBuiltinTools?.length) return agentSnapshot;
  const namesByServer = new Map<string, Set<string>>();
  for (const tool of allowedTools ?? []) {
    const names = namesByServer.get(tool.server_name) ?? new Set<string>();
    names.add(tool.tool_name);
    namesByServer.set(tool.server_name, names);
  }
  return {
    ...agentSnapshot,
    ...(allowedTools?.length ? { mcp_servers: (agentSnapshot.mcp_servers ?? [])
      .filter((server) => namesByServer.has(server.name))
      .map((server) => ({
        ...server,
        allowed_tools: [...namesByServer.get(server.name)!],
        denied_tools: undefined,
      })) } : {}),
    ...(disabledBuiltinTools?.length ? { tools: (agentSnapshot.tools ?? []).map((tool) => {
      const config = tool as { type?: string; configs?: Array<Record<string, unknown>> };
      return config.type === "agent_toolset_20260401"
      ? { ...config, configs: [
        ...(config.configs ?? []).filter((entry) => !disabledBuiltinTools.includes(String(entry.name))),
        ...disabledBuiltinTools.map((name) => ({ name, enabled: false })),
      ] }
      : tool;
    }) } : {}),
  } as T;
}

function performanceFromEvents(events: StoredEvent[]): EvalTrialResult["performance"] | undefined {
  const timed = events.map((event) => ({
    type: event.type,
    ts: (event as unknown as { ts?: unknown }).ts,
    data: (event as unknown as { data?: unknown }).data,
  })).filter((event): event is { type: string; ts: number | string; data: Record<string, unknown> | string } =>
    (typeof event.ts === "number" || typeof event.ts === "string") && (typeof event.data === "string" || (!!event.data && typeof event.data === "object")),
  );
  return timed.length ? projectTrialPerformance(timed) : undefined;
}

/** Read the canonical event log used by both turn-completion gating and
 * trajectory construction. This keeps the gate and verifier in sync. */
async function fetchSessionEvents(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  sessionId: string,
): Promise<StoredEvent[]> {
  const binding = await ctx.getSandboxBinding(run.tenant_id, run.environment_id);
  if (!binding) return [];
  const all: StoredEvent[] = [];
  let afterSeq = 0;
  while (true) {
    const res = await fwd(binding, `/sessions/${sessionId}/events?limit=1000&order=asc&after_seq=${afterSeq}`, "GET");
    if (!res.ok) return [];
    const body = (await res.json()) as { data?: Array<StoredEvent | Record<string, unknown>>; has_more?: boolean };
    const batch = (body.data || []).map(toStoredEvent);
    all.push(...batch);
    if (!body.has_more || batch.length === 0) break;
    afterSeq = batch[batch.length - 1]!.seq;
  }
  return all;
}

/**
 * A newly created session starts life as `idle` while its user message waits
 * for an execution worker. A status-only check would treat that initial idle
 * as a completed turn when the eval tick is faster than queue pickup. Require
 * the latest user message to be followed by a running → idle lifecycle before
 * exposing its trajectory to a verifier.
 */
export function latestUserTurnCompleted(events: StoredEvent[]): boolean {
  let latestUserMessage = -1;
  for (let index = events.length - 1; index >= 0; index--) {
    if (
      events[index]!.type === "user.message"
      || events[index]!.type === "user.tool_confirmation"
      || events[index]!.type === "user.custom_tool_result"
    ) {
      latestUserMessage = index;
      break;
    }
  }
  if (latestUserMessage < 0) return false;
  let sawRunning = false;
  for (let index = latestUserMessage + 1; index < events.length; index++) {
    const type = events[index]!.type;
    if (type === "session.status_running") sawRunning = true;
    if (sawRunning && type === "session.status_idle") return true;
  }
  return false;
}

export function pendingToolConfirmation(
  events: StoredEvent[],
  toolName: string,
): string | undefined {
  const confirmed = new Set<string>();
  for (const event of events) {
    if (event.type !== "user.tool_confirmation") continue;
    const data = eventData(event);
    if (typeof data?.tool_use_id === "string") confirmed.add(data.tool_use_id);
  }
  for (const event of events) {
    if (event.type !== "session.requires_action") continue;
    const data = eventData(event);
    if (
      data?.action_type === "tool_confirmation"
      && data.tool_name === toolName
      && typeof data.tool_use_id === "string"
      && !confirmed.has(data.tool_use_id)
    ) return data.tool_use_id;
  }
  return undefined;
}

/** Find an unresolved custom action by its configured tool name. */
export function pendingCustomToolResult(
  events: StoredEvent[],
  toolName: string,
): string | undefined {
  const resolved = new Set<string>();
  for (const event of events) {
    if (event.type !== "user.custom_tool_result") continue;
    const data = eventData(event);
    if (typeof data?.custom_tool_use_id === "string") resolved.add(data.custom_tool_use_id);
  }
  for (const event of events) {
    if (event.type !== "session.requires_action") continue;
    const data = eventData(event);
    if (
      data?.action_type === "custom_tool_result"
      && data.tool_name === toolName
      && typeof data.tool_use_id === "string"
      && !resolved.has(data.tool_use_id)
    ) return data.tool_use_id;
  }
  return undefined;
}

/**
 * Returns the first canonical action which has not yet received its matching
 * user event. A Session may correctly be idle at this boundary: idle means a
 * harness turn stopped, not that the human-gated evaluation is terminal.
 */
export function pendingSessionAction(
  events: StoredEvent[],
): { action_type: string; tool_name?: string; tool_use_id: string } | undefined {
  const confirmed = new Set<string>();
  const customResults = new Set<string>();
  for (const event of events) {
    const data = eventData(event);
    if (event.type === "user.tool_confirmation" && typeof data?.tool_use_id === "string") {
      confirmed.add(data.tool_use_id);
    }
    if (event.type === "user.custom_tool_result" && typeof data?.custom_tool_use_id === "string") {
      customResults.add(data.custom_tool_use_id);
    }
  }
  for (const event of events) {
    if (event.type !== "session.requires_action") continue;
    const data = eventData(event);
    if (typeof data?.action_type !== "string" || typeof data.tool_use_id !== "string") continue;
    if (data.action_type === "tool_confirmation" && confirmed.has(data.tool_use_id)) continue;
    if (data.action_type === "custom_tool_result" && customResults.has(data.tool_use_id)) continue;
    return {
      action_type: data.action_type,
      ...(typeof data.tool_name === "string" ? { tool_name: data.tool_name } : {}),
      tool_use_id: data.tool_use_id,
    };
  }
  return undefined;
}

function eventData(event: StoredEvent): Record<string, unknown> | undefined {
  if (event.data && typeof event.data === "object") return event.data as Record<string, unknown>;
  if (typeof event.data !== "string") return undefined;
  try {
    const data = JSON.parse(event.data);
    return data && typeof data === "object" ? data as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function toStoredEvent(raw: StoredEvent | Record<string, unknown>): StoredEvent {
  if ("data" in raw) return raw as StoredEvent;
  const { type, seq, ts, ...data } = raw as { type?: unknown; seq?: unknown; ts?: unknown } & Record<string, unknown>;
  return {
    type: typeof type === "string" ? type : "unknown",
    seq: typeof seq === "number" ? seq : 0,
    ts: typeof ts === "number" ? ts : Date.now(),
    data,
  } as unknown as StoredEvent;
}

function dependencyFailureFromEvents(events: StoredEvent[]): {
  source: "model" | "mcp" | "credentials";
  category: "model_unavailable" | "mcp_unavailable" | "credentials_unavailable";
} | undefined {
  for (const event of events) {
    if (event.type !== "session.error") continue;
    const detail = JSON.stringify(event.data ?? "").toLowerCase();
    if (/unauthori[sz]ed|forbidden|oauth|credential|\b401\b|\b403\b/.test(detail)) {
      return { source: "credentials", category: "credentials_unavailable" };
    }
    if (/\bmcp\b/.test(detail) && /unavailable|connection|connect|timeout|rate.?limit|\b429\b/.test(detail)) {
      return { source: "mcp", category: "mcp_unavailable" };
    }
    if (/model|provider|inference/.test(detail) && /unavailable|timeout|rate.?limit|overloaded|\b429\b/.test(detail)) {
      return { source: "model", category: "model_unavailable" };
    }
  }
  return undefined;
}

function attributeTrialFailure(
  trial: EvalTrialResult,
  failure: {
    failure_category: NonNullable<EvalTrialResult["failure_category"]>;
    failure_attribution: EvalTrialResult["failure_attribution"];
    failure_source: NonNullable<EvalTrialResult["failure_source"]>;
    failure_retryable: boolean;
    failure_attribution_confidence: NonNullable<EvalTrialResult["failure_attribution_confidence"]>;
  },
): void {
  Object.assign(trial, failure);
}

async function persistFailureTrajectory(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  task: EvalTaskResult,
  trial: EvalTrialResult,
  sessionId: string,
  outcome: Trajectory["outcome"],
  reasonHint: string,
): Promise<void> {
  try {
    const reward = await synthesizeNoRunReward(reasonHint);
    const result = await buildAndStoreTrajectory(ctx, run, task, trial, sessionId, reward, outcome);
    trial.trajectory_id = result.trajectory_id;
    trial.reward = result.final_reward;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logWarn(
      { op: "eval.failure_trajectory.skip", run_id: run.id, task_id: task.spec.id, session_id: sessionId, err: msg },
      "could not build failure-trial trajectory; trial.failed without trajectory_id",
    );
  }
}

// ---------- Single-tick advance (per-trial) ----------

async function advanceTrial(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  task: EvalTaskResult,
  trial: EvalTrialResult,
): Promise<boolean> {
  if (trial.status === "completed" || trial.status === "failed") return false;

  if (trial.status === "pending") {
    let sessionId: string | undefined;
    try {
      sessionId = await createTaskSession(ctx, run, task, trial);
      trial.session_id = sessionId;
      trial.status = "running";
      trial.started_at = new Date().toISOString();
      trial.attempts ??= [];
      trial.attempts.push({
        attempt_index: (trial.attempts.at(-1)?.attempt_index ?? 0) + 1,
        status: "running",
        session_id: sessionId,
        started_at: trial.started_at,
      });
      trial.current_message_index = 0;
      if (!ctx.prepareEvalFixtureInSessionRuntime) {
        if (task.spec.setup_files && task.spec.setup_files.length > 0) {
          await writeSetupFiles(ctx, run, sessionId, task.spec.setup_files);
        }
        if (task.spec.setup_script && task.spec.setup_script.trim().length > 0) {
          await runSetupScript(ctx, run, sessionId, task.spec.setup_script);
        }
      }
      await postUserMessage(ctx, run, sessionId, task.spec.messages[0]);
      return true;
    } catch (err: unknown) {
      trial.status = "failed";
      trial.error = err instanceof Error ? err.message : String(err);
      attributeTrialFailure(trial, {
        failure_category: /setup/i.test(trial.error) ? "setup_failed" : /environment|binding|worker/i.test(trial.error) ? "environment_unavailable" : "agent_execution_failed",
        failure_attribution: "platform",
        failure_source: /setup|environment|binding|worker/i.test(trial.error) ? "sandbox" : "harness",
        failure_retryable: /environment|binding|worker/i.test(trial.error),
        failure_attribution_confidence: /setup|environment|binding|worker/i.test(trial.error) ? "high" : "low",
      });
      trial.evaluation_status = "inconclusive";
      trial.ended_at = new Date().toISOString();
      if (sessionId) {
        await persistFailureTrajectory(ctx, run, task, trial, sessionId, "failure", trial.error);
      }
      return true;
    }
  }

  if (!trial.session_id) {
    trial.status = "failed";
    trial.error = "running trial missing session_id";
    attributeTrialFailure(trial, {
      failure_category: "agent_execution_failed",
      failure_attribution: "platform",
      failure_source: "scheduler",
      failure_retryable: false,
      failure_attribution_confidence: "high",
    });
    trial.evaluation_status = "inconclusive";
    return true;
  }

  const timeoutMs = task.spec.timeout_ms ?? 3_600_000;
  if (trial.started_at) {
    const elapsed = Date.now() - Date.parse(trial.started_at);
    if (elapsed > timeoutMs) {
      trial.status = "failed";
      trial.error = `trial timeout: ${Math.round(elapsed / 1000)}s exceeded budget ${Math.round(timeoutMs / 1000)}s (m_idx=${trial.current_message_index ?? 0})`;
      attributeTrialFailure(trial, {
        failure_category: "agent_timed_out",
        failure_attribution: undefined,
        failure_source: "unknown",
        failure_retryable: false,
        failure_attribution_confidence: "low",
      });
      trial.evaluation_status = "inconclusive";
      trial.ended_at = new Date().toISOString();
      await persistFailureTrajectory(ctx, run, task, trial, trial.session_id, "timeout", trial.error);
      return true;
    }
  }

  const status = await getSessionStatus(ctx, run, trial.session_id);
  if (status !== "idle") return false;

  // `idle` is also the state of a newly created session whose message is
  // still waiting in the execution queue. Do not advance a multi-message
  // task until the current message has actually completed a full turn.
  const currentTurnEvents = await fetchSessionEvents(ctx, run, trial.session_id);
  if (!latestUserTurnCompleted(currentTurnEvents)) return false;

  const confirmationIndex = trial.current_confirmation_index ?? 0;
  const confirmation = task.spec.confirmations?.[confirmationIndex];
  if (confirmation) {
    const toolUseId = pendingToolConfirmation(currentTurnEvents, confirmation.tool_name);
    if (!toolUseId) {
      trial.status = "failed";
      trial.error = `expected ${confirmation.tool_name} tool confirmation was not requested`;
      attributeTrialFailure(trial, {
        failure_category: "verifier_failed",
        failure_attribution: "capability",
        failure_source: "harness",
        failure_retryable: false,
        failure_attribution_confidence: "high",
      });
      trial.evaluation_status = "failed";
      trial.ended_at = new Date().toISOString();
      await persistFailureTrajectory(ctx, run, task, trial, trial.session_id, "failure", trial.error);
      return true;
    }
    await postUserToolConfirmation(ctx, run, trial.session_id, toolUseId, confirmation.result);
    trial.current_confirmation_index = confirmationIndex + 1;
    return true;
  }

  const customToolResultIndex = trial.current_custom_tool_result_index ?? 0;
  const customToolResult = task.spec.custom_tool_results?.[customToolResultIndex];
  if (customToolResult) {
    const customToolUseId = pendingCustomToolResult(currentTurnEvents, customToolResult.tool_name);
    if (!customToolUseId) {
      trial.status = "failed";
      trial.error = `expected ${customToolResult.tool_name} custom tool result was not requested`;
      attributeTrialFailure(trial, {
        failure_category: "verifier_failed",
        failure_attribution: "capability",
        failure_source: "harness",
        failure_retryable: false,
        failure_attribution_confidence: "high",
      });
      trial.evaluation_status = "failed";
      trial.ended_at = new Date().toISOString();
      await persistFailureTrajectory(ctx, run, task, trial, trial.session_id, "failure", trial.error);
      return true;
    }
    await postUserCustomToolResult(ctx, run, trial.session_id, customToolUseId, customToolResult.content);
    trial.current_custom_tool_result_index = customToolResultIndex + 1;
    return true;
  }

  // Do not treat the normal idle boundary before a human/external action as
  // the end of an Eval. The same runner will observe the appended canonical
  // user event on a later tick and resume finalization from the Event Log.
  const pendingAction = pendingSessionAction(currentTurnEvents);
  if (pendingAction) {
    trial.pending_action = pendingAction;
    return false;
  }
  trial.pending_action = undefined;

  const nextIndex = (trial.current_message_index ?? 0) + 1;
  if (nextIndex < task.spec.messages.length) {
    try {
      await postUserMessage(ctx, run, trial.session_id, task.spec.messages[nextIndex]);
      trial.current_message_index = nextIndex;
      return true;
    } catch (err: unknown) {
      trial.status = "failed";
      trial.error = err instanceof Error ? err.message : String(err);
      attributeTrialFailure(trial, {
        failure_category: "agent_execution_failed",
        failure_attribution: "platform",
        failure_source: "harness",
        failure_retryable: true,
        failure_attribution_confidence: "low",
      });
      trial.evaluation_status = "inconclusive";
      trial.ended_at = new Date().toISOString();
      await persistFailureTrajectory(ctx, run, task, trial, trial.session_id, "failure", trial.error);
      return true;
    }
  }

  // All messages sent and session idle → build trajectory + run verifier.
  try {
    const placeholder = await synthesizeNoRunReward("pre-verify placeholder");
    const built = await buildAndStoreTrajectory(ctx, run, task, trial, trial.session_id, placeholder);
    const t = run.tenant_id;
    const services = await ctx.getServicesForTenant(t);
    const stored = await services.kv.get(kvKey(t, "trajectory", built.trajectory_id));
    if (!stored) throw new Error(`trajectory ${built.trajectory_id} disappeared after store`);
    const trajectory = JSON.parse(stored) as Trajectory;
    const performance = performanceFromEvents(trajectory.events as StoredEvent[]);
    if (performance) trial.performance = performance;
    if (!latestUserTurnCompleted(trajectory.events)) {
      throw new Error("latest user message has not completed its running-to-idle lifecycle");
    }
    const dependencyFailure = dependencyFailureFromEvents(trajectory.events);
    if (dependencyFailure) {
      const reward = await synthesizeNoRunReward(`${dependencyFailure.source} dependency unavailable`);
      trajectory.reward = reward;
      await services.kv.put(kvKey(t, "trajectory", built.trajectory_id), JSON.stringify(trajectory));
      trial.trajectory_id = built.trajectory_id;
      trial.status = "completed";
      trial.ended_at = new Date().toISOString();
      trial.reward = reward.final_reward;
      trial.verifier = {
        id: reward.verifier_id ?? "eval-runner.unknown-verifier",
        computed_at: reward.computed_at ?? trial.ended_at,
        raw_rewards: reward.raw_rewards,
        explanation: reward.explanation,
        evidence: reward.evidence,
      };
      trial.evaluation_status = "inconclusive";
      attributeTrialFailure(trial, {
        failure_category: dependencyFailure.category,
        failure_attribution: "dependency",
        failure_source: dependencyFailure.source,
        failure_retryable: true,
        failure_attribution_confidence: "low",
      });
      return true;
    }
    const reward = await runVerifier(ctx, run, task, trial, trial.session_id, trajectory);
    trajectory.reward = reward;
    await services.kv.put(
      kvKey(t, "trajectory", built.trajectory_id),
      JSON.stringify(trajectory),
    );

    trial.trajectory_id = built.trajectory_id;
    trial.status = "completed";
    trial.ended_at = new Date().toISOString();
    trial.reward = reward.final_reward;
    trial.verifier = {
      id: reward.verifier_id ?? "eval-runner.unknown-verifier",
      computed_at: reward.computed_at ?? trial.ended_at,
      raw_rewards: reward.raw_rewards,
      explanation: reward.explanation,
      evidence: reward.evidence,
    };
    const verifierErrored = "verifier_error" in reward.raw_rewards || "spec_invalid" in reward.raw_rewards;
    // Generated Skill eval cases can be executed before their author provides
    // a deterministic assertion. Preserve the successful trajectory, but do
    // not misrepresent execution completion as a quality or trigger pass.
    const needsAuthorAssertion = run.metadata?.evaluation_status === "executed_needs_assertion";
    trial.evaluation_status = needsAuthorAssertion
      ? "inconclusive"
      : reward.final_reward > 0 ? "passed" : verifierErrored ? "inconclusive" : "failed";
    if (needsAuthorAssertion) {
      trial.error = "executed successfully; add an author assertion before treating this case as passed";
    }
    if (reward.final_reward <= 0) {
      trial.error = reward.explanation ?? "verifier rejected the trial";
      attributeTrialFailure(trial, {
        failure_category: verifierErrored ? "verifier_error" : "verifier_failed",
        failure_attribution: verifierErrored ? "platform" : "capability",
        failure_source: "verifier",
        failure_retryable: verifierErrored,
        failure_attribution_confidence: "high",
      });
    }
    return true;
  } catch (err: unknown) {
    // The retry budget is wall-clock based rather than tick-count based: a
    // 10-second scheduler must not collapse the historic ~3 minute recovery
    // window to 30 seconds.
    const msg = err instanceof Error ? err.message : String(err);
    trial.finalize_retry_count = (trial.finalize_retry_count ?? 0) + 1;
    trial.finalize_started_at ??= new Date().toISOString();
    const retryElapsedMs = Date.now() - Date.parse(trial.finalize_started_at);
    if (retryElapsedMs >= 180_000) {
      trial.status = "failed";
      trial.error = `events_unavailable_during_finalize (${trial.finalize_retry_count} attempts over ${Math.round(retryElapsedMs / 1000)}s): ${msg.slice(0, 200)}`;
      attributeTrialFailure(trial, {
        failure_category: "environment_unavailable",
        failure_attribution: "platform",
        failure_source: "sandbox",
        failure_retryable: true,
        failure_attribution_confidence: "high",
      });
      trial.evaluation_status = "inconclusive";
      trial.ended_at = new Date().toISOString();
    }
    return true;
  }
}

async function advanceTask(
  ctx: EvalRunnerContext,
  run: EvalRunRecord,
  task: EvalTaskResult,
): Promise<boolean> {
  if (task.status === "completed" || task.status === "failed") return false;

  let progressed = false;
  for (const trial of task.trials) {
    if (trial.status === "pending" || trial.status === "running") {
      const changed = await advanceTrial(ctx, run, task, trial);
      if (changed) progressed = true;
    }
  }

  const completed = task.trials.filter((t) => t.status === "completed").length;
  const failed = task.trials.filter((t) => t.status === "failed").length;
  // Execution completion and evaluation success are intentionally distinct:
  // a verifier can reject an otherwise healthy session. The list/detail pass
  // counters must reflect the latter, not merely `status === completed`.
  task.trial_pass_count = task.trials.filter((trial) =>
    trial.evaluation_status === "passed" ||
    (!trial.evaluation_status && trial.status === "completed" && (trial.reward ?? 1) > 0),
  ).length;
  task.trial_total = task.trials.length;
  if (completed + failed === task.trials.length) {
    if (completed === task.trials.length) {
      task.status = "completed";
    } else {
      task.status = "failed";
      task.error = task.trials.find((t) => t.error)?.error;
    }
  } else {
    task.status = "running";
  }
  return progressed;
}

async function advanceRun(ctx: EvalRunnerContext, run: EvalRunRecord, leaseOwner?: string): Promise<void> {
  if (run.status === "completed" || run.status === "failed") return;

  if (run.status === "pending") {
    run.status = "running";
    run.started_at = new Date().toISOString();
  }

  let progressed = false;
  for (const task of run.tasks) {
    if (task.status !== "pending" && task.status !== "running") continue;
    const changed = await advanceTask(ctx, run, task);
    if (changed) progressed = true;
  }

  run.completed_count = run.tasks.filter((t) => t.status === "completed").length;
  run.failed_count = run.tasks.filter((t) => t.status === "failed").length;

  if (run.completed_count + run.failed_count === run.task_count) {
    run.status = run.failed_count > 0 && run.completed_count === 0 ? "failed" : "completed";
    run.ended_at = new Date().toISOString();
    await saveRun(ctx, run, leaseOwner);
    return;
  }

  if (progressed) await saveRun(ctx, run, leaseOwner);
}

// ---------- Public entry point ----------

/**
 * Cross-shard scan: list active eval runs on every shard via the
 * services-level fan-out abstraction, advance each one, save updated
 * state back. Called by the cron tick on both runtimes.
 */
export async function tickEvalRuns(
  ctx: EvalRunnerContext,
): Promise<{ advanced: number; total: number }> {
  let advanced = 0;
  let total = 0;
  const perShard = await ctx.forEachShard(async (services) => {
    const activeRows = await services.evals.listActive();
    return activeRows;
  });
  for (const activeRows of perShard) {
    total += activeRows.length;
    for (const row of activeRows) {
      const metadata = (row.results as { metadata?: Record<string, unknown> } | null)?.metadata;
      // Temporal-backed Eval Runs are advanced exclusively by the Temporal
      // Workflow. Leaving them in the active index is intentional for API
      // visibility, but the legacy cron runner must never touch them.
      if (metadata?.execution_engine === "temporal") continue;
      const run = rowToRecord(row);
      const services = await ctx.getServicesForTenant(run.tenant_id);
      const leaseOwner = `eval-tick:${crypto.randomUUID()}`;
      if (services.evidence && !await services.evidence.tryAcquireRunLease({
        tenant_id: run.tenant_id,
        run_id: run.id,
        owner: leaseOwner,
        ttl_ms: 60_000,
      })) continue;
      try {
        await advanceRun(ctx, run, leaseOwner);
        advanced++;
      } catch (err: unknown) {
        run.status = "failed";
        run.error = err instanceof Error ? err.message : String(err);
        run.ended_at = new Date().toISOString();
        await saveRun(ctx, run, leaseOwner);
      } finally {
        await services.evidence?.releaseRunLease({
          tenant_id: run.tenant_id,
          run_id: run.id,
          owner: leaseOwner,
        });
      }
    }
  }
  return { advanced, total };
}

export { loadRun };

// SessionRegistry — Node thin shell around the unified SessionStateMachine.
//
// One SessionRegistry per process; one SessionStateMachine per active
// session, lazily created on first request. The shell's job is:
//
//   1. Hold the per-process deps (sql, hub, services, env-derived
//      config) in its closure.
//   2. Lazily build a SessionStateMachine on first access. The machine
//      itself owns the per-session sandbox + adapter.
//   3. Run a one-shot bootstrap() at process start to wake any session
//      whose row was left status='running' by a prior process (orphan
//      recovery via the unified machine.onWake path).
//
// Mirrors what apps/agent's SessionDO will become in Phase 3 (a thin
// shell around the same machine, with `alarm()` instead of bootstrap()
// as the orphan-detection trigger).
//
// Sandbox provisioning (memory mounts, /mnt/session/outputs, vault
// outbound, optional workspace-restore) is delegated to the
// SandboxOrchestrator from `@open-managed-agents/sandbox/orchestrator`
// — same interface CF wires for the OmaSandbox path. Per-runtime
// mounters were removed in P5.

import { join } from "node:path";
import {
  RuntimeAdapterImpl,
  SessionStateMachine,
} from "@open-managed-agents/session-runtime";
import type { SqlClient } from "@open-managed-agents/sql-client";
import { SqlStreamRepo, type SqlEventLog } from "@open-managed-agents/event-log/sql";
import type { SandboxExecutor } from "@open-managed-agents/sandbox";
import type { ManagedSandboxController } from "@open-managed-agents/sandbox";
import type {
  OrchestratorMemoryMount,
  SandboxOrchestrator,
} from "@open-managed-agents/sandbox/orchestrator";
import type { AgentService } from "@open-managed-agents/agents-store";
import type { MemoryStoreService } from "@open-managed-agents/memory-store";
import type { SessionService } from "@open-managed-agents/sessions-store";
import type { FileService } from "@open-managed-agents/files-store";
import type { BlobStore } from "@open-managed-agents/blob-store";
import type { NodeSessionSecretStore } from "./lib/node-session-secret-store.js";
import { hasIterationBaselineMarker, materializeBranchBaseline, materializeIterationBaseline } from "./lib/node-session-branch-mounter.js";
import { clearLocalIterationWorkspace, iterationBaselineAction, shouldRestoreWorkspaceBackupForIterationBaseline } from "./lib/node-session-iteration-baseline-policy.js";
import type {
  AgentConfig,
  SessionEvent,
  SessionProvisioningPhase,
  UserCustomToolResultEvent,
  UserMessageEvent,
  UserToolConfirmationEvent,
} from "@open-managed-agents/shared";
import { describeHarnessFailure } from "@open-managed-agents/shared";
import { decisionBinding, getToolPermission } from "@open-managed-agents/agent/harness/tools";
import type { LanguageModel } from "ai";
import { getLogger } from "@open-managed-agents/observability";
import type { EventStreamHub } from "./lib/event-stream-hub.js";
import { NodeSessionFileMounter, fileIdsReferencedByMessages } from "./lib/node-session-file-mounter.js";
import type { SessionAttachmentManifestEntry } from "./lib/node-session-file-mounter.js";
import type { PinnedPaperlessDocument } from "./lib/paperless-document.js";

const log = getLogger("session-registry");

function sessionRuntimeLogger(sessionId: string) {
  const logger = getLogger("session-runtime").child({ session_id: sessionId });
  return {
    warn: (msg: string, context?: unknown) => logger.warn(
      typeof context === "object" && context !== null ? context as Record<string, unknown> : {},
      msg,
    ),
    log: (msg: string) => logger.info(msg),
  };
}

type TurnPresentationRequest = {
  mode?: unknown;
  renderers?: unknown;
};

/**
 * The client cannot grant presentation privileges. It may only narrow the
 * agent allowlist to adapters it has installed for this turn.
 */
export function resolvePresentationForTurn(agent: AgentConfig, metadata: unknown): AgentConfig {
  const request = (metadata as { presentation?: TurnPresentationRequest } | undefined)?.presentation;
  if (request?.mode === "off") return { ...agent, presentation: { ...agent.presentation, mode: "off" } };
  const clientRenderers = Array.isArray(request?.renderers)
    ? request.renderers.filter((renderer): renderer is { renderer: string; version: string } => Boolean(renderer)
      && typeof (renderer as { renderer?: unknown }).renderer === "string"
      && typeof (renderer as { version?: unknown }).version === "string")
    : [];
  const clientKeys = new Set(clientRenderers.map((renderer) => `${renderer.renderer}@${renderer.version}`));
  const allowed = agent.presentation?.renderers ?? agent.presentation?.capabilities ?? [];
  return {
    ...agent,
    presentation: {
      ...agent.presentation,
      mode: "auto",
      renderers: allowed.filter((renderer) => clientKeys.has(`${renderer.renderer}@${renderer.version}`)),
    },
  };
}
type ProvisioningEventInput = {
  type:
    | "session.provisioning_started"
    | "session.provisioning_progress"
    | "session.provisioning_completed"
    | "session.provisioning_degraded"
    | "session.provisioning_failed";
  phase: SessionProvisioningPhase;
  source?: "environment_preparation" | "skill_preflight" | "sandbox_orchestrator";
  skill_id?: string;
  runtime?: "python" | "node" | "system";
  message?: string;
  status?: "running" | "completed";
  retryable?: boolean;
};

/**
 * Derive the next preparation cycle from the durable session log. The
 * registry is deliberately process-local and may rebuild a session after each
 * assignment, so a fixed attempt=1 makes a restore look like a first boot.
 */
export function deriveProvisioningCycle(events: readonly SessionEvent[]): {
  attempt: number;
  restoring: boolean;
} {
  let highestAttempt = 0;
  let restoring = false;
  for (const event of events) {
    if (!event.type.startsWith("session.provisioning_")) continue;
    const attempt = (event as { attempt?: unknown }).attempt;
    if (typeof attempt === "number") highestAttempt = Math.max(highestAttempt, attempt);
    if (event.type === "session.provisioning_completed" && event.phase === "ready") {
      restoring = true;
    }
  }
  return { attempt: highestAttempt + 1, restoring };
}

export interface DelegationBridge {
  delegateToAgent?: (agentId: string, message: string) => Promise<string>;
}

export interface SessionRegistryDeps {
  sql: SqlClient;
  hub: EventStreamHub;
  agentsService: AgentService;
  memoryService: MemoryStoreService;
  sessionsService: SessionService;
  filesService: FileService;
  filesBlob: BlobStore;
  paperlessBytes?: (tenantId: string, resource: PinnedPaperlessDocument) => Promise<Uint8Array>;
  sessionSecrets?: Pick<NodeSessionSecretStore, "get" | "deleteAllForSession">;
  /** Sandbox provisioning — vault outbound, mounts, backup-restore.
   *  Replaces the per-runtime buildMemoryMounter / buildSessionOutputsMounter
   *  hooks from before P5. */
  sandboxOrchestrator: SandboxOrchestrator;

  /** Build the per-session event log. Mirrors main-node's existing
   *  newEventLog(sid) — keeps the stamp closure local to the shell. */
  newEventLog(sessionId: string): SqlEventLog;

  /** Build the per-session sandbox. The shell knows how to assemble a
   *  LocalSubprocess / E2B / Daytona / etc., the machine doesn't. */
  buildSandbox(sessionId: string, workdir: string, tenantId: string): Promise<SandboxExecutor>;

  /** Prepare environment-declared dependencies before tools or a harness can run. */
  prepareSandbox?(
    sandbox: SandboxExecutor,
    input: { tenantId: string; environmentId?: string; agent: AgentConfig },
    onProgress?: (event: ProvisioningEventInput) => void | Promise<void>,
  ): Promise<{ warnings?: Array<{ source: string; message: string; details?: Record<string, unknown> }> } | void>;

  /** Durable provider lifecycle. Present in async embedded mode; legacy mode
   *  continues to use buildSandbox directly. */
  managedSandboxes?: ManagedSandboxController;
  /** Immutable selected-output files copied during branch creation. */
  readBranchBaseline?: (input: { tenantId: string; sessionId: string }) => Promise<Array<{ path: string; content: string; encoding: "base64" }>>;
  /** One-iteration input selected for this Session; consumed only after materialization. */
  readIterationBaseline?: (input: { tenantId: string; sessionId: string }) => Promise<{ baseline_id: string; files: Array<{ path: string; content: string; encoding: "base64" }> } | null>;
  removeIterationBaseline?: (input: { tenantId: string; sessionId: string }) => Promise<void>;
  iterationSandboxAbsent?: (input: { tenantId: string; environmentId: string; sessionId: string }) => Promise<boolean>;

  /** Build the LanguageModel for the agent. Reads env, applies custom
   *  headers, picks the right provider. Async for model card lookup. */
  buildModel(agent: AgentConfig, tenantId: string): LanguageModel | Promise<LanguageModel>;

  /** Build harness tools. Returns the tools dict the harness expects. */
  buildTools(
    agent: AgentConfig,
    sandbox: SandboxExecutor,
    ctx: {
      sessionId: string;
      tenantId: string;
      delegateToAgent: (agentId: string, message: string) => Promise<string>;
      broadcastEvent: (event: SessionEvent) => Promise<void>;
      /** Keep execute() on OMA always_ask tools while processing approval. */
      forConfirmation?: boolean;
      getModel?: () => Promise<LanguageModel>;
    },
  ): Promise<unknown>;

  /** Build harness instance + context. Each is platform-neutral so the
   *  machine just calls .run(ctx). */
  buildHarness(agent: AgentConfig): { run: (ctx: unknown) => Promise<void> };
  onHarnessCompleted?(sessionId: string, pendingAction: boolean): Promise<void>;
  buildHarnessContext(input: {
    agent: AgentConfig;
    userMessage: UserMessageEvent;
    sandbox: SandboxExecutor;
    tools: unknown;
    model: LanguageModel;
    abortSignal?: AbortSignal;
    sessionId: string;
    eventLog: SqlEventLog;
    tenantId: string;
    delegation: DelegationBridge;
    attachmentManifest: readonly SessionAttachmentManifestEntry[];
  }): Promise<unknown>;

  /** Sandbox workdir root, e.g. /app/data/sandboxes. Per-session dirs
   *  are joined under it. */
  sandboxWorkdirRoot: string;

  /** SQL dialect under the SqlClient. Threaded through to SqlStreamRepo
   *  so its appendChunk picks the right JSON-array append (json_insert
   *  on sqlite, jsonb concat on postgres). */
  sqlDialect?: "sqlite" | "postgres";
}

const latestTurnBoundary = (events: SessionEvent[]) => events.findLast((event) =>
  event.type === "session.status_running" || event.type === "session.status_idle" || event.type === "user.interrupt",
);

interface SessionEntry {
  machine: SessionStateMachine;
  runToolConfirmation(agentId: string, event: UserToolConfirmationEvent): Promise<void>;
  runCustomToolResult(agentId: string, event: UserCustomToolResultEvent): Promise<void>;
  sandbox: SandboxExecutor;
  eventLog: SqlEventLog;
  ownerToken: string | null;
  environmentId: string | null;
  fileMounter: NodeSessionFileMounter;
}

export class SessionRegistry {
  private map = new Map<string, Promise<SessionEntry>>();

  constructor(private deps: SessionRegistryDeps) {}

  /** Persist lifecycle events before broadcasting so consumers can safely
   * resolve the event sequence referenced by webhook deliveries. */
  private async publishLifecycleEvent(
    sessionId: string,
    eventLog: SqlEventLog,
    event: Extract<SessionEvent, {
      type: "session.status_running" | "session.status_idle" | "session.requires_action";
    }>,
  ): Promise<void> {
    const { seq } = await eventLog.appendWithResult(event);
    if (seq !== null) {
      const [stored] = await eventLog.getEventsAsync(seq - 1);
      if (stored) this.deps.hub.publish(sessionId, stored);
    }
  }

  private async publishPreparationEvent(
    sessionId: string,
    eventLog: SqlEventLog,
    event: Extract<SessionEvent, {
      type:
        | "session.error"
        | "session.warning"
        | "session.provisioning_started"
        | "session.provisioning_progress"
        | "session.provisioning_completed"
        | "session.provisioning_degraded"
        | "session.provisioning_failed";
    }>,
  ): Promise<void> {
    await eventLog.appendAsync(event);
    const events = await eventLog.getEventsAsync();
    const stored = events[events.length - 1];
    if (stored) this.deps.hub.publish(sessionId, stored);
  }

  /**
   * Get-or-create the SessionStateMachine for a session. Lazy: the
   * sandbox + adapter aren't built until first access. Cached: the same
   * machine is reused across HTTP requests (so chokidar watcher /
   * recovery / repeated user.messages all hit the same in-memory state).
   */
  async getOrCreate(
    sessionId: string,
    tenantId: string,
    ownership?: { ownerToken: string; environmentId: string },
  ): Promise<SessionEntry> {
    let p = this.map.get(sessionId);
    if (!p) {
      p = this.build(sessionId, tenantId, ownership);
      this.map.set(sessionId, p);
    }
    let entry: SessionEntry;
    try {
      entry = await p;
    } catch (error) {
      // Do not retain a rejected build promise forever. A transient sandbox
      // provisioning failure must allow the next assignment to build again.
      if (this.map.get(sessionId) === p) this.map.delete(sessionId);
      throw error;
    }
    if (
      ownership &&
      (entry.ownerToken !== ownership.ownerToken ||
        entry.environmentId !== ownership.environmentId)
    ) {
      throw new Error(`session ${sessionId} is owned by another work lease`);
    }
    try {
      await entry.fileMounter.sync(entry.sandbox);
    } catch (error) {
      // File materialization occurs after the durable sandbox handle is
      // acquired. Release this exact lease on failure; otherwise the next
      // work assignment observes the cached entry as another owner.
      await this.release(sessionId, ownership?.ownerToken);
      throw error;
    }
    return entry;
  }

  /**
   * Process-startup orphan reconciliation. Reads sessions WHERE
   * status='running' and calls onWake() on each. Survivors of a prior
   * crash get their event log cleaned up (placeholder agent.message +
   * tool_result events injected) and the row flips back to 'idle'.
   *
   * No automatic re-execution of the interrupted turn — the user gets
   * a clean state and can retry by sending a new user.message. Mirrors
   * what apps/main-node did inline before this refactor.
   */
  async bootstrap(): Promise<void> {
    const r = await this.deps.sql
      .prepare(
        `SELECT id, tenant_id FROM sessions WHERE status='running' AND turn_id IS NOT NULL`,
      )
      .all<{ id: string; tenant_id: string }>();
    const rows = r.results ?? [];
    if (rows.length === 0) return;
    log.info({ op: "session_registry.bootstrap", recovering: rows.length }, `bootstrap: recovering ${rows.length} interrupted session(s)`);
    for (const row of rows) {
      try {
        const machine = this.buildRecoveryMachine(row.id, row.tenant_id);
        await machine.onWake();
      } catch (err) {
        log.error(
          { err, op: "session_registry.bootstrap.on_wake_failed", session_id: row.id },
          `bootstrap onWake(${row.id}) failed`,
        );
      }
    }
  }

  /**
   * Tear down all in-process sessions on shutdown. Best-effort; the
   * sessions row stays as-is (status='idle' for normal exits, status=
   * 'running' for kill -9, which the next bootstrap will handle).
   */
  async shutdown(): Promise<void> {
    for (const [sessionId, p] of this.map.entries()) {
      try {
        const entry = await p;
        if (this.deps.managedSandboxes && entry.ownerToken) {
          await this.deps.managedSandboxes.release({
            sessionId,
            ownerToken: entry.ownerToken,
          });
        } else if (entry.sandbox.destroy) {
          await entry.sandbox.destroy();
        }
      } catch {
        /* best-effort */
      }
    }
    this.map.clear();
  }

  /** Persist the current workspace without releasing the sandbox. */
  async checkpoint(
    sessionId: string,
    tenantId: string,
    ownerToken?: string,
  ): Promise<void> {
    const pending = this.map.get(sessionId);
    if (!pending) return;
    const entry = await pending;
    await this.deps.sandboxOrchestrator.snapshotWorkspaceNow(entry.sandbox, {
      sessionId,
      tenantId,
    });
    if (this.deps.managedSandboxes && ownerToken) {
      await this.deps.managedSandboxes.checkpoint({ sessionId, ownerToken });
    }
  }

  /** Release the process-local executor after an assignment reaches idle.
   *  The durable session/event rows remain; the next work assignment builds
   *  or attaches a fresh sandbox and restores the latest checkpoint. */
  async release(sessionId: string, ownerToken?: string): Promise<void> {
    const pending = this.map.get(sessionId);
    if (!pending) return;
    try {
      const entry = await pending;
      if (this.deps.managedSandboxes && ownerToken) {
        await this.deps.managedSandboxes.release({ sessionId, ownerToken });
      } else if (entry.sandbox.destroy) {
        await entry.sandbox.destroy();
      }
    } finally {
      if (this.map.get(sessionId) === pending) this.map.delete(sessionId);
    }
  }

  async destroyManaged(input: {
    sessionId: string;
    tenantId: string;
    environmentId: string;
  }): Promise<void> {
    if (!this.deps.managedSandboxes) {
      await this.release(input.sessionId);
      return;
    }
    await this.deps.managedSandboxes.destroyForControlPlane({
      ...input,
      controlToken: `session-delete:${input.sessionId}`,
    });
    this.map.delete(input.sessionId);
  }

  /**
   * Abort the in-flight harness for a session. Routed from
   * POST /v1/sessions/:id/events when the body contains a `user.interrupt`
   * event. No-op if the session has no machine yet (nothing to interrupt).
   * The machine's adapter handles emitting the session-side
   * agent.message_stream_end(status="aborted") event chain.
   */
  interrupt(sessionId: string): void {
    const p = this.map.get(sessionId);
    if (!p) return;
    p.then((entry) => {
      const m = entry.machine as unknown as {
        interrupt?: () => void;
        abortInFlight?: () => void;
      };
      if (typeof m.interrupt === "function") m.interrupt();
      else if (typeof m.abortInFlight === "function") m.abortInFlight();
      // Older machine implementations may expose abortInFlight; the shared
      // SessionStateMachine now exposes interrupt().
    }).catch(() => {
      /* getOrCreate failed — nothing to abort */
    });
  }

  // ── helpers ─────────────────────────────────────────────────────────

  private buildRecoveryMachine(sessionId: string, tenantId: string): SessionStateMachine {
    const eventLog = this.deps.newEventLog(sessionId);
    const streams = new SqlStreamRepo(this.deps.sql, sessionId, this.deps.sqlDialect ?? "sqlite");
    const adapter = new RuntimeAdapterImpl({
      sql: this.deps.sql,
      eventLog,
      streams,
      onTurnEnded: async (_sessionId, _turnId, status) => {
        if (status === "idle") {
          const boundary = latestTurnBoundary(await eventLog.getEventsAsync());
          if (boundary?.type === "session.status_idle" && boundary.stop_reason?.type === "requires_action") return;
          await this.publishLifecycleEvent(sessionId, eventLog, {
            type: "session.status_idle",
            stop_reason: { type: "end_turn" },
          });
        }
      },
    });
    const sandbox = {} as SandboxExecutor;
    const recoveryOnly = () => {
      throw new Error("bootstrap recovery cannot run harness work");
    };

    return new SessionStateMachine({
      sessionId,
      tenantId,
      adapter,
      sandbox,
      loadAgent: async () => null,
      mountMemoryStores: async () => {},
      mountSessionOutputs: async () => {},
      buildModel: async () => recoveryOnly(),
      buildTools: async () => ({}),
      buildHarness: () => ({ run: async () => recoveryOnly() }),
      buildHarnessContext: async (input) => input,
      publish: (event: SessionEvent) => this.deps.hub.publish(sessionId, event),
      logger: sessionRuntimeLogger(sessionId),
    });
  }

  private async build(
    sessionId: string,
    tenantId: string,
    ownership?: { ownerToken: string; environmentId: string },
  ): Promise<SessionEntry> {
    const sandboxWorkdir = join(this.deps.sandboxWorkdirRoot, sessionId);
    const managed = this.deps.managedSandboxes;
    const session = await this.deps.sessionsService.get({ tenantId, sessionId });
    const agent = session?.agent_snapshot ?? (session?.agent_id
      ? await this.deps.agentsService.get({ tenantId, agentId: session.agent_id })
      : null);
    if (!agent) throw new Error(`agent for session ${sessionId} was not found`);
    const eventLog = this.deps.newEventLog(sessionId);
    const previousEvents = await eventLog.getEventsAsync();
    const provisioningCycle = deriveProvisioningCycle(previousEvents);
    const iterationBaseline = session?.agent_snapshot?.runtime_binding
      ? null
      : await this.deps.readIterationBaseline?.({ tenantId, sessionId }) ?? null;
    let iterationSandboxAbsent = true;
    if (iterationBaseline) {
      const environmentId = ownership?.environmentId ?? session?.environment_id;
      if (!environmentId || !this.deps.iterationSandboxAbsent) {
        throw new Error("Selected iteration baseline cannot be restored because sandbox lifecycle state is unavailable");
      }
      iterationSandboxAbsent = await this.deps.iterationSandboxAbsent({ tenantId, sessionId, environmentId });
    }
    const preparationStartedAt = Date.now();
    const preparationAttempt = provisioningCycle.attempt;
    let preparationPhase: SessionProvisioningPhase = "acquire_sandbox";
    const publishProvisioning = async (event: ProvisioningEventInput) => {
      preparationPhase = event.phase;
      await this.publishPreparationEvent(sessionId, eventLog, {
        ...event,
        attempt: preparationAttempt,
        elapsed_ms: Date.now() - preparationStartedAt,
      } as Extract<SessionEvent, { type: ProvisioningEventInput["type"] }>);
    };
    await publishProvisioning({
      type: "session.provisioning_started",
      phase: "acquire_sandbox",
      source: "sandbox_orchestrator",
      message: provisioningCycle.restoring ? "Restoring session sandbox" : "Starting session sandbox",
    });
    if (managed && !ownership) {
      throw new Error(`managed sandbox ${sessionId} requires a work owner token`);
    }
    // All Ask OMA private sessions use their bound execution Environment,
    // matching Builder's normal sandbox lifecycle. Internal agents remain
    // tool-free; the sandbox exists for consistent session execution only.
    let sandbox: SandboxExecutor;
    try {
      sandbox = managed
        ? (await managed.acquire({
            sessionId,
            tenantId,
            environmentId: ownership!.environmentId,
            ownerToken: ownership!.ownerToken,
          })).executor
        : await this.deps.buildSandbox(sessionId, sandboxWorkdir, tenantId);
      await clearLocalIterationWorkspace({ sandbox, workdir: sandboxWorkdir,
        baselinePending: Boolean(iterationBaseline), sandboxAbsent: iterationSandboxAbsent });
      await publishProvisioning({
        type: "session.provisioning_progress",
        phase: "acquire_sandbox",
        status: "completed",
        source: "sandbox_orchestrator",
        message: provisioningCycle.restoring ? "Session sandbox restored" : "Session sandbox ready",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await publishProvisioning({
        type: "session.provisioning_failed",
        phase: "acquire_sandbox",
        source: "sandbox_orchestrator",
        message,
        retryable: true,
      });
      throw error;
    }
    const fileMounter = new NodeSessionFileMounter({
      tenantId,
      sessionId,
      sessions: this.deps.sessionsService,
      files: this.deps.filesService,
      blobs: this.deps.filesBlob,
      paperlessBytes: this.deps.paperlessBytes ? (resource) => this.deps.paperlessBytes!(tenantId, resource) : undefined,
      referencedFileIds: async () => fileIdsReferencedByMessages(await eventLog.getEventsAsync()),
      onTiming: ({ stage, durationMs, sizeBytes }) => {
        log.info(
          { op: "session_registry.file_sync", session_id: sessionId, stage, duration_ms: Math.round(durationMs), size_bytes: sizeBytes },
          "session attachment sync step completed",
        );
      },
    });

    // Resolve canonical session resources first. POST /sessions/:id/resources
    // persists here; session_memory_stores remains a legacy compatibility
    // binding table for older clients.
    const memoryMounts: OrchestratorMemoryMount[] = [];
    const envVars: Record<string, string> = {};
    let envResourceCount = 0;
    let missingEnvSecretCount = 0;
    const attachedStoreIds = new Set<string>();
    const resources = await this.deps.sessionsService.listResources({ tenantId, sessionId });
    for (const resourceRow of resources) {
      const resource = resourceRow.resource as unknown as Record<string, unknown>;
      if (resource.type === "env" || resource.type === "env_secret") {
        envResourceCount += 1;
        const value = this.deps.sessionSecrets && typeof resource.name === "string"
          ? await this.deps.sessionSecrets.get({ tenantId, sessionId, resourceId: resourceRow.id })
          : null;
        if (value === null) missingEnvSecretCount += 1;
        else envVars[resource.name as string] = value;
      }
      if (resource.type !== "memory_store" || typeof resource.memory_store_id !== "string") continue;
      const storeId = resource.memory_store_id;
      const store = await this.deps.memoryService.getStore({ tenantId, storeId });
      if (!store) continue;
      attachedStoreIds.add(storeId);
      memoryMounts.push({
        storeName: store.name,
        storeId,
        access: resource.access === "read_only" ? "read_only" : "read_write",
        mountPath: typeof resource.mount_path === "string" ? resource.mount_path : undefined,
        instructions: typeof resource.instructions === "string" ? resource.instructions.slice(0, 4096) : undefined,
      });
    }
    log.info({
      op: "session_registry.env_resources_resolved",
      session_id: sessionId,
      env_resource_count: envResourceCount,
      env_resolved_count: Object.keys(envVars).length,
      env_missing_secret_count: missingEnvSecretCount,
    }, "Session environment resources resolved");
    if (missingEnvSecretCount > 0) {
      const message = `${missingEnvSecretCount} session environment variable value(s) are unavailable`;
      await publishProvisioning({
        type: "session.provisioning_failed",
        phase: "create_environment",
        source: "sandbox_orchestrator",
        message,
        retryable: false,
      });
      throw Object.assign(new Error(message), { omaFailureReported: true, retryable: false });
    }
    const legacyBindings = await this.deps.sql
      .prepare(`SELECT store_id, access, mount_path, instructions FROM session_memory_stores WHERE session_id = ?`)
      .bind(sessionId)
      .all<{
        store_id: string;
        access: string;
        mount_path: string | null;
        instructions: string | null;
      }>();
    for (const binding of legacyBindings.results ?? []) {
      if (attachedStoreIds.has(binding.store_id)) continue;
      const store = await this.deps.memoryService.getStore({ tenantId, storeId: binding.store_id });
      if (!store) continue;
      memoryMounts.push({
        storeName: store.name,
        storeId: binding.store_id,
        access: binding.access === "read_only" ? "read_only" : "read_write",
        mountPath: binding.mount_path ?? undefined,
        instructions: binding.instructions ?? undefined,
      });
    }
    await publishProvisioning({
      type: "session.provisioning_progress",
      phase: "create_environment",
      status: "running",
      source: "sandbox_orchestrator",
      message: provisioningCycle.restoring ? "Restoring session setup" : "Preparing session setup",
    });
    try {
      const envNames = Object.keys(envVars);
      if (envNames.some((name) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) {
        throw new Error("Session environment variable names must be valid shell identifiers");
      }
      await this.deps.sandboxOrchestrator.provision(sandbox, {
        sessionId,
        tenantId,
        environmentId: ownership?.environmentId,
        memoryMounts,
        envVars,
        mountOutputs: true,
        // A selected input starts from a clean workspace after the old
        // sandbox is confirmed absent. Warm recovery keeps the checkpoint,
        // where the baseline marker prevents replay over the work in progress.
        backup: { restoreOnWarm: shouldRestoreWorkspaceBackupForIterationBaseline({
          baselinePending: Boolean(iterationBaseline), sandboxAbsent: iterationSandboxAbsent,
        }) },
      });
      const branchInfo = session?.metadata?.branch as { artifact_ids?: unknown } | undefined;
      if (Array.isArray(branchInfo?.artifact_ids) && branchInfo.artifact_ids.length > 0) {
        if (!this.deps.readBranchBaseline) throw new Error("Session Branch baseline storage is unavailable");
        const files = await this.deps.readBranchBaseline({ tenantId, sessionId });
        if (!files.length) throw new Error("Selected Session Branch baseline is missing");
        await materializeBranchBaseline(sandbox, files);
      }
      if (iterationBaseline) {
        if (!iterationBaseline.files.length) throw new Error("Selected Session iteration baseline is missing");
        const markerApplied = await hasIterationBaselineMarker(sandbox, iterationBaseline.baseline_id);
        const action = iterationBaselineAction({ sandboxAbsent: iterationSandboxAbsent, markerApplied });
        if (action === "reject_existing_workspace") {
          throw new Error("Selected iteration baseline requires a clean Session sandbox; refusing to overwrite an existing workspace");
        }
        if (action === "apply") {
          await materializeIterationBaseline(sandbox, iterationBaseline.baseline_id, iterationBaseline.files);
        }
        await this.deps.removeIterationBaseline?.({ tenantId, sessionId });
      }
      if (envNames.length) {
        const marker = "OMA_SESSION_ENV_READY";
        const checks = envNames.map((name) => `[ "\${${name}+x}" = x ]`).join(" && ");
        let result: string;
        try {
          result = await sandbox.exec(`${checks} && printf ${marker}`, 30_000);
        } catch {
          throw new Error("Session environment variables were not available in the sandbox");
        }
        if (result.trim().split(/\r?\n/).at(-1) !== marker) {
          throw new Error("Session environment variables were not available in the sandbox");
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const retryable = (error as { retryable?: unknown }).retryable !== false;
      await publishProvisioning({
        type: "session.provisioning_failed",
        phase: preparationPhase,
        source: "sandbox_orchestrator",
        message,
        retryable,
      });
      const reported = error instanceof Error ? error : new Error(message);
      throw Object.assign(reported, { omaFailureReported: true });
    }
    await publishProvisioning({
      type: "session.provisioning_progress",
      phase: "create_environment",
      status: "completed",
      source: "sandbox_orchestrator",
      message: provisioningCycle.restoring ? "Session setup restored" : "Session setup ready",
    });
    try {
      const result = await this.deps.prepareSandbox?.(sandbox, {
        tenantId,
        environmentId: ownership?.environmentId ?? session?.environment_id ?? undefined,
        agent,
      }, async (event) => publishProvisioning(event));
      for (const warning of result?.warnings ?? []) {
        await this.publishPreparationEvent(sessionId, eventLog, {
          type: "session.warning",
          ...warning,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const retryable = (error as { retryable?: unknown }).retryable !== false;
      await publishProvisioning({
        type: "session.provisioning_failed",
        phase: preparationPhase,
        source: "skill_preflight",
        message,
        retryable,
      });
      await this.publishPreparationEvent(sessionId, eventLog, {
        type: "session.error",
        error: {
          type: "preparation_failed",
          message,
          retry_status: retryable ? "retryable" : "non_retryable",
        },
      });
      // The sandbox has already been acquired and provisioned, but the
      // SessionEntry has not been cached yet. Release it here so a failed
      // preparation cannot retain an external sandbox lease until expiry.
      try {
        if (managed && ownership) {
          await managed.release({ sessionId, ownerToken: ownership.ownerToken });
        } else if (sandbox.destroy) {
          await sandbox.destroy();
        }
      } catch (releaseError) {
        log.warn(
          { err: releaseError, op: "session_registry.release_after_preparation_failure", session_id: sessionId },
          "failed to release sandbox after preparation failure",
        );
      }
      throw Object.assign(new Error(message), { retryable });
    }
    await publishProvisioning({
      type: "session.provisioning_completed",
      phase: "ready",
      source: "sandbox_orchestrator",
      message: "Session ready",
    });
    const streams = new SqlStreamRepo(this.deps.sql, sessionId, this.deps.sqlDialect ?? "sqlite");

    const publishPendingActions = async (ids: readonly string[]) => {
      const events = await eventLog.getEventsAsync();
      const batch: SessionEvent[] = [];
      let actionType: "tool_confirmation" | "custom_tool_result" = "tool_confirmation";
      for (const id of ids) {
        const call = events.findLast((event) =>
          (event.type === "agent.tool_use" || event.type === "agent.mcp_tool_use" || event.type === "agent.custom_tool_use")
            && event.id === id,
        );
        if (!call || (call.type !== "agent.tool_use" && call.type !== "agent.mcp_tool_use" && call.type !== "agent.custom_tool_use")) continue;
        if (call.type === "agent.custom_tool_use") actionType = "custom_tool_result";
        if (events.some((event) => event.type === "session.requires_action" && event.action_id === id)) continue;
        batch.push({
          type: "session.requires_action",
          action_id: id,
          action_type: call.type === "agent.custom_tool_use" ? "custom_tool_result" : "tool_confirmation",
          tool_use_id: id,
          tool_name: call.name,
        });
      }
      // The full batch and its idle barrier must survive together before
      // the machine clears the durable running-turn marker.
      batch.push({
        type: "session.status_idle",
        stop_reason: { type: "requires_action", action_type: actionType, event_ids: [...ids] },
      });
      await eventLog.appendLifecycleBatch(batch);
      const idsToPublish = new Set(batch.map((event) => event.id));
      for (const stored of await eventLog.getEventsAsync()) {
        if (idsToPublish.has(stored.id)) this.deps.hub.publish(sessionId, stored);
      }
    };
    const adapter = new RuntimeAdapterImpl({
      sql: this.deps.sql,
      eventLog,
      streams,
      sandbox,
      onTurnStarted: async () => {
        await this.publishLifecycleEvent(sessionId, eventLog, {
          type: "session.status_running",
        });
      },
      onTurnFailed: async (_sessionId, _turnId, error) => {
        if (error instanceof Error && error.name === "AbortError") return false;
        const failure = describeHarnessFailure(error);
        await this.publishPreparationEvent(sessionId, eventLog, {
          type: "session.error",
          error: {
            type: failure.type,
            message: failure.message,
            retry_status: failure.retryable ? "retryable" : "non_retryable",
          },
        });
        return true;
      },
      onTurnEnded: async (_sessionId, _turnId, status) => {
        if (status !== "idle") return;
        const boundary = latestTurnBoundary(await eventLog.getEventsAsync());
        if (boundary?.type === "session.status_idle" && boundary.stop_reason?.type === "requires_action") return;
        await this.publishLifecycleEvent(sessionId, eventLog, {
          type: "session.status_idle",
          stop_reason: { type: "end_turn" },
        });
      },
      // Node has no eviction — leave hintTurnInFlight unset.
    });

    // buildTools runs before buildHarnessContext. The bridge lets the tools
    // capture a stable delegate function while the concrete thread executor
    // is created alongside the per-turn NodeHarnessRuntime.
    const delegation: DelegationBridge = {};
    const delegateToAgent = async (agentId: string, message: string) => {
      if (!delegation.delegateToAgent) {
        throw new Error("multi-agent thread executor was not initialized for this turn");
      }
      return delegation.delegateToAgent(agentId, message);
    };

    const machine = new SessionStateMachine({
      sessionId,
      tenantId,
      adapter,
      sandbox,
      loadAgent: async (agentId) => {
        // Internal platform sessions (such as Ask OMA diagnostics) are
        // intentionally not normal Agent records. Their frozen session
        // snapshot is the executable configuration and prevents a later
        // mutable Agent lookup from changing historical diagnostic behavior.
        if (agentId === agent.id) return agent;
        const row = await this.deps.agentsService.get({ tenantId, agentId });
        return row ?? null;
      },
      // Memory + outputs mounting happens in the orchestrator above.
      // SessionStateMachine still accepts the hooks for CF parity but
      // Node passes no-ops since the work has already been done.
      mountMemoryStores: async () => {},
      mountSessionOutputs: async () => {},
      buildModel: (agent) => this.deps.buildModel(agent, tenantId),
      buildTools: (agent, sb, userMessage, getModel) =>
        this.deps.buildTools(
          resolvePresentationForTurn(agent, userMessage.metadata),
          sb, {
          sessionId,
          tenantId,
          delegateToAgent,
          getModel,
          broadcastEvent: async (event) => {
            // Tools are built before the per-turn runtime, so persist through
            // the session's single event log and publish the stamped row.
            await eventLog.appendAsync(event);
            const events = await eventLog.getEventsAsync();
            const stored = events[events.length - 1];
            if (stored) this.deps.hub.publish(sessionId, stored);
          },
        }),
      buildHarness: (agent) => this.deps.buildHarness(agent),
      buildHarnessContext: (input) =>
        this.deps.buildHarnessContext({
          ...input,
          sessionId,
          eventLog,
          tenantId,
          delegation,
          attachmentManifest: fileMounter.attachmentManifest(),
        }),
      onTurnPreparationStep: ({ stage, durationMs }) => {
        log.info(
          { op: "session_registry.turn_preparation", session_id: sessionId, stage, duration_ms: Math.round(durationMs) },
          "session turn preparation step completed",
        );
      },
      publish: (event: SessionEvent) => this.deps.hub.publish(sessionId, event),
      logger: sessionRuntimeLogger(sessionId),
      onHarnessCompleted: async ({ pendingConfirmationIds: ids }) => {
        if (ids.length) await publishPendingActions(ids);
        await this.deps.onHarnessCompleted?.(sessionId, ids.length > 0);
      },
    });

    const persistConfirmedToolResult = async (event: SessionEvent) => {
      await eventLog.appendAsync(event);
      const stored = await eventLog.getEventsAsync();
      const last = stored[stored.length - 1];
      if (last) this.deps.hub.publish(sessionId, last);
    };

    const assertActionIsCurrent = (events: SessionEvent[], call: SessionEvent, actionId: string) => {
      const boundary = events.findLast((event) => event.type === "session.status_idle" || event.type === "user.interrupt");
      const stop = boundary?.type === "session.status_idle" ? boundary.stop_reason : undefined;
      const interrupted = boundary?.type === "user.interrupt" && events.indexOf(boundary) > events.indexOf(call);
      if (interrupted || (stop?.type === "requires_action" && stop.event_ids?.length && !stop.event_ids.includes(actionId))) {
        throw Object.assign(new Error(`Tool call ${actionId} is no longer awaiting a result`), { retryable: false });
      }
    };

    const resumeAfterToolResults = async (agentId: string, actionId: string, wasAlreadyResolved: boolean) => {
      const events = await eventLog.getEventsAsync();
      const boundary = events.findLast((event) => event.type === "session.status_idle" || event.type === "user.interrupt");
      const stop = boundary?.type === "session.status_idle" ? boundary.stop_reason : undefined;
      if (stop?.type === "requires_action" && stop.event_ids?.length) {
        if (!stop.event_ids.includes(actionId)) return;
        const results = new Set(events.flatMap((event) =>
          event.type === "agent.tool_result" ? [event.tool_use_id]
            : event.type === "agent.mcp_tool_result" ? [event.mcp_tool_use_id] : [],
        ));
        if (stop.event_ids.some((id) => !results.has(id))) return;
      } else if (wasAlreadyResolved) {
        return;
      }
      await machine.runHarnessTurn(agentId, {
        type: "user.message",
        content: [{ type: "text", text: "" }],
      }, { skipInterruptedStateRecovery: true });
    };

    const runToolConfirmation = async (
      agentId: string,
      confirmation: UserToolConfirmationEvent,
    ): Promise<void> => {
      const events = await eventLog.getEventsAsync();
      const toolUse = [...events].reverse().find((event) =>
        (event.type === "agent.tool_use" || event.type === "agent.mcp_tool_use") &&
        event.id === confirmation.tool_use_id,
      ) as Extract<SessionEvent, { type: "agent.tool_use" | "agent.mcp_tool_use" }> | undefined;
      if (!toolUse) {
        throw Object.assign(
          new Error(`No pending tool call exists for confirmation ${confirmation.tool_use_id}`),
          { retryable: false },
        );
      }
      const alreadyResolved = events.some((event) =>
        (event.type === "agent.tool_result" && event.tool_use_id === confirmation.tool_use_id) ||
        (event.type === "agent.mcp_tool_result" && event.mcp_tool_use_id === confirmation.tool_use_id),
      );
      if (alreadyResolved) return resumeAfterToolResults(agentId, confirmation.tool_use_id, true);
      assertActionIsCurrent(events, toolUse, confirmation.tool_use_id);
      if (getToolPermission(agent, toolUse.name) !== "always_ask") {
        throw Object.assign(new Error(`Tool ${toolUse.name} is not awaiting approval`), { retryable: false });
      }

      let content: string;
      let isError = false;
      if (confirmation.result === "allow") {
        const tools = await this.deps.buildTools(agent, sandbox, {
          sessionId,
          tenantId,
          delegateToAgent: async () => {
            throw new Error("Delegated calls cannot be resumed through a tool confirmation");
          },
          broadcastEvent: persistConfirmedToolResult,
          forConfirmation: true,
        }) as Record<string, {
          execute?: (
            input: unknown,
            options: { toolCallId: string; messages: unknown[]; abortSignal?: AbortSignal },
          ) => Promise<unknown>;
        }>;
        const tool = tools[toolUse.name];
        if (toolUse.name === "decide" && (!decisionBinding(tool)
          || decisionBinding(tool) !== toolUse.metadata?.decisions_connection)) {
          content = "The Decisions connection changed. Ask the Agent to make a new tool call.";
          isError = true;
        } else if (!tool?.execute) {
          content = `Tool ${toolUse.name} cannot be executed after approval.`;
          isError = true;
        } else {
          try {
            const output = await tool.execute(toolUse.input, {
              toolCallId: confirmation.tool_use_id,
              messages: [],
            });
            content = typeof output === "string" ? output : JSON.stringify(output);
          } catch (error) {
            content = `Error: ${error instanceof Error ? error.message : String(error)}`;
            isError = true;
          }
        }
      } else {
        content = `Denied: ${confirmation.deny_message || "Tool execution was denied by the user."}`;
        isError = true;
      }

      await persistConfirmedToolResult(toolUse.type === "agent.mcp_tool_use"
        ? {
            type: "agent.mcp_tool_result",
            mcp_tool_use_id: confirmation.tool_use_id,
            content,
            ...(isError ? { is_error: true } : {}),
            parent_event_id: confirmation.tool_use_id,
          }
        : {
            type: "agent.tool_result",
            tool_use_id: confirmation.tool_use_id,
            content,
            ...(isError ? { is_error: true } : {}),
            parent_event_id: confirmation.tool_use_id,
            ...(toolUse.execution_context ? { execution_context: toolUse.execution_context } : {}),
          });

      await resumeAfterToolResults(agentId, confirmation.tool_use_id, false);
    };

    // A custom tool is intentionally client/external-system owned. The user
    // supplies its result as a durable event; mirror the SessionDO contract by
    // persisting a matching canonical tool result before continuing the model.
    const runCustomToolResult = async (
      agentId: string,
      customResult: UserCustomToolResultEvent,
    ): Promise<void> => {
      const events = await eventLog.getEventsAsync();
      const toolUse = [...events].reverse().find((event) =>
        event.type === "agent.custom_tool_use" && event.id === customResult.custom_tool_use_id,
      );
      if (!toolUse) {
        throw Object.assign(
          new Error(`No pending custom tool call exists for result ${customResult.custom_tool_use_id}`),
          { retryable: false },
        );
      }
      const alreadyResolved = events.some((event) =>
        event.type === "agent.tool_result" && event.tool_use_id === customResult.custom_tool_use_id,
      );
      if (alreadyResolved) return resumeAfterToolResults(agentId, customResult.custom_tool_use_id, true);
      assertActionIsCurrent(events, toolUse, customResult.custom_tool_use_id);

      await persistConfirmedToolResult({
        type: "agent.tool_result",
        tool_use_id: customResult.custom_tool_use_id,
        content: customResult.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join(""),
        parent_event_id: customResult.custom_tool_use_id,
      });
      await resumeAfterToolResults(agentId, customResult.custom_tool_use_id, false);
    };

    return {
      machine,
      runToolConfirmation,
      runCustomToolResult,
      sandbox,
      eventLog,
      ownerToken: ownership?.ownerToken ?? null,
      environmentId: ownership?.environmentId ?? null,
      fileMounter,
    };
  }
}

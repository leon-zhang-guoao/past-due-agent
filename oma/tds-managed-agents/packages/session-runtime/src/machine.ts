// SessionStateMachine — single source for turn lifecycle on both CF and
// Node. Phase 2 of the unified-runtime plan: Node adopts this; Phase 3
// CF SessionDO becomes a thin shell that constructs one of these.
//
// Surface (callable from per-platform shell):
//
//   runHarnessTurn(agentId, userMessage)
//     beginTurn → harness.run → endTurn. The whole body is the
//     extracted-and-generalised version of what apps/main-node ran
//     inline before; the same body will replace the CF SessionDO's
//     drainEventQueue+turn-runtime stack in Phase 3.
//
//   onWake()
//     Detect orphan turns (sessions row marked 'running' with a
//     turn_id we don't recognise as our own active turn) and reconcile
//     them via recoverInterruptedState. Called from:
//       - CF DO alarm() (every 30s while a turn is in flight, and on
//         cold start when a request hits an evicted DO)
//       - Node SessionRegistry.bootstrap() at process start
//       - Anywhere a stale-state hint is useful (e.g. an SSE reconnect)
//
//   destroy()
//     Mark the session destroyed. End-of-life signal for graceful
//     shutdown.
//
// Per-platform polymorphism is entirely in the RuntimeAdapter the
// machine holds (one impl, both platforms via SqlClient + the optional
// hintTurnInFlight callback).

import { nanoid } from "nanoid";
import type {
  AgentConfig,
  SessionEvent,
  UserMessageEvent,
} from "@open-managed-agents/shared";
import type { LanguageModel } from "ai";
import { recoverInterruptedState } from "./recovery";
import type { OrphanTurn, RuntimeAdapter, TurnId } from "./ports";
import type { SandboxExecutor } from "@open-managed-agents/sandbox";

/**
 * Pluggable harness — both CF and Node want the same default-loop
 * harness, but the machine doesn't import it directly so we keep the
 * package's dep graph small (no `@open-managed-agents/agent` dep).
 *
 * The shell wires this with:
 *   buildHarness: () => new DefaultHarness()
 *   buildContext: () => HarnessContext  // model + tools + system + ...
 */
export interface HarnessRunFn {
  (ctx: unknown): Promise<void>;
}

type TurnPreparationStage = "mount_memory" | "mount_outputs" | "build_tools" | "build_model" | "build_context";

export interface SessionMachineDeps {
  sessionId: string;
  tenantId: string;

  /** Single shared adapter for I/O. */
  adapter: RuntimeAdapter;

  /** Per-session sandbox. Constructed by the shell so it can pick the
   *  backend (LocalSubprocess / E2B / Daytona / CloudflareSandbox) and
   *  inject sessionId-scoped paths.  */
  sandbox: SandboxExecutor;

  /** Look up the agent config. CF reads from a snapshot or the agents
   *  store; Node reads from agentsService. */
  loadAgent(agentId: string): Promise<AgentConfig | null>;

  /** Bind a memory store into the sandbox. Phase 2 keeps the loop in
   *  the shell to avoid pulling memory-store types into this package;
   *  the shell calls sandbox.mountMemoryStore directly via sandbox. */
  mountMemoryStores?(opts: { sandbox: SandboxExecutor }): Promise<void>;

  /** Mount /mnt/session/outputs/ into the sandbox. Per-session bound
   *  directory the agent uses to deliver final artefacts; the same path
   *  is exposed by the main worker via GET /v1/sessions/:id/outputs.
   *  Optional — sandboxes / hosts that don't support it skip silently. */
  mountSessionOutputs?(opts: { sandbox: SandboxExecutor }): Promise<void>;

  /** Build the LanguageModel for this turn. CF reads env from
   *  bindings; Node from process.env. Async because model card lookup
   *  may require a DB query. */
  buildModel(agent: AgentConfig): LanguageModel | Promise<LanguageModel>;

  /** Build harness tools. The harness package owns the tool list; the
   *  machine doesn't know which tools exist, just hands the result to
   *  the harness. */
  buildTools(agent: AgentConfig, sandbox: SandboxExecutor, userMessage: UserMessageEvent, getModel?: () => Promise<LanguageModel>): Promise<unknown>;

  /** Build the harness instance + context for one turn. The shell does
   *  this so the machine doesn't need a hard dep on
   *  `@open-managed-agents/agent`. The machine just calls run().
   *
   *  Async because shells often need to warm up state (e.g. read the
   *  event log into the harness's history cache) before harness.run
   *  reads from it. */
  buildHarness(agent: AgentConfig): { run: (ctx: unknown) => Promise<void> };
  buildHarnessContext(input: {
    agent: AgentConfig;
    userMessage: UserMessageEvent;
    sandbox: SandboxExecutor;
    tools: unknown;
    model: LanguageModel;
    abortSignal?: AbortSignal;
  }): Promise<unknown>;

  /** Node startup diagnostics. The hook must not affect turn execution. */
  onTurnPreparationStep?: (input: {
    stage: TurnPreparationStage;
    durationMs: number;
  }) => void;

  /** Host hook for projecting a completed harness-owned pause (such as a
   * tool confirmation) into the host's durable session lifecycle. */
  onHarnessCompleted?(input: {
    pendingConfirmationIds: readonly string[];
  }): void | Promise<void>;

  /** Publish a synthetic event to the hub (e.g. session.error,
   *  session.status_idle on recovery). The shell wires this with the
   *  in-process or DO-level hub. */
  publish(event: SessionEvent): void;

  /** Logger. Defaults to console. */
  logger?: { warn: (msg: string, ctx?: unknown) => void; log: (msg: string) => void };
}

export class SessionStateMachine {
  private activeTurnId: TurnId | null = null;
  private activeAbortController: AbortController | null = null;
  private logger: NonNullable<SessionMachineDeps["logger"]>;

  constructor(private deps: SessionMachineDeps) {
    this.logger = deps.logger ?? {
      warn: (msg, ctx) => console.warn(`[session ${deps.sessionId}] ${msg}`, ctx ?? ""),
      log: (msg) => console.log(`[session ${deps.sessionId}] ${msg}`),
    };
  }

  /** Currently-running turn id, or null if idle. Used by per-platform
   *  shells to decide whether to keep the alarm armed (CF) or skip a
   *  recovery scan that would race the active turn. */
  hasInflightTurn(): boolean {
    return this.activeTurnId !== null;
  }

  /** Abort the current turn without terminating the session or sandbox. */
  interrupt(): void {
    this.activeAbortController?.abort("user.interrupt");
    // A remote sandbox may be waiting on an independently leased operation.
    // Abort the harness immediately, then ask the executor to cancel that
    // exact remote operation without making Interrupt wait on network I/O.
    void this.deps.sandbox.interrupt?.().catch(() => undefined);
  }

  /**
   * Drive one harness turn. beginTurn → harness.run → endTurn.
   *
   * Throws on any harness failure; caller (the shell's HTTP route or
   * registry) decides whether to mark session error or just let the
   * status flip back to idle for the user to retry.
   */
  async runHarnessTurn(
    agentId: string,
    userMessage: UserMessageEvent,
    options: { skipInterruptedStateRecovery?: boolean; admitInput?: () => Promise<void> } = {},
  ): Promise<void> {
    const agent = await this.deps.loadAgent(agentId);
    if (!agent) throw new Error(`agent ${agentId} not found`);

    // Repair any incomplete built-in/MCP call left by a previous failed turn
    // before deriving model history. This avoids making the user retry once
    // merely to clear a strict provider's tool-call validation error.
    if (!options.skipInterruptedStateRecovery) {
      try {
        await this.reconcileInterruptedState();
      } catch (recoveryError) {
        this.logger.warn(
          `failed to reconcile prior interrupted turn: ${
            recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
          }`,
        );
      }
    }

    await options.admitInput?.();
    const turnId = nanoid();
    const abortController = new AbortController();
    this.activeTurnId = turnId;
    this.activeAbortController = abortController;
    await this.deps.adapter.beginTurn(this.deps.sessionId, turnId);
    this.deps.adapter.hintTurnInFlight?.(this.deps.sessionId, turnId);

    let runtime: { flush?: () => Promise<void> } | undefined;
    try {
      const measurePreparation = async <T>(
        stage: TurnPreparationStage,
        run: () => Promise<T>,
      ): Promise<T> => {
        const startedAt = performance.now();
        try {
          return await run();
        } finally {
          try {
            this.deps.onTurnPreparationStep?.({ stage, durationMs: performance.now() - startedAt });
          } catch {
            // Diagnostic hooks cannot change the outcome of a turn.
          }
        }
      };
      // Memory store mounts: optional adapter step, runs once per turn
      // so a session newly bound to a store picks it up on the next
      // user.message without restarting.
      if (this.deps.mountMemoryStores) {
        await measurePreparation("mount_memory", () =>
          this.deps.mountMemoryStores!({ sandbox: this.deps.sandbox }));
      }

      // /mnt/session/outputs/ mount. Idempotent on the supported adapters
      // (LocalSubprocess re-symlinks, CF re-mounts the R2 prefix), so
      // re-running per turn is safe and means the path is always present
      // for a fresh sandbox that warmed in this turn.
      if (this.deps.mountSessionOutputs) {
        await measurePreparation("mount_outputs", () =>
          this.deps.mountSessionOutputs!({ sandbox: this.deps.sandbox }));
      }

      let resolvedModel: Promise<LanguageModel> | undefined;
      const getModel = () => resolvedModel ??= measurePreparation("build_model", async () => this.deps.buildModel(agent));
      const tools = await measurePreparation("build_tools", () =>
        this.deps.buildTools(agent, this.deps.sandbox, userMessage, getModel));
      const model = await getModel();
      const ctx = await measurePreparation("build_context", () => this.deps.buildHarnessContext({
        agent,
        userMessage,
        sandbox: this.deps.sandbox,
        tools,
        model,
        abortSignal: abortController.signal,
      }));
      runtime = (ctx as { runtime?: { flush?: () => Promise<void> } }).runtime;

      const harness = this.deps.buildHarness(agent);
      await harness.run(ctx);
      // Node's runtime queues `broadcast()` writes asynchronously. Do not
      // clear the durable turn marker until every event (in particular a
      // tool_result following a tool_use) has either landed or surfaced as a
      // turn failure. Other runtimes simply omit this optional barrier.
      await runtime?.flush?.();
      await this.deps.onHarnessCompleted?.({
        pendingConfirmationIds: (
          (runtime as { pendingConfirmations?: string[] } | undefined)
            ?.pendingConfirmations ?? []
        ).slice(),
      });
    } catch (error) {
      // A provider/tool failure can land agent.tool_use before its matching
      // result. Reconcile before the next user turn reaches a strict provider
      // such as Azure OpenAI, which rejects an incomplete tool-call pair.
      try {
        await runtime?.flush?.();
        await this.reconcileInterruptedState();
      } catch (recoveryError) {
        this.logger.warn(
          `failed to reconcile interrupted turn: ${
            recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
          }`,
        );
      }
      const published = await this.deps.adapter.reportTurnFailure?.(
        this.deps.sessionId,
        turnId,
        error,
      );
      if (published && error && typeof error === "object") {
        Object.defineProperty(error, "omaFailureReported", { value: true });
      }
      throw error;
    } finally {
      if (this.activeTurnId === turnId) this.activeTurnId = null;
      if (this.activeAbortController === abortController) this.activeAbortController = null;
      await this.deps.adapter.endTurn(this.deps.sessionId, turnId, "idle");
    }
  }

  /**
   * Reconcile orphan turns. Reads sessions WHERE status='running',
   * filters out our own active turn, and runs recoverInterruptedState
   * for each. Recovery injects placeholder events into the event log so
   * the next user.message sees a clean tool-use bijection.
   *
   * Idempotent + safe to call repeatedly.
   */
  async onWake(): Promise<void> {
    const orphans = await this.deps.adapter.listOrphanTurns(this.deps.sessionId);
    for (const o of orphans) {
      if (o.turn_id === this.activeTurnId) continue; // we own it
      await this.recoverOrphan(o);
    }
  }

  /**
   * Externally-driven destroy. The shell calls this on graceful
   * shutdown of a session (DELETE /v1/sessions/:id). Kills any
   * in-flight sandbox + flips status to 'destroyed'.
   */
  async destroy(): Promise<void> {
    const turnId = this.activeTurnId;
    this.activeTurnId = null;
    try {
      if (this.deps.sandbox.destroy) await this.deps.sandbox.destroy();
    } catch (err) {
      this.logger.warn(`sandbox destroy failed: ${(err as Error).message}`);
    }
    if (turnId) {
      await this.deps.adapter.endTurn(this.deps.sessionId, turnId, "destroyed");
    } else {
      // No active turn — directly mark the row destroyed.
      await this.deps.adapter.endTurn(this.deps.sessionId, "", "destroyed");
    }
  }

  // ── helpers ─────────────────────────────────────────────────────────

  private async recoverOrphan(o: OrphanTurn): Promise<void> {
    this.logger.warn(
      `recovering orphan turn ${o.turn_id} (started ${
        Date.now() - o.turn_started_at
      }ms ago)`,
    );

    await this.reconcileInterruptedState();

    // Mark the orphaned turn done so subsequent listOrphanTurns calls
    // don't re-trigger recovery.
    await this.deps.adapter.endTurn(this.deps.sessionId, o.turn_id, "idle");
  }

  private async reconcileInterruptedState(): Promise<void> {
    // recoverInterruptedState wants an EventLogRepo with sync getEvents
    // — same contract the CF DO uses. The adapter's eventLog satisfies
    // it on both platforms (SqlEventLog implements the async surface,
    // and we serve the sync requirement via the same in-memory cache
    // the harness already uses... but here on cold start we don't have
    // a cache). The shell's `publish` is for warning broadcast; the
    // recovery-injected events themselves go through eventLog.append.

    // Read the event log into a synchronous snapshot (recovery is pure;
    // it just needs the array). We cast the SQL-backed log to the sync
    // shape with a wrapper.
    const allEvents = await (
      this.deps.adapter.eventLog as unknown as {
        getEventsAsync(): Promise<SessionEvent[]>;
      }
    ).getEventsAsync();

    const log = this.deps.adapter.eventLog as typeof this.deps.adapter.eventLog & {
      appendAsync?(event: SessionEvent): Promise<void>;
    };
    const report = await recoverInterruptedState(this.deps.adapter.streams, {
      getEvents: () => allEvents,
      append: async (event) => {
        if (log.appendAsync) await log.appendAsync(event);
        else log.append(event);
        this.deps.publish(event);
      },
    });

    // Broadcast warnings so live SSE subscribers see what happened.
    for (const w of report.warnings) {
      this.deps.publish({
        type: "session.warning",
        source: w.source,
        message: w.message,
        ...w.details,
      } as unknown as SessionEvent);
    }

  }
}

// NodeHarnessRuntime — implements the apps/agent HarnessRuntime port for the
// self-host Node host. Maps the harness's broadcast/history/sandbox calls onto
// the SqlEventLog + EventStreamHub + a stub SandboxExecutor.
//
// Phase B-harness scope: text-only completion. The stub SandboxExecutor
// throws on every method, which is fine if the agent's tool config doesn't
// register sandbox-dependent tools (bash, read, write, edit, glob, grep).
// Phase C-sandbox swaps the stub for E2B / docker / whatever.

import type { ModelMessage } from "ai";
import type {
  HarnessRuntime,
  HistoryStore,
  SandboxExecutor,
} from "@open-managed-agents/agent/harness/interface";
import type { SessionEvent } from "@open-managed-agents/shared";
import type { SqlEventLog } from "@open-managed-agents/event-log/sql";
import { eventsToMessages } from "@open-managed-agents/agent/runtime/history";
import { getLogger } from "@open-managed-agents/observability";
import type { EventStreamHub } from "./event-stream-hub";

const log = getLogger("node-harness");

/**
 * HistoryStore backed by a SqlEventLog. The interface is sync (matches the
 * CF DO contract); we call refresh() before each turn so the cache is
 * current. Adapt() returns the cached events; mutations via broadcast
 * persist to SQL and refresh the cache so subsequent getEvents reflect them.
 */
class SqlHistoryStore implements HistoryStore {
  private cache: SessionEvent[] = [];
  constructor(private log: SqlEventLog) {}

  async refresh(): Promise<void> {
    this.cache = await this.log.getModelEventsAsync();
  }

  appendInPlace(event: SessionEvent): void {
    // Mark with a tentative seq so eventsToMessages projection is stable.
    // The persisted seq from SQL may differ; we re-refresh after the turn.
    this.cache.push(event);
  }

  // ── HistoryStore ────────────────────────────────────────────────────────
  append(event: SessionEvent): void {
    this.cache.push(event);
  }
  getEvents(afterSeq?: number): SessionEvent[] {
    if (afterSeq === undefined) return this.cache.slice();
    return this.cache.filter((e) => (e as { seq?: number }).seq! > afterSeq);
  }
  getMessages(): ModelMessage[] {
    return eventsToMessages(this.cache);
  }
}

export interface NodeHarnessRuntimeOptions {
  sessionId: string;
  log: SqlEventLog;
  hub: EventStreamHub;
  /** Sandbox to use for tool execution. Caller picks the implementation:
   *  LocalSubprocessSandbox for local dev, E2BSandbox / CloudflareSandbox
   *  in production. */
  sandbox: SandboxExecutor;
  abortSignal?: AbortSignal;
  recordTokenUsage?: (event: SessionEvent) => Promise<void>;
}

export class NodeHarnessRuntime implements HarnessRuntime {
  history: SqlHistoryStore;
  toolResultLog: NonNullable<HarnessRuntime["toolResultLog"]>;
  defaultContext: NonNullable<HarnessRuntime["defaultContext"]>;
  sandbox: SandboxExecutor;
  /** Pending client-owned tool calls observed by the current harness turn. */
  pendingConfirmations: string[] = [];
  abortSignal?: AbortSignal;
  private messageChunkIndexes = new Map<string, number>();
  /**
   * Per-runtime serial chain for SqlEventLog writes. The harness fires
   * many `broadcast()` calls in close succession (span_start, span_first_
   * token, tool_use, tool_result, …); each used to do a fire-and-forget
   * appendAsync. SqlEventLog mints `seq` via `SELECT COALESCE(MAX(seq),
   * 0) + 1`, which races on Postgres (true concurrent connections) and
   * occasionally collides on the sessions PK. Better-sqlite3 hides the
   * race because its underlying I/O is sync, but PG users hit
   * `duplicate key value violates unique constraint
   * "session_events_pkey"`. Serialising the writes through a single
   * Promise chain preserves logical event order AND eliminates the seq
   * collision without needing per-row locking.
   */
  private writeChain: Promise<void> = Promise.resolve();
  /** First persistence failure in the current turn. A later write can
   * succeed, but the turn is still not a complete durable trajectory. */
  private writeFailure: unknown = null;

  streamMethodsForThread(threadId: string): Pick<HarnessRuntime,
    "broadcastStreamStart" | "broadcastChunk" | "broadcastStreamEnd" |
    "broadcastThinkingStart" | "broadcastThinkingChunk" | "broadcastThinkingEnd" |
    "broadcastToolInputStart" | "broadcastToolInputChunk" | "broadcastToolInputEnd"> {
    return {
      broadcastStreamStart: (id) => this.broadcastStreamStart(id, threadId),
      broadcastChunk: (id, delta) => this.broadcastChunk(id, delta, threadId),
      broadcastStreamEnd: (id, status, error) => this.broadcastStreamEnd(id, status, error, threadId),
      broadcastThinkingStart: (id) => this.broadcastThinkingStart(id, threadId),
      broadcastThinkingChunk: (id, delta) => this.broadcastThinkingChunk(id, delta, threadId),
      broadcastThinkingEnd: (id, status) => this.broadcastThinkingEnd(id, status, threadId),
      broadcastToolInputStart: (id, name) => this.broadcastToolInputStart(id, name, threadId),
      broadcastToolInputChunk: (id, delta) => this.broadcastToolInputChunk(id, delta, threadId),
      broadcastToolInputEnd: (id, status) => this.broadcastToolInputEnd(id, status, threadId),
    };
  }

  constructor(private opts: NodeHarnessRuntimeOptions) {
    this.history = new SqlHistoryStore(opts.log);
    this.toolResultLog = {
      sessionId: opts.sessionId,
      append: (event) => this.enqueuePersistedEvent(event, true),
      read: async () => {
        await this.flush();
        return opts.log.getModelEventsAsync();
      },
    };
    this.defaultContext = {
      load: async () => {
        const stored = await opts.log.getDefaultContextCheckpoint();
        if (!stored) return;
        try {
          const handoff = JSON.parse(stored.handoffJson) as { summary?: unknown; references?: unknown } | null;
          if (typeof handoff?.summary === "string" && Array.isArray(handoff.references)
            && handoff.references.every((reference) => typeof reference === "string")) {
            return { throughSeq: stored.throughSeq, handoff: { summary: handoff.summary, references: handoff.references } };
          }
        } catch (err) {
          log.warn({ err, op: "node_harness.default_context_invalid" }, "invalid Default context checkpoint");
        }
      },
      save: (throughSeq, handoff) => opts.log.saveDefaultContextCheckpoint(throughSeq, JSON.stringify(handoff)),
    };
    this.sandbox = opts.sandbox;
    this.abortSignal = opts.abortSignal;
  }

  reportStartupStep = (stage: string, durationMs: number): void => {
    log.info(
      { op: "node_harness.startup_step", session_id: this.opts.sessionId, stage, duration_ms: Math.round(durationMs) },
      "harness startup step completed",
    );
  };

  /** Call before each harness.run() so getEvents reflects DB state. */
  async refreshHistory(): Promise<void> {
    await this.history.refresh();
  }

  /**
   * Single write path. Persists the event to SqlEventLog (durable,
   * survives crash) AND publishes to the in-process hub for live SSE
   * subscribers. The order matters: persist first so a hub subscriber
   * that races a DB read after the publish always sees the event.
   *
   * Persists are serialised through `writeChain` so concurrent calls
   * don't collide on the per-session seq counter (see writeChain
   * comment above).
   */
  broadcast = (event: SessionEvent): void => {
    this.enqueuePersistedEvent(event);
    if (event.type === "span.model_request_end" && this.opts.recordTokenUsage) {
      void this.opts.recordTokenUsage(event).catch((err) =>
        log.warn({ err, op: "node_harness.token_usage_record_failed" }, "token usage audit write failed"),
      );
    }
    if (event.type === "agent.custom_tool_use") {
      this.enqueuePersistedEvent({
        type: "session.requires_action",
        action_id: event.id,
        action_type: "custom_tool_result",
        tool_use_id: event.id,
        tool_name: event.name,
        ...(event.renderer ? { renderer: event.renderer } : {}),
      });
    }
  };

  private enqueuePersistedEvent(event: SessionEvent): Promise<undefined>;
  private enqueuePersistedEvent(event: SessionEvent, requireSequence: true): Promise<number>;
  private enqueuePersistedEvent(event: SessionEvent, requireSequence?: true): Promise<number | undefined> {
    this.history.appendInPlace(event);
    const write = this.writeChain.then(async () => {
      if (requireSequence) {
        if (this.writeFailure) throw this.writeFailure;
        const { seq } = await this.opts.log.appendWithResult(event);
        if (seq == null) throw new Error("Session event did not receive a sequence number.");
        const [stored] = await this.opts.log.getEventsAsync(seq - 1);
        if (stored) this.opts.hub.publish(this.opts.sessionId, stored);
        return seq;
      }
      await this.opts.log.appendAsync(event);
      const all = await this.opts.log.getEventsAsync();
      const last = all[all.length - 1];
      if (last) this.opts.hub.publish(this.opts.sessionId, last);
    });
    this.writeChain = write.then(() => {}).catch((err) => {
        this.writeFailure ??= err;
        log.warn({ err, op: "node_harness.broadcast_persist_failed" }, "broadcast persist failed");
        // Reset the chain so a single failure doesn't poison every
        // subsequent broadcast (the SQL adapter typically recovers on
        // the next attempt — connection wasn't lost, just a constraint
        // hit).
      });
    return write;
  }

  /**
   * Durability barrier for a harness turn. `broadcast()` deliberately stays
   * synchronous for the common harness contract, so the state machine calls
   * this once the harness returns and before it marks the session idle.
   */
  async flush(): Promise<void> {
    await this.writeChain;
    if (this.writeFailure) {
      const cause = this.writeFailure instanceof Error
        ? this.writeFailure
        : new Error(String(this.writeFailure));
      throw new Error("one or more harness events failed to persist", { cause });
    }
  }

  // Stream lifecycle events: broadcast-only (NOT persisted to events log,
  // matching the CF contract — the eventual agent.message is the canonical
  // record). For PoC simplicity we publish a synthetic event without a seq.
  broadcastStreamStart = async (messageId: string, threadId?: string): Promise<void> => {
    this.messageChunkIndexes.set(messageId, 0);
    this.opts.hub.publish(this.opts.sessionId, {
      type: "agent.message_stream_start",
      message_id: messageId,
      ...(threadId ? { session_thread_id: threadId } : {}),
    } as unknown as SessionEvent);
  };
  broadcastChunk = async (messageId: string, delta: string, threadId?: string): Promise<void> => {
    const chunkIndex = this.messageChunkIndexes.get(messageId) ?? 0;
    this.messageChunkIndexes.set(messageId, chunkIndex + 1);
    this.opts.hub.publish(this.opts.sessionId, {
      type: "agent.message_chunk",
      message_id: messageId,
      delta,
      chunk_index: chunkIndex,
      ...(threadId ? { session_thread_id: threadId } : {}),
    } as unknown as SessionEvent);
  };
  broadcastStreamEnd = async (
    messageId: string,
    status: "completed" | "aborted",
    errorText?: string,
    threadId?: string,
  ): Promise<void> => {
    this.opts.hub.publish(this.opts.sessionId, {
      type: "agent.message_stream_end",
      message_id: messageId,
      status,
      error_text: errorText,
      ...(threadId ? { session_thread_id: threadId } : {}),
    } as unknown as SessionEvent);
    this.messageChunkIndexes.delete(messageId);
  };

  broadcastThinkingStart = async (thinkingId: string, threadId?: string): Promise<void> => {
    this.opts.hub.publish(this.opts.sessionId, {
      type: "agent.thinking_stream_start",
      thinking_id: thinkingId,
      ...(threadId ? { session_thread_id: threadId } : {}),
    } as unknown as SessionEvent);
  };
  broadcastThinkingChunk = async (thinkingId: string, delta: string, threadId?: string): Promise<void> => {
    this.opts.hub.publish(this.opts.sessionId, {
      type: "agent.thinking_chunk",
      thinking_id: thinkingId,
      delta,
      ...(threadId ? { session_thread_id: threadId } : {}),
    } as unknown as SessionEvent);
  };
  broadcastThinkingEnd = async (
    thinkingId: string,
    status: "completed" | "aborted",
    threadId?: string,
  ): Promise<void> => {
    this.opts.hub.publish(this.opts.sessionId, {
      type: "agent.thinking_stream_end",
      thinking_id: thinkingId,
      status,
      ...(threadId ? { session_thread_id: threadId } : {}),
    } as unknown as SessionEvent);
  };

  broadcastToolInputStart = async (
    toolUseId: string,
    toolName?: string,
    threadId?: string,
  ): Promise<void> => {
    this.opts.hub.publish(this.opts.sessionId, {
      type: "agent.tool_use_input_stream_start",
      tool_use_id: toolUseId,
      tool_name: toolName,
      ...(threadId ? { session_thread_id: threadId } : {}),
    } as unknown as SessionEvent);
  };
  broadcastToolInputChunk = async (toolUseId: string, delta: string, threadId?: string): Promise<void> => {
    this.opts.hub.publish(this.opts.sessionId, {
      type: "agent.tool_use_input_chunk",
      tool_use_id: toolUseId,
      delta,
      ...(threadId ? { session_thread_id: threadId } : {}),
    } as unknown as SessionEvent);
  };
  broadcastToolInputEnd = async (
    toolUseId: string,
    status: "completed" | "aborted",
    threadId?: string,
  ): Promise<void> => {
    this.opts.hub.publish(this.opts.sessionId, {
      type: "agent.tool_use_input_stream_end",
      tool_use_id: toolUseId,
      status,
      ...(threadId ? { session_thread_id: threadId } : {}),
    } as unknown as SessionEvent);
  };
}

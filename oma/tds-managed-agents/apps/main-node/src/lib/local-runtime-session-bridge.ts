import type { Logger } from "@open-managed-agents/observability";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { SqlEventLog } from "@open-managed-agents/event-log/sql";
import type { AgentConfig, SessionEvent } from "@open-managed-agents/shared";
import { generateEventId } from "@open-managed-agents/shared";
import type { HarnessRuntime } from "@open-managed-agents/agent/harness/interface";
import { AcpTranslator } from "@open-managed-agents/agent/harness/acp-translate";
import type { RuntimeRegistry } from "../routes/runtimes.js";
import type { EventStreamHub } from "./event-stream-hub.js";

interface LocalRuntimeBinding {
  runtime_id: string;
  acp_agent_id: string;
}

interface LocalRuntimeSessionState {
  translator: AcpTranslator;
  eventChain: Promise<void>;
  writeChain: Promise<void>;
  activeTurnId?: string;
}

export interface LocalRuntimeSessionBridge {
  initLocalRuntimeSession(input: {
    tenantId: string;
    sessionId: string;
    agentId: string;
    agentSnapshot: AgentConfig;
    branchBaselineRequired?: boolean;
  }): Promise<void>;
  appendLocalRuntimeEvent(input: {
    tenantId: string;
    sessionId: string;
    agentId: string;
    agentSnapshot: AgentConfig;
    event: SessionEvent;
  }): Promise<{ status: number; body: string }>;
  onWorkEvent(input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    event: unknown;
  }): Promise<void>;
  onWorkCompleted(input: {
    tenantId: string;
    runtimeId: string;
    workId: string;
    ok: boolean;
    error?: string | null;
  }): Promise<void>;
}

export function createLocalRuntimeSessionBridge(deps: {
  sql: SqlClient;
  runtimes: RuntimeRegistry;
  newEventLog(sessionId: string): SqlEventLog;
  hub: EventStreamHub;
  logger: Logger;
  ids: { workId(): string };
}): LocalRuntimeSessionBridge {
  const sessions = new Map<string, LocalRuntimeSessionState>();
  const debugAcp = process.env.OMA_BRIDGE_DEBUG_ACP === "1";

  const logAcp = (op: string, data: Record<string, unknown>) => {
    if (!debugAcp) return;
    deps.logger.debug({ op, ...data }, "local runtime acp");
  };

  const summarizeEvent = (event: SessionEvent): Record<string, unknown> => {
    const base: Record<string, unknown> = { type: event.type };
    if ("message_id" in event && typeof event.message_id === "string") base.message_id = event.message_id;
    if ("turn_id" in event && typeof event.turn_id === "string") base.turn_id = event.turn_id;
    if ("tool_use_id" in event && typeof event.tool_use_id === "string") base.tool_use_id = event.tool_use_id;
    if ("mcp_tool_use_id" in event && typeof event.mcp_tool_use_id === "string") {
      base.mcp_tool_use_id = event.mcp_tool_use_id;
    }
    if ("name" in event && typeof event.name === "string") base.name = event.name;
    if ("error" in event && typeof event.error === "string") base.error = event.error;
    if ("status" in event && typeof event.status === "string") base.status = event.status;
    if ("content" in event) {
      const content = event.content;
      if (typeof content === "string") {
        base.content_preview = content.slice(0, 200);
        base.content_length = content.length;
      } else if (Array.isArray(content)) {
        base.content_blocks = content.length;
        const text = content
          .filter((block) => block && typeof block === "object" && (block as { type?: string }).type === "text")
          .map((block) => (block as { text?: string }).text ?? "")
          .join("");
        if (text) base.content_preview = text.slice(0, 200);
      }
    }
    if ("delta" in event && typeof event.delta === "string") {
      base.delta_length = event.delta.length;
      base.delta_preview = event.delta.slice(0, 120);
    }
    if ("event" in event && event.event && typeof event.event === "object") {
      const runtimeEvent = event.event as { type?: string; message?: string; turn_id?: string };
      if (runtimeEvent.type) base.runtime_event_type = runtimeEvent.type;
      if (runtimeEvent.turn_id) base.runtime_turn_id = runtimeEvent.turn_id;
      if (runtimeEvent.message) base.runtime_event_message = runtimeEvent.message.slice(0, 200);
    }
    return base;
  };

  const summarizeAcpUpdate = (event: unknown): Record<string, unknown> => {
    const update = event && typeof event === "object"
      ? (event as { update?: Record<string, unknown> }).update
      : undefined;
    if (!update || typeof update !== "object") return {};
    const summary: Record<string, unknown> = {};
    const sessionUpdate = update.sessionUpdate;
    if (typeof sessionUpdate === "string") summary.session_update = sessionUpdate;
    const toolCallId = update.toolCallId;
    if (typeof toolCallId === "string") summary.tool_call_id = toolCallId;
    const status = update.status;
    if (typeof status === "string") summary.status = status;
    const title = update.title;
    if (typeof title === "string") summary.title = title;
    const content = update.content;
    if (content && typeof content === "object") {
      const text = (content as { text?: unknown }).text;
      if (typeof text === "string") {
        summary.content_length = text.length;
        summary.content_preview = text.slice(0, 160);
      }
    }
    const rawOutput = update.rawOutput;
    if (typeof rawOutput === "string") {
      summary.raw_output_length = rawOutput.length;
      summary.raw_output_preview = rawOutput.slice(0, 200);
    } else if (rawOutput !== undefined) {
      const encoded = JSON.stringify(rawOutput);
      summary.raw_output_length = encoded.length;
      summary.raw_output_preview = encoded.slice(0, 200);
    }
    return summary;
  };

  const appendStoredSessionEvent = async (
    sessionId: string,
    event: SessionEvent,
  ): Promise<SessionEvent | null> => {
    logAcp("persist", { session_id: sessionId, ...summarizeEvent(event) });
    const log = deps.newEventLog(sessionId);
    await log.appendAsync(event);
    const stored = await log.getEventsAsync();
    const last = stored[stored.length - 1] ?? null;
    if (last) deps.hub.publish(sessionId, last);
    return last;
  };

  const getState = (sessionId: string): LocalRuntimeSessionState => {
    let state = sessions.get(sessionId);
    if (state) return state;
    state = {
      eventChain: Promise.resolve(),
      writeChain: Promise.resolve(),
      translator: undefined as unknown as AcpTranslator,
    };
    const messageChunkIndexes = new Map<string, number>();
    const runtime = {
      broadcast: (event: SessionEvent) => {
        logAcp("emit", { session_id: sessionId, ...summarizeEvent(event) });
        state!.writeChain = state!.writeChain
          .then(() => appendStoredSessionEvent(sessionId, event))
          .then(() => undefined)
          .catch((err) => {
            deps.logger.warn(
              { err, op: "local_runtime.broadcast_failed", session_id: sessionId },
              "local runtime event persist failed",
            );
          });
      },
      broadcastStreamStart: async (messageId: string) => {
        logAcp("emit", { session_id: sessionId, type: "agent.message_stream_start", message_id: messageId });
        messageChunkIndexes.set(messageId, 0);
        deps.hub.publish(sessionId, {
          type: "agent.message_stream_start",
          message_id: messageId,
        } as unknown as SessionEvent);
      },
      broadcastChunk: async (messageId: string, delta: string) => {
        const chunkIndex = messageChunkIndexes.get(messageId) ?? 0;
        messageChunkIndexes.set(messageId, chunkIndex + 1);
        logAcp("emit", {
          session_id: sessionId,
          type: "agent.message_chunk",
          message_id: messageId,
          chunk_index: chunkIndex,
          delta_length: delta.length,
          delta_preview: delta.slice(0, 120),
        });
        deps.hub.publish(sessionId, {
          type: "agent.message_chunk",
          message_id: messageId,
          delta,
          chunk_index: chunkIndex,
        } as unknown as SessionEvent);
      },
      broadcastStreamEnd: async (
        messageId: string,
        status: "completed" | "aborted",
        errorText?: string,
      ) => {
        logAcp("emit", {
          session_id: sessionId,
          type: "agent.message_stream_end",
          message_id: messageId,
          status,
          error_text: errorText,
        });
        deps.hub.publish(sessionId, {
          type: "agent.message_stream_end",
          message_id: messageId,
          status,
          error_text: errorText,
        } as unknown as SessionEvent);
        messageChunkIndexes.delete(messageId);
      },
      broadcastThinkingStart: async (thinkingId: string) => {
        logAcp("emit", { session_id: sessionId, type: "agent.thinking_stream_start", thinking_id: thinkingId });
        deps.hub.publish(sessionId, {
          type: "agent.thinking_stream_start",
          thinking_id: thinkingId,
        } as unknown as SessionEvent);
      },
      broadcastThinkingChunk: async (thinkingId: string, delta: string) => {
        logAcp("emit", {
          session_id: sessionId,
          type: "agent.thinking_chunk",
          thinking_id: thinkingId,
          delta_length: delta.length,
          delta_preview: delta.slice(0, 120),
        });
        deps.hub.publish(sessionId, {
          type: "agent.thinking_chunk",
          thinking_id: thinkingId,
          delta,
        } as unknown as SessionEvent);
      },
      broadcastThinkingEnd: async (
        thinkingId: string,
        status: "completed" | "aborted",
      ) => {
        logAcp("emit", {
          session_id: sessionId,
          type: "agent.thinking_stream_end",
          thinking_id: thinkingId,
          status,
        });
        deps.hub.publish(sessionId, {
          type: "agent.thinking_stream_end",
          thinking_id: thinkingId,
          status,
        } as unknown as SessionEvent);
      },
    } as unknown as HarnessRuntime;
    state.translator = new AcpTranslator(runtime);
    sessions.set(sessionId, state);
    return state;
  };

  const queueEvent = async (
    sessionId: string,
    event: SessionEvent,
  ): Promise<void> => {
    const state = getState(sessionId);
    state.writeChain = state.writeChain
      .then(() => appendStoredSessionEvent(sessionId, event))
      .then(() => undefined);
    await state.writeChain;
  };

  const setSessionStatus = async (
    tenantId: string,
    sessionId: string,
    status: "idle" | "running" | "terminated",
  ): Promise<void> => {
    await deps.sql
      .prepare(`UPDATE sessions SET status = ? WHERE tenant_id = ? AND id = ?`)
      .bind(status, tenantId, sessionId)
      .run();
  };

  const initLocalRuntimeSession: LocalRuntimeSessionBridge["initLocalRuntimeSession"] =
    async (input) => {
      const binding = requireRuntimeBinding(input.agentSnapshot);
      const runtime = await deps.runtimes.get({
        tenantId: input.tenantId,
        runtimeId: binding.runtime_id,
      });
      if (!runtime || runtime.status !== "online") {
        throw new Error(`runtime ${binding.runtime_id} is not online`);
      }
      const agents = await deps.runtimes.listAgents({
        tenantId: input.tenantId,
        runtimeId: binding.runtime_id,
      });
      if (!agents.some((agent) => agent.agent_id === binding.acp_agent_id && agent.available)) {
        throw new Error(
          `runtime ${binding.runtime_id} has not reported ACP agent ${binding.acp_agent_id}`,
        );
      }
      getState(input.sessionId);
      await deps.runtimes.enqueueWork({
        tenantId: input.tenantId,
        runtimeId: binding.runtime_id,
        workId: deps.ids.workId(),
        message: {
          type: "session.start",
          session_id: input.sessionId,
          tenant_id: input.tenantId,
          agent_id: binding.acp_agent_id,
          ...(input.branchBaselineRequired ? { branch_baseline_required: true } : {}),
        },
      });
    };

  const appendLocalRuntimeEvent: LocalRuntimeSessionBridge["appendLocalRuntimeEvent"] =
    async (input) => {
      const binding = requireRuntimeBinding(input.agentSnapshot);
      if (input.event.type !== "user.message" && input.event.type !== "user.interrupt") {
        return {
          status: 422,
          body: JSON.stringify({
            error: {
              type: "unsupported_local_runtime_event",
              message: `ACP local runtime sessions currently support user.message and user.interrupt, not ${input.event.type}.`,
            },
          }),
        };
      }
      await queueEvent(input.sessionId, input.event);
      const state = getState(input.sessionId);
      if (input.event.type === "user.interrupt") {
        if (state.activeTurnId) {
          await deps.runtimes.enqueueWork({
            tenantId: input.tenantId,
            runtimeId: binding.runtime_id,
            workId: deps.ids.workId(),
            message: {
              type: "session.cancel",
              session_id: input.sessionId,
              tenant_id: input.tenantId,
              turn_id: state.activeTurnId,
            },
          });
        }
        return { status: 202, body: JSON.stringify({ accepted: true, interrupted: true }) };
      }

      const turnId = (input.event as { id?: string }).id ?? generateEventId();
      const text = userMessageText(input.event);
      state.activeTurnId = turnId;
      await setSessionStatus(input.tenantId, input.sessionId, "running");
      await queueEvent(input.sessionId, {
        type: "session.status_running",
      } as unknown as SessionEvent);
      await deps.runtimes.enqueueWork({
        tenantId: input.tenantId,
        runtimeId: binding.runtime_id,
        workId: deps.ids.workId(),
        message: {
          type: "session.prompt",
          session_id: input.sessionId,
          tenant_id: input.tenantId,
          turn_id: turnId,
          text,
        },
      });
      return { status: 202, body: JSON.stringify({ accepted: true }) };
    };

  const onWorkEvent: LocalRuntimeSessionBridge["onWorkEvent"] = async (input) => {
    if (!input.event || typeof input.event !== "object") return;
    const msg = input.event as {
      type?: string;
      session_id?: string;
      turn_id?: string;
      message?: string;
    };
    if (!msg.session_id || typeof msg.type !== "string") return;
    const state = getState(msg.session_id);
    if (msg.type === "session.event") {
      const rawEvent = input.event as {
        event?: { update?: { sessionUpdate?: string } };
      };
      state.eventChain = state.eventChain
        .then(async () => {
          logAcp("frame", {
            session_id: msg.session_id,
            turn_id: msg.turn_id,
            ...summarizeAcpUpdate(rawEvent.event),
          });
          await state.translator.consume(msg as never);
          await state.writeChain;
        })
        .catch((err) => {
          deps.logger.warn(
            { err, op: "local_runtime.acp_event_failed", session_id: msg.session_id },
            "local runtime acp event handling failed",
          );
        });
      await state.eventChain;
      return;
    }
    if (msg.type === "session.ready") {
      logAcp("frame", { session_id: msg.session_id, type: msg.type, acp_session_id: (msg as { acp_session_id?: string }).acp_session_id });
      await queueEvent(msg.session_id, {
        type: "runtime.acp_ready",
        runtime_event: msg,
      } as unknown as SessionEvent);
      return;
    }
    if (msg.type === "session.complete") {
      logAcp("frame", { session_id: msg.session_id, type: msg.type, turn_id: msg.turn_id });
      await state.eventChain;
      await state.translator.flush("completed");
      await state.writeChain;
      state.activeTurnId = undefined;
      await setSessionStatus(input.tenantId, msg.session_id, "idle");
      await queueEvent(msg.session_id, {
        type: "session.status_idle",
        stop_reason: { type: "end_turn" },
      } as unknown as SessionEvent);
      return;
    }
    if (msg.type === "session.error") {
      logAcp("frame", { session_id: msg.session_id, type: msg.type, turn_id: msg.turn_id, message: msg.message });
      await state.eventChain;
      await state.translator.flush("aborted");
      await state.writeChain;
      state.activeTurnId = undefined;
      await setSessionStatus(input.tenantId, msg.session_id, "idle");
      await queueEvent(msg.session_id, {
        type: "session.error",
        error: msg.message ?? "ACP local runtime error",
      } as unknown as SessionEvent);
      await queueEvent(msg.session_id, {
        type: "session.status_idle",
        stop_reason: { type: "error" },
      } as unknown as SessionEvent);
      return;
    }
    if (msg.type === "session.disposed") {
      logAcp("frame", { session_id: msg.session_id, type: msg.type });
      sessions.delete(msg.session_id);
    }
  };

  const onWorkCompleted: LocalRuntimeSessionBridge["onWorkCompleted"] = async (input) => {
    if (input.ok) return;
    const row = await deps.sql
      .prepare(
        `SELECT message_json FROM onprem_runtime_work
          WHERE tenant_id = ? AND id = ? LIMIT 1`,
      )
      .bind(input.tenantId, input.workId)
      .first<{ message_json: string }>();
    if (!row) return;
    const message = JSON.parse(row.message_json) as { session_id?: string };
    if (!message.session_id) return;
    await setSessionStatus(input.tenantId, message.session_id, "idle");
    await queueEvent(message.session_id, {
      type: "session.error",
      error: input.error ?? "ACP local runtime work failed",
    } as unknown as SessionEvent);
    await queueEvent(message.session_id, {
      type: "session.status_idle",
      stop_reason: { type: "error" },
    } as unknown as SessionEvent);
  };

  return {
    initLocalRuntimeSession,
    appendLocalRuntimeEvent,
    onWorkEvent,
    onWorkCompleted,
  };
}

function requireRuntimeBinding(agent: AgentConfig): LocalRuntimeBinding {
  const binding = agent.runtime_binding;
  if (
    binding &&
    typeof binding.runtime_id === "string" &&
    typeof binding.acp_agent_id === "string"
  ) {
    return binding;
  }
  throw new Error("agent is not bound to an ACP local runtime");
}

function userMessageText(event: SessionEvent): string {
  const content = (event as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (!block || typeof block !== "object") return "";
      const typed = block as { type?: string; text?: unknown };
      return typed.type === "text" && typeof typed.text === "string"
        ? typed.text
        : "";
    })
    .filter(Boolean)
    .join("\n");
}

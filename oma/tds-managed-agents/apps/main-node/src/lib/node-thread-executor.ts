import { nanoid } from "nanoid";
import { formatDeepAgentsSubtaskLabel } from "@open-managed-agents/api-types";
import { nodeCallableAgentVersion } from "./node-callable-agent.js";
import { NodeHarnessRuntime } from "./node-harness-runtime.js";
import type { LanguageModel } from "ai";
import type { AgentConfig, SessionEvent, UserMessageEvent } from "@open-managed-agents/shared";
import type {
  HarnessContext,
  HarnessInterface,
  HarnessRuntime,
  HistoryStore,
  SandboxExecutor,
} from "@open-managed-agents/agent/harness/interface";
import { InMemoryHistory } from "@open-managed-agents/agent/runtime/history";

export interface NodeThreadExecutorOptions {
  tenantId: string;
  sessionId: string;
  parentAgent: AgentConfig;
  sandbox: SandboxExecutor;
  parentRuntime: HarnessRuntime;
  resolveAgent(agentId: string, version?: number): Promise<AgentConfig | null>;
  buildTools(
    agent: AgentConfig,
    delegateToAgent: (agentId: string, message: string) => Promise<string>,
  ): Promise<Record<string, unknown>>;
  buildModel(agent: AgentConfig): Promise<LanguageModel>;
  buildHarness(agent: AgentConfig): HarnessInterface;
  buildContext(input: {
    agent: AgentConfig;
    userMessage: UserMessageEvent;
    tools: Record<string, unknown>;
    model: LanguageModel;
    runtime: HarnessRuntime;
    delegateToAgent: (agentId: string, message: string) => Promise<string>;
  }): Promise<HarnessContext>;
}

/**
 * Main-node implementation of the managed-agent thread contract.
 *
 * A delegated agent is a child thread in the same session: it gets a fresh
 * in-memory history and its own model/harness turn, while sharing the parent
 * sandbox. Child events are durably appended to the parent event log with a
 * `session_thread_id`, so Console can reconstruct the thread tree.
 */
export class NodeThreadExecutor {
  private generalOrdinal: number;

  constructor(private readonly options: NodeThreadExecutorOptions) {
    this.generalOrdinal = options.parentRuntime.history.getEvents().filter((event) =>
      event.type === "session.thread_created" && event.agent_id === "general",
    ).length;
  }

  delegate(agentId: string, message: string): Promise<string> {
    return this.run(this.options.parentAgent, agentId, message, this.options.parentRuntime.history, "sthr_primary");
  }

  private async run(
    caller: AgentConfig,
    agentId: string,
    message: string,
    parentHistory: HistoryStore,
    parentThreadId: string,
  ): Promise<string> {
    const version = nodeCallableAgentVersion(caller, agentId);
    const agent = agentId === "general"
      ? generalSubagent(this.options.parentAgent)
      : await this.options.resolveAgent(agentId, version);
    if (!agent) return `Sub-agent error: agent "${agentId}"${version === undefined ? "" : ` version ${version}`} unavailable`;

    const threadId = `sthr_${nanoid(16)}`;
    const displayName = agentId === "general"
      ? formatDeepAgentsSubtaskLabel(++this.generalOrdinal, message)
      : agent.name;
    const subHistory = new InMemoryHistory();
    const userMessage: UserMessageEvent = {
      type: "user.message",
      content: [{ type: "text", text: message }],
    };
    subHistory.append(userMessage);

    const created: SessionEvent = {
      type: "session.thread_created",
      session_thread_id: threadId,
      agent_id: agent.id,
      agent_name: displayName,
      ...(agentId !== "general" ? { agent_version: agent.version } : {}),
      parent_thread_id: parentThreadId,
    } as SessionEvent;
    if (parentHistory !== this.options.parentRuntime.history) {
      parentHistory.append(created);
    }
    this.options.parentRuntime.broadcast(created);

    const delegateToAgent = (nestedAgentId: string, nestedMessage: string) =>
      this.run(agent, nestedAgentId, nestedMessage, subHistory, threadId);
    const runtime = this.threadRuntime(subHistory, threadId);

    try {
      const [tools, model] = await Promise.all([
        this.options.buildTools(agent, delegateToAgent),
        this.options.buildModel(agent),
      ]);
      const context = await this.options.buildContext({
        agent,
        userMessage,
        tools,
        model,
        runtime,
        delegateToAgent,
      });
      await this.options.buildHarness(agent).run(context);

      const response = subHistory.getEvents()
        .filter((event) => event.type === "agent.message")
        .flatMap((event) => (event as { content?: Array<{ type?: string; text?: string }> }).content ?? [])
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n");
      return response || "(sub-agent produced no text output)";
    } finally {
      const idle: SessionEvent = {
        type: "session.thread_idle",
        session_thread_id: threadId,
      } as SessionEvent;
      if (parentHistory !== this.options.parentRuntime.history) {
        parentHistory.append(idle);
      }
      this.options.parentRuntime.broadcast(idle);
    }
  }

  private threadRuntime(history: HistoryStore, threadId: string): HarnessRuntime {
    const parent = this.options.parentRuntime;
    const streams = parent instanceof NodeHarnessRuntime
      ? parent.streamMethodsForThread(threadId)
      : parent;
    const tag = (event: SessionEvent): SessionEvent => ({
      ...event,
      session_thread_id: threadId,
    } as SessionEvent);

    return {
      ...parent,
      history,
      sandbox: this.options.sandbox,
      broadcast: (event) => {
        history.append(event);
        parent.broadcast(tag(event));
      },
      // Stream events are intentionally live-only. The final persisted event
      // above carries the thread id; the stream helpers retain the normal SSE
      // behavior without introducing a second event-log representation.
      broadcastStreamStart: streams.broadcastStreamStart,
      broadcastChunk: streams.broadcastChunk,
      broadcastStreamEnd: streams.broadcastStreamEnd,
      broadcastThinkingStart: streams.broadcastThinkingStart,
      broadcastThinkingChunk: streams.broadcastThinkingChunk,
      broadcastThinkingEnd: streams.broadcastThinkingEnd,
      broadcastToolInputStart: streams.broadcastToolInputStart,
      broadcastToolInputChunk: streams.broadcastToolInputChunk,
      broadcastToolInputEnd: streams.broadcastToolInputEnd,
    };
  }
}

function generalSubagent(parent: AgentConfig): AgentConfig {
  return {
    id: "general",
    name: "general",
    model: parent.model,
    system:
      "You are a focused sub-agent. Complete the delegated task and return a " +
      "concise result. You share the caller's sandbox but cannot use MCP tools " +
      "or delegate further.",
    tools: [{
      type: "agent_toolset_20260401",
      configs: [
        { name: "bash", enabled: true },
        { name: "read", enabled: true },
        { name: "write", enabled: true },
        { name: "edit", enabled: true },
        { name: "grep", enabled: true },
        { name: "glob", enabled: true },
        { name: "web_fetch", enabled: false },
        { name: "web_search", enabled: false },
      ],
    }],
    version: 1,
    created_at: new Date().toISOString(),
  } as AgentConfig;
}

import type { SessionEvent } from "@open-managed-agents/shared";
import type { LanguageModelMiddleware } from "ai";
import type { DefaultContextHandoff, HarnessRuntime } from "./interface";
import { toolResultReferenceStatus } from "./tool-result-projection";
import { projectToolHistory } from "../runtime/model-step-events";

type ProviderMessage = Parameters<NonNullable<LanguageModelMiddleware["transformParams"]>>[0]["params"]["prompt"][number];

function sequence(event: SessionEvent): number | undefined {
  return (event as { seq?: number }).seq;
}

function toolResultId(event: SessionEvent): string | undefined {
  if (event.type === "agent.tool_result") return event.tool_use_id;
  if (event.type === "agent.mcp_tool_result") return event.mcp_tool_use_id;
}

function isGoal(event: SessionEvent): boolean {
  return event.type === "user.message" && (event as { cancelled_at_ms?: number }).cancelled_at_ms == null;
}

function isVisible(event: SessionEvent): boolean {
  return event.type === "agent.tool_use" || event.type === "agent.mcp_tool_use"
    || event.type === "agent.custom_tool_use" || toolResultId(event) !== undefined
    || event.type === "agent.message" || event.type === "agent.thinking" || isGoal(event)
    || (event.type === "agent.thread_context_compacted" && Boolean(event.summary?.length));
}

/** Check against admitted event order and the same tool grouping used on replay. */
function splitHistory(events: SessionEvent[], throughSeq: number): SessionEvent[] | undefined {
  const boundary = events.findIndex((event) => sequence(event) === throughSeq);
  if (boundary < 0) return;
  const older = events.slice(0, boundary + 1);
  const newer = events.slice(boundary + 1);
  const olderSeq = new Set(older.map(sequence));
  const pending = new Set<string>();
  let inSuffix = false;
  for (const event of projectToolHistory(events)) {
    if (!isVisible(event)) continue;
    const seq = sequence(event);
    if (seq !== undefined) {
      if (!olderSeq.has(seq)) inSuffix = true;
      else if (inSuffix) return;
    }
    if (event.type === "agent.tool_use" || event.type === "agent.mcp_tool_use" || event.type === "agent.custom_tool_use") {
      if (!inSuffix) pending.add(event.id);
    }
    const id = toolResultId(event);
    if (id !== undefined && pending.delete(id) && inSuffix) return;
  }
  if (pending.size > 0) return;
  // An approval continuation has no new user.message. Keep its original
  // active request (including any attachments) ahead of the retained groups.
  const goal = newer.some(isGoal) ? undefined : older.findLast(isGoal);
  return goal ? [goal, ...newer] : newer;
}

function matchesBoundary(message: ProviderMessage, event: SessionEvent): boolean {
  if (message.role === "tool") {
    const last = message.content.at(-1);
    return last?.type === "tool-result" && last.toolCallId === toolResultId(event);
  }
  if (message.role === "user") {
    if (!isGoal(event) || event.type !== "user.message") return false;
    return message.content.length === event.content.length && message.content.every((part, index) => {
      const block = event.content[index];
      return part.type === "text" && block?.type === "text" && part.text === block.text;
    });
  }
  if (message.role === "assistant") {
    const last = message.content.at(-1);
    if (last?.type === "reasoning") return event.type === "agent.thinking" && last.text === event.text;
    if (last?.type === "text" && event.type === "agent.message") {
      const block = event.content.at(-1);
      return block?.type === "text" && last.text.trimEnd() === block.text.trimEnd();
    }
  }
  return false;
}

export async function saveDefaultContext(
  runtime: HarnessRuntime, lastCompacted: ProviderMessage, handoff: DefaultContextHandoff,
): Promise<void> {
  if (!runtime.defaultContext || !runtime.toolResultLog) return;
  const events = await runtime.toolResultLog.read();
  const matches = events.filter((event) => matchesBoundary(lastCompacted, event));
  // A provider index is local to the active request. Persist only when its
  // endpoint resolves unambiguously to a safe boundary in canonical history.
  if (matches.length !== 1) return;
  const throughSeq = sequence(matches[0]!);
  if (throughSeq === undefined || !splitHistory(events, throughSeq)) return;
  await runtime.defaultContext.save(throughSeq, handoff);
}

export async function loadDefaultContext(runtime: HarnessRuntime, events: SessionEvent[]) {
  const checkpoint = await runtime.defaultContext?.load();
  if (!checkpoint?.handoff.summary.trim() || !runtime.toolResultLog) return;
  const tail = splitHistory(events, checkpoint.throughSeq);
  if (tail) {
    const references = toolResultReferenceStatus(runtime.toolResultLog.sessionId, checkpoint.handoff.references, events);
    return { events: tail, handoff: { summary: checkpoint.handoff.summary, references: references.available }, expired: references.expired };
  }
}

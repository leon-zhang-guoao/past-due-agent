import type { Event } from "../../lib/events";
import { formatDeepAgentsSubtaskLabel } from "@open-managed-agents/api-types";

export type SessionThreadSummary = {
  id: string;
  agent_id?: string;
  agent_name?: string;
  agent_version?: number;
  parent_thread_id?: string | null;
};

type EventWithThread = Event & { session_thread_id?: string };

function isPersistedSubtaskLabel(label: string | undefined): boolean {
  return typeof label === "string" && /^Subtask \d+(?:\s+— .+)?(?: \(retry \d+\))?$/.test(label);
}

export function deepAgentsThreadIdForTask(toolCallId: string): string {
  return `sthr_da_${toolCallId.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 48)}`;
}

function taskScopeLabel(description: unknown): string | undefined {
  if (typeof description !== "string") return undefined;
  const scope = [
    /\b(?:strictly|exclusively|solely)\s+for\s+([^.!?\n;]+)/i,
    /\b(?:focused?|focus)\s+(?:only\s+)?on\s+([^.!?\n;]+)/i,
    /\b(?:review|analy[sz]e|assess|audit|inspect|evaluate|investigate|check)\b[\s\S]{0,160}?\bfor\s+([^.!?\n;]+)/i,
  ]
    .map((pattern) => pattern.exec(description)?.[1])
    .find((candidate): candidate is string => Boolean(candidate))
    ?.replace(/\s+(?:and|then)\s+(?:return|provide|report|identify|summari[sz]e).*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return scope ? `Reviewer - ${scope.toLocaleLowerCase()}` : undefined;
}

/**
 * Older Node sessions persisted only child IDs. Recover their semantic labels
 * from the parent task call so live and reloaded views tell the same story.
 */
export function labelDeepAgentsThreads(
  threads: readonly SessionThreadSummary[],
  events: readonly Event[],
): SessionThreadSummary[] {
  const labelsByThreadId = new Map<string, string>();
  const attemptsByDescription = new Map<string, { baseLabel: string; attempts: number }>();
  let ordinal = 0;
  for (const event of events) {
    if (event.type !== "agent.tool_use" || event.name !== "task" || !event.id) continue;
    const description = (event.input as { description?: unknown } | undefined)?.description;
    const normalizedDescription = typeof description === "string" ? description.trim() : "";
    const previous = normalizedDescription ? attemptsByDescription.get(normalizedDescription) : undefined;
    if (previous) {
      previous.attempts += 1;
      labelsByThreadId.set(
        deepAgentsThreadIdForTask(event.id),
        `${previous.baseLabel} (retry ${previous.attempts})`,
      );
      continue;
    }
    ordinal += 1;
    const baseLabel = formatDeepAgentsSubtaskLabel(ordinal, normalizedDescription);
    if (normalizedDescription) attemptsByDescription.set(normalizedDescription, { baseLabel, attempts: 0 });
    labelsByThreadId.set(
      deepAgentsThreadIdForTask(event.id),
      baseLabel,
    );
  }

  return threads.map((thread) => {
    const label = isPersistedSubtaskLabel(thread.agent_name)
      ? thread.agent_name
      : labelsByThreadId.get(thread.id) ?? thread.agent_name;
    if (!label) return thread;
    return {
      ...thread,
      agent_name: label,
    };
  });
}

function reportHeading(text: string): string {
  const firstNonEmptyLine = text.split("\n").find((line) => line.trim());
  return (firstNonEmptyLine ?? "").replace(/^#{1,6}\s*/, "").toLocaleLowerCase();
}

function reviewerOutputText(event: Event): string {
  if (event.type === "agent.message") {
    const text = (Array.isArray(event.content) ? event.content : [])
      .map((block) => block.type === "text" ? block.text : "")
      .join("\n");
    return reportHeading(text);
  }
  if (event.type !== "agent.presentation") return "";
  const presentation = event as Event & {
    blocks?: Array<{ type?: unknown; markdown?: unknown; title?: unknown }>;
    provenance?: { summary?: unknown };
  };
  return [
    ...(presentation.blocks ?? []).flatMap((block) => [
      typeof block.markdown === "string" ? reportHeading(block.markdown) : "",
      typeof block.title === "string" ? block.title : "",
    ]),
  ].join("\n").toLocaleLowerCase();
}

function scopeTokens(label: string): string[] {
  return label
    .replace(/^reviewer\s*-\s*/i, "")
    .toLocaleLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3);
}

/**
 * Native DeepAgents subagents share supplemental OMA tools with their parent.
 * A child presentation tool call therefore lacks a native thread id and can
 * be persisted as primary-thread output. Re-project only unambiguous reviewer
 * presentations into the matching child tab, leaving the canonical event log
 * and genuinely coordinator-owned presentations untouched.
 */
export function assignDeepAgentsReviewerOutputThreads(
  events: readonly Event[],
): Map<number, string> {
  const tasks = events.flatMap((event, index) => {
    if (event.type !== "agent.tool_use" || event.name !== "task" || typeof event.id !== "string") return [];
    const label = taskScopeLabel((event.input as { description?: unknown } | undefined)?.description);
    const tokens = label ? scopeTokens(label) : [];
    return tokens.length >= 2
      ? [{ index, threadId: deepAgentsThreadIdForTask(event.id), tokens }]
      : [];
  });

  const assignments = new Map<number, string>();
  for (const [index, event] of events.entries()) {
    const threadId = (event as EventWithThread).session_thread_id ?? "sthr_primary";
    if (threadId !== "sthr_primary" || (event.type !== "agent.presentation" && event.type !== "agent.message")) continue;
    const text = reviewerOutputText(event);
    const matches = tasks
      .filter((task) => task.tokens.every((token) => text.includes(token)))
      .sort((left, right) => Math.abs(left.index - index) - Math.abs(right.index - index));
    if (matches.length > 0) assignments.set(index, matches[0]!.threadId);
  }
  return assignments;
}

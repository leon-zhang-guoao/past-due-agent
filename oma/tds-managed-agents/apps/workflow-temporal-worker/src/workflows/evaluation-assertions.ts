import type { EvaluationPlanAssertion } from "@open-managed-agents/workflow-engine";
import type { StepResult } from "../activities/oma-session-activities.js";

type EventRecord = Record<string, unknown> & { type?: string; seq?: number };

export function evaluateWorkflowAssertions(
  result: StepResult,
  assertions: EvaluationPlanAssertion[],
): string[] {
  const events = result.events ?? [];
  return assertions.flatMap((assertion) => {
    if (assertion.type === "answer_contains") {
      return result.output.includes(assertion.value) ? [] : [`answer did not contain: ${assertion.value}`];
    }
    if (assertion.type === "tool_output_contains") {
      return (result.toolOutput ?? "").includes(assertion.value) ? [] : [`tool output did not contain: ${assertion.value}`];
    }
    if (assertion.type === "tool_used") {
      return events.some((event) => (event.type === "agent.tool_use" || event.type === "agent.custom_tool_use") && event.name === assertion.name)
        ? []
        : [`tool was not used: ${assertion.name}`];
    }
    if (assertion.type === "child_threads_idle") {
      return childThreadsIdleAssertionFailure(events, assertion.min_count ?? 1);
    }
    if (assertion.type === "child_threads_parallel") {
      return childThreadsParallelAssertionFailure(events, assertion.min_count ?? 2);
    }
    if (assertion.type === "todos_rehydrated") {
      return todoAssertionFailure(events, assertion);
    }
    if (assertion.type === "tool_result_error") {
      return toolResultErrorAssertionFailure(events, assertion.name);
    }
    if (assertion.type === "model_request_budget") {
      const count = events.filter((event) => event.type === "span.model_request_start").length;
      return count <= assertion.max_requests ? [] : [`model request budget ${assertion.max_requests} exceeded: observed ${count}`];
    }
    if (assertion.type === "tool_confirmation") {
      return confirmationAssertionFailure(events, assertion.name, assertion.result);
    }
    if (assertion.type === "custom_tool_result") {
      return customToolResultAssertionFailure(events, assertion.name, assertion.content);
    }
    if (assertion.type === "action_renderer") {
      return actionRendererAssertionFailure(events, assertion);
    }
    return [];
  });
}

function childThreadsParallelAssertionFailure(events: EventRecord[], minimum: number): string[] {
  const created = events.filter((event) => event.type === "session.thread_created" && typeof event.session_thread_id === "string");
  const firstIdle = events.find((event) => event.type === "session.thread_idle" && typeof event.seq === "number")?.seq ?? Number.POSITIVE_INFINITY;
  const beforeIdle = created.filter((event) => typeof event.seq === "number" && event.seq < firstIdle);
  return beforeIdle.length >= minimum ? [] : [`expected ${minimum} child threads to be created before the first child became idle; observed ${beforeIdle.length}`];
}

function toolResultErrorAssertionFailure(events: EventRecord[], toolName: string): string[] {
  const failed = events.some((event) => event.type === "agent.tool_use" && event.name === toolName && typeof event.id === "string"
    && events.some((candidate) => candidate.type === "agent.tool_result" && candidate.tool_use_id === event.id && candidate.is_error === true));
  return failed ? [] : [`${toolName} did not produce a canonical error result`];
}

function childThreadsIdleAssertionFailure(events: EventRecord[], minCount: number): string[] {
  const created = new Set<string>();
  const idle = new Set<string>();
  for (const event of events) {
    if (event.type === "session.thread_created" && typeof event.session_thread_id === "string") {
      created.add(event.session_thread_id);
    }
    if (event.type === "session.thread_idle" && typeof event.session_thread_id === "string") {
      idle.add(event.session_thread_id);
    }
  }
  const completed = [...created].filter((threadId) => idle.has(threadId));
  return completed.length >= minCount && completed.length === created.size
    ? []
    : [`expected ${minCount} child threads to reach idle; observed ${completed.length}`];
}

function customToolResultAssertionFailure(events: EventRecord[], toolName: string, expectedContent?: string): string[] {
  for (const use of events) {
    if (use.type !== "agent.custom_tool_use" || use.name !== toolName || typeof use.id !== "string") continue;
    const requiresAction = events.find((event) => event.type === "session.requires_action" && event.action_type === "custom_tool_result" && event.tool_use_id === use.id);
    const supplied = events.find((event) => event.type === "user.custom_tool_result" && event.custom_tool_use_id === use.id && (expectedContent === undefined || JSON.stringify(event.content ?? "").includes(expectedContent)));
    const result = events.find((event) => event.type === "agent.tool_result" && event.tool_use_id === use.id && typeof event.seq === "number" && event.seq > (supplied?.seq ?? Number.POSITIVE_INFINITY));
    if (requiresAction && supplied && result) return [];
  }
  return [`no ${toolName} call completed the required custom-tool-result sequence`];
}

function actionRendererAssertionFailure(
  events: EventRecord[],
  assertion: Extract<EvaluationPlanAssertion, { type: "action_renderer" }>,
): string[] {
  for (const event of events) {
    if (event.type !== "agent.custom_tool_use" || event.name !== assertion.name) continue;
    const renderer = event.renderer;
    const present = !!renderer && typeof renderer === "object";
    if (assertion.present === false) return present ? [`${assertion.name} unexpectedly exposed an action renderer`] : [];
    const descriptor = renderer as Record<string, unknown> | undefined;
    if (present && (assertion.id === undefined || descriptor?.id === assertion.id) && (assertion.version === undefined || descriptor?.version === assertion.version)) return [];
  }
  return [assertion.present === false ? `${assertion.name} unexpectedly exposed an action renderer` : `${assertion.name} did not expose the requested action renderer`];
}

function todoAssertionFailure(
  events: EventRecord[],
  assertion: Extract<EvaluationPlanAssertion, { type: "todos_rehydrated" }>,
): string[] {
  const userMessages = events.filter((event) => event.type === "user.message");
  const secondUserSeq = userMessages[1]?.seq;
  const snapshots = events.filter((event) => {
    if (event.type !== "agent.tool_use" || event.name !== "write_todos" || typeof event.id !== "string") return false;
    const result = events.find((candidate) => candidate.type === "agent.tool_result" && candidate.tool_use_id === event.id);
    return Boolean(result && result.is_error !== true && Array.isArray((event.input as { todos?: unknown } | undefined)?.todos));
  });
  const latest = snapshots.at(-1);
  const todos = (latest?.input as { todos?: Array<{ content?: unknown; status?: unknown }> } | undefined)?.todos;
  const expected = todos?.some((todo) => todo.content === assertion.content && todo.status === assertion.status);
  const minimum = assertion.min_snapshots ?? 2;
  return userMessages.length >= 2 && snapshots.length >= minimum && typeof secondUserSeq === "number" && typeof latest?.seq === "number" && latest.seq > secondUserSeq && expected
    ? []
    : [`expected ${minimum} completed Todo snapshots and a post-follow-up ${assertion.content}=${assertion.status} update`];
}

function confirmationAssertionFailure(
  events: EventRecord[],
  toolName: string,
  decision: "allow" | "deny",
): string[] {
  const uses = events.filter((event) => event.type === "agent.tool_use" && event.name === toolName && typeof event.id === "string" && event.evaluated_permission === "ask");
  for (const use of uses) {
    const requiresAction = events.find((event) => event.type === "session.requires_action" && event.action_type === "tool_confirmation" && event.tool_use_id === use.id);
    const confirmation = events.find((event) => event.type === "user.tool_confirmation" && event.tool_use_id === use.id && event.result === decision);
    const result = events.find((event) => event.type === "agent.tool_result" && event.tool_use_id === use.id && typeof event.seq === "number" && event.seq > (confirmation?.seq ?? Number.POSITIVE_INFINITY));
    const resultMatches = decision === "deny" ? result?.is_error === true : Boolean(result && result.is_error !== true);
    if (requiresAction && confirmation && resultMatches) return [];
  }
  return [`no ${toolName} call completed the required ${decision} confirmation sequence`];
}

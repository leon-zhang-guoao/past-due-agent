import type { Event } from "../../lib/events";

export type DeepAgentsTodoStatus = "pending" | "in_progress" | "completed";

export interface DeepAgentsTodo {
  content: string;
  status: DeepAgentsTodoStatus;
}

export interface DeepAgentsTodoPlan {
  /** Stable key of the first write_todos event for this user turn. */
  anchorEventKey: string;
  /** Most recent valid write_todos event, useful for a precise update hint. */
  latestEventKey: string;
  todos: DeepAgentsTodo[];
  updates: number;
  completed: number;
  inProgress: number;
}

type TodoInput = {
  content?: unknown;
  status?: unknown;
};

const TODO_STATUSES = new Set<DeepAgentsTodoStatus>([
  "pending",
  "in_progress",
  "completed",
]);

/**
 * Console-side projection of DeepAgents' intrinsic write_todos tool.
 *
 * The interface deliberately accepts only an ordered event list and returns
 * render-ready plans. Parsing, turn grouping, malformed-input handling and
 * progress calculation stay here, leaving SessionDetail as a simple caller.
 * A later write_todos call is a full snapshot, not a patch: it is therefore
 * authoritative for the plan state in that user turn.
 */
export function deriveDeepAgentsTodoPlans(events: readonly Event[]): DeepAgentsTodoPlan[] {
  const plans: DeepAgentsTodoPlan[] = [];
  let currentPlan: DeepAgentsTodoPlan | undefined;

  for (const event of events) {
    if (event.type === "user.message") {
      currentPlan = undefined;
      continue;
    }
    if (event.type !== "agent.tool_use" || event.name !== "write_todos") continue;

    const todos = parseTodos(event.input);
    const eventKey = sessionEventProjectionKey(event);
    if (!todos || !eventKey) continue;

    if (!currentPlan) {
      currentPlan = makePlan(eventKey, todos);
      plans.push(currentPlan);
      continue;
    }

    currentPlan.todos = todos;
    currentPlan.latestEventKey = eventKey;
    currentPlan.updates += 1;
    applyProgress(currentPlan);
  }

  return plans;
}

/** Stable enough for the persisted event log and SSE-delivered events. */
export function sessionEventProjectionKey(event: Pick<Event, "id" | "seq">): string | undefined {
  if (typeof event.id === "string" && event.id.length > 0) return `id:${event.id}`;
  if (typeof event.seq === "number") return `seq:${event.seq}`;
  return undefined;
}

function makePlan(anchorEventKey: string, todos: DeepAgentsTodo[]): DeepAgentsTodoPlan {
  const plan: DeepAgentsTodoPlan = {
    anchorEventKey,
    latestEventKey: anchorEventKey,
    todos,
    updates: 1,
    completed: 0,
    inProgress: 0,
  };
  applyProgress(plan);
  return plan;
}

function applyProgress(plan: DeepAgentsTodoPlan): void {
  plan.completed = plan.todos.filter((todo) => todo.status === "completed").length;
  plan.inProgress = plan.todos.filter((todo) => todo.status === "in_progress").length;
}

function parseTodos(input: Record<string, unknown> | undefined): DeepAgentsTodo[] | undefined {
  if (!input || !Array.isArray(input.todos)) return undefined;

  const todos = input.todos.flatMap((candidate): DeepAgentsTodo[] => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return [];
    const { content, status } = candidate as TodoInput;
    if (typeof content !== "string" || !content.trim()) return [];
    if (typeof status !== "string" || !TODO_STATUSES.has(status as DeepAgentsTodoStatus)) return [];
    return [{ content: content.trim(), status: status as DeepAgentsTodoStatus }];
  });

  return todos.length > 0 ? todos : undefined;
}

// @generated — do not edit directly.
// Source: packages/api-types/src/deepagents.ts

/**
 * A small, harness-owned convention carried inside DeepAgents' native
 * `task.description`. DeepAgents does not expose a distinct title field in
 * its task schema, so this marker lets callers provide a concise operator
 * label without extending or changing that native schema.
 */
export function deepAgentsTaskTitle(description: unknown): string | undefined {
  if (typeof description !== "string") return undefined;
  const title = /^\s*\[task-title:\s*([^\]\r\n]+)\]/i.exec(description)?.[1]
    ?.replace(/\s+/g, " ")
    .trim();
  return title || undefined;
}

/** Operator-facing name for one delegated DeepAgents task. */
export function formatDeepAgentsSubtaskLabel(ordinal: number, description: unknown): string {
  const title = deepAgentsTaskTitle(description);
  return title ? `Subtask ${ordinal} — ${title}` : `Subtask ${ordinal}`;
}

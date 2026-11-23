import type { Event } from "../../lib/events";

export type DeepAgentsRuntimeEvidence = {
  key: "write_todos" | "task" | "native_skills";
  label: string;
};

/** Session-scoped evidence for DeepAgents-only behavior. Configuration alone
 * is deliberately insufficient: this surface explains what happened, rather
 * than advertising dormant runtime features. */
export function deriveDeepAgentsRuntimeEvidence(
  events: readonly Event[],
): DeepAgentsRuntimeEvidence[] {
  const usedPlanning = events.some(
    (event) => event.type === "agent.tool_use" && event.name === "write_todos",
  );
  const usedDelegation = events.some(
    (event) => event.type === "agent.tool_use" && event.name === "task",
  ) || events.some(
    (event) => event.type === "session.thread_created"
      && typeof event.agent_id === "string"
      && event.agent_id.startsWith("deepagents:"),
  );
  const usedNativeSkills = events.some((event) => {
    if (event.type !== "agent.tool_use" || event.name !== "read") return false;
    const path = event.input?.file_path;
    return typeof path === "string" && path.includes("/.skills/");
  });

  return [
    ...(usedPlanning ? [{ key: "write_todos" as const, label: "Native planning" }] : []),
    ...(usedDelegation ? [{ key: "task" as const, label: "Native subagent delegation" }] : []),
    ...(usedNativeSkills ? [{ key: "native_skills" as const, label: "Native skill discovery" }] : []),
  ];
}

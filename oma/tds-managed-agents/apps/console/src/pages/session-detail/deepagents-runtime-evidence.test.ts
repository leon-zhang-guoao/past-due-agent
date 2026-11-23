import { describe, expect, it } from "vitest";
import type { Event } from "../../lib/events";
import { deriveDeepAgentsRuntimeEvidence } from "./deepagents-runtime-evidence";

describe("deriveDeepAgentsRuntimeEvidence", () => {
  it("only returns DeepAgents-specific capabilities observed in this Session", () => {
    const evidence = deriveDeepAgentsRuntimeEvidence([
      { type: "session.harness_configured", harness: "deepagents", tools: { write_todos: true, task: true } },
      { type: "agent.tool_use", name: "write_todos", input: { todos: [] } },
      { type: "agent.tool_use", name: "read", input: { file_path: "/sandbox/.skills/analysis/SKILL.md" } },
    ] as Event[]);

    expect(evidence).toEqual([
      { key: "write_todos", label: "Native planning" },
      { key: "native_skills", label: "Native skill discovery" },
    ]);
  });

  it("recognizes task delegation from a native child thread", () => {
    expect(deriveDeepAgentsRuntimeEvidence([
      { type: "session.thread_created", agent_id: "deepagents:general-purpose" },
    ] as Event[])).toEqual([
      { key: "task", label: "Native subagent delegation" },
    ]);
  });

  it("does not advertise configured but unused capabilities", () => {
    expect(deriveDeepAgentsRuntimeEvidence([
      { type: "session.harness_configured", harness: "deepagents", tools: { write_todos: true, task: true, native_skills: true } },
    ] as Event[])).toEqual([]);
  });
});

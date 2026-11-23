import { describe, expect, it } from "vitest";
import {
  assignDeepAgentsReviewerOutputThreads,
  deepAgentsThreadIdForTask,
  labelDeepAgentsThreads,
} from "./deepagents-thread-label";

describe("labelDeepAgentsThreads", () => {
  it("numbers subtask tabs and uses an explicit task title", () => {
    const first = "call_quality";
    const second = "call_policy";
    const threads = labelDeepAgentsThreads([
      { id: deepAgentsThreadIdForTask(first), agent_name: "general-purpose" },
      { id: deepAgentsThreadIdForTask(second), agent_name: "general-purpose" },
    ], [
      { type: "agent.tool_use", id: first, name: "task", input: { description: "[task-title: Data quality]\nReview the source records." } },
      { type: "agent.tool_use", id: second, name: "task", input: { description: "[task-title: Escalation policy]\nReview the escalation rules." } },
    ] as never);

    expect(threads.map((thread) => thread.agent_name)).toEqual([
      "Subtask 1 — Data quality",
      "Subtask 2 — Escalation policy",
    ]);
  });

  it("preserves the canonical subtask name persisted by the runtime", () => {
    const id = "call_quality";
    const threads = labelDeepAgentsThreads([
      { id: deepAgentsThreadIdForTask(id), agent_name: "Subtask 4 — Data quality" },
    ], [
      { type: "agent.tool_use", id, name: "task", input: { description: "[task-title: Data quality]\nReview the source records." } },
    ] as never);

    expect(threads[0]?.agent_name).toBe("Subtask 4 — Data quality");
  });

  it("numbers legacy tasks without a title instead of exposing the native type", () => {
    const first = "call_quality";
    const retry = "call_quality_retry";
    const threads = labelDeepAgentsThreads([
      { id: deepAgentsThreadIdForTask(first), agent_name: "general-purpose" },
      { id: deepAgentsThreadIdForTask(retry), agent_name: "general-purpose" },
    ], [
      { type: "agent.tool_use", id: first, name: "task", input: { description: "Review the document strictly for DATA QUALITY. Return findings." } },
      { type: "agent.tool_use", id: retry, name: "task", input: { description: "Review the document strictly for DATA QUALITY. Return findings." } },
    ] as never);

    expect(threads.map((thread) => thread.agent_name)).toEqual([
      "Subtask 1",
      "Subtask 1 (retry 1)",
    ]);
  });

  it("numbers an exclusively-for legacy task", () => {
    const id = "call_operational";
    const threads = labelDeepAgentsThreads([
      { id: deepAgentsThreadIdForTask(id), agent_name: "general-purpose" },
    ], [
      { type: "agent.tool_use", id, name: "task", input: { description: "Review exclusively for OPERATIONAL RISK." } },
    ] as never);

    expect(threads[0]?.agent_name).toBe("Subtask 1");
  });

  it("numbers a normal legacy task instead of exposing the native subagent type", () => {
    const id = "call_policy";
    const threads = labelDeepAgentsThreads([
      { id: deepAgentsThreadIdForTask(id), agent_name: "general-purpose" },
    ], [
      { type: "agent.tool_use", id, name: "task", input: { description: "Review the supplied document for ESCALATION POLICY. Return findings." } },
    ] as never);

    expect(threads[0]?.agent_name).toBe("Subtask 1");
  });
});

describe("assignDeepAgentsReviewerOutputThreads", () => {
  it("moves unscoped child output out of Main when its reviewer scope is unambiguous", () => {
    const events = [
      {
        type: "agent.tool_use",
        id: "task_operational",
        name: "task",
        input: { description: "Review the supplied document strictly for OPERATIONAL RISK." },
      },
      {
        type: "agent.presentation",
        presentation_id: "pres_operational",
        blocks: [{ type: "markdown", markdown: "# Operational-risk review\n\nThe operations control has a gap." }],
      },
      {
        type: "agent.tool_use",
        id: "task_escalation",
        name: "task",
        input: { description: "Review the supplied document strictly for ESCALATION POLICY." },
      },
      {
        type: "agent.message",
        content: [{ type: "text", text: "# Escalation-policy review\n\nThe escalation policy is incomplete." }],
      },
      {
        type: "agent.presentation",
        presentation_id: "pres_main",
        blocks: [{ type: "markdown", markdown: "# Consolidated recommendation" }],
      },
    ] as never[];

    expect(assignDeepAgentsReviewerOutputThreads(events as never)).toEqual(new Map([
      [1, deepAgentsThreadIdForTask("task_operational")],
      [3, deepAgentsThreadIdForTask("task_escalation")],
    ]));
  });

  it("moves an exclusively-scoped child presentation out of Main", () => {
    const events = [
      {
        type: "agent.tool_use",
        id: "task_operational",
        name: "task",
        input: { description: "Review the supplied document exclusively for OPERATIONAL RISK." },
      },
      {
        type: "agent.presentation",
        blocks: [{ type: "markdown", markdown: "# Operational-risk review\n\nFindings." }],
      },
    ] as never[];

    expect(assignDeepAgentsReviewerOutputThreads(events as never)).toEqual(new Map([
      [1, deepAgentsThreadIdForTask("task_operational")],
    ]));
  });
});

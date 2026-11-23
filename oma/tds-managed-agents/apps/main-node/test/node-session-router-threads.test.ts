import { describe, expect, it } from "vitest";
import { NodeSessionRouter } from "../src/lib/node-session-router.js";

describe("NodeSessionRouter threads", () => {
  it("preserves persisted subagent metadata when listing threads after reload", async () => {
    const router = new NodeSessionRouter({
      sql: {
        prepare: () => ({
          bind: () => ({
            all: async () => ({
              results: [{
                id: "sthr_da_quality",
                type: "session.thread_created",
                data: JSON.stringify({
                  agent_id: "deepagents:general-purpose",
                  agent_name: "Reviewer - data quality",
                  parent_thread_id: "sthr_primary",
                }),
              }],
            }),
          }),
        }),
      } as never,
    } as never);

    await expect(router.listThreads("sess-1")).resolves.toEqual({
      data: [{
        id: "sthr_da_quality",
        agent_id: "deepagents:general-purpose",
        agent_name: "Reviewer - data quality",
        parent_thread_id: "sthr_primary",
      }],
    });
  });
});

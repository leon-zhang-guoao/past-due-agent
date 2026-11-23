import { describe, expect, it } from "vitest";
import { createLocalRuntimeSessionBridge } from "../src/lib/local-runtime-session-bridge.js";

describe("LocalRuntimeSessionBridge interrupt", () => {
  it("forwards an active ACP turn as a session.cancel command", async () => {
    const persisted: Array<{ type?: string }> = [];
    const work: Array<Record<string, unknown>> = [];
    let workSequence = 0;
    const bridge = createLocalRuntimeSessionBridge({
      sql: {
        prepare: () => ({
          bind: () => ({ run: async () => ({}) }),
        }),
      } as never,
      runtimes: {
        enqueueWork: async (input: { message: Record<string, unknown> }) => {
          work.push(input.message);
          return {} as never;
        },
      } as never,
      newEventLog: () => ({
        appendAsync: async (event: { type?: string }) => { persisted.push(event); },
        getEventsAsync: async () => persisted,
      }) as never,
      hub: { publish: () => {} } as never,
      logger: { debug: () => {}, warn: () => {} } as never,
      ids: { workId: () => `work-${++workSequence}` },
    });
    const agent = {
      runtime_binding: { runtime_id: "runtime-1", acp_agent_id: "acp-agent-1" },
    } as never;

    await bridge.appendLocalRuntimeEvent({
      tenantId: "tenant-1",
      sessionId: "sess-1",
      agentId: "agent-1",
      agentSnapshot: agent,
      event: {
        type: "user.message",
        id: "turn-1",
        content: [{ type: "text", text: "analyse the attachment" }],
      } as never,
    });
    const result = await bridge.appendLocalRuntimeEvent({
      tenantId: "tenant-1",
      sessionId: "sess-1",
      agentId: "agent-1",
      agentSnapshot: agent,
      event: { type: "user.interrupt" } as never,
    });

    expect(result).toEqual({
      status: 202,
      body: '{"accepted":true,"interrupted":true}',
    });
    expect(work).toEqual([
      expect.objectContaining({
        type: "session.prompt",
        session_id: "sess-1",
        turn_id: "turn-1",
        text: "analyse the attachment",
      }),
      expect.objectContaining({
        type: "session.cancel",
        session_id: "sess-1",
        turn_id: "turn-1",
      }),
    ]);
    expect(persisted.map((event) => event.type)).toEqual([
      "user.message",
      "session.status_running",
      "user.interrupt",
    ]);
  });
});

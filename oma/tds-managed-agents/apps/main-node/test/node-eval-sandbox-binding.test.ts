import { describe, expect, it, vi } from "vitest";
import type { SessionRouter } from "@open-managed-agents/session-runtime";
import { createNodeEvalSandboxBinding } from "../src/lib/node-eval-sandbox-binding.js";

function makeBinding() {
  const router = {
    init: vi.fn().mockResolvedValue(undefined),
    appendEvent: vi.fn().mockResolvedValue({ status: 202, body: '{"accepted":true}' }),
    getFullStatus: vi.fn().mockResolvedValue({ status: "idle", usage: {} }),
    getEvents: vi.fn().mockResolvedValue({ data: [], has_more: false }),
    exec: vi.fn().mockResolvedValue({ exit_code: 0, output: "ok" }),
  } as unknown as SessionRouter;
  const onEventAccepted = vi.fn().mockResolvedValue(undefined);
  const binding = createNodeEvalSandboxBinding({
    router,
    tenantId: "tenant-1",
    environmentId: "env-1",
    onEventAccepted,
  });
  return { binding, router, onEventAccepted };
}

describe("Node eval sandbox binding", () => {
  it("maps session initialization to the Node session router", async () => {
    const { binding, router } = makeBinding();
    const response = await binding.fetch("http://oma/sessions/session-1/init", {
      method: "PUT",
      body: JSON.stringify({ agent_id: "agent-1", title: "Eval trial" }),
    });

    expect(response.status).toBe(204);
    expect(router.init).toHaveBeenCalledWith("session-1", expect.objectContaining({
      agentId: "agent-1",
      environmentId: "env-1",
      tenantId: "tenant-1",
    }));
  });

  it("appends events and signals the existing async execution queue", async () => {
    const { binding, router, onEventAccepted } = makeBinding();
    const event = { type: "user.message", id: "event-1", content: [{ type: "text", text: "run" }] };
    const response = await binding.fetch("http://oma/sessions/session-1/event", {
      method: "POST",
      body: JSON.stringify(event),
    });

    expect(response.status).toBe(202);
    expect(router.appendEvent).toHaveBeenCalledWith("session-1", event);
    expect(onEventAccepted).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      eventType: "user.message",
    });
  });

  it("forwards status, event history, and sandbox exec calls", async () => {
    const { binding, router } = makeBinding();

    expect((await binding.fetch("http://oma/sessions/session-1/full-status")).status).toBe(200);
    const status = await binding.fetch("http://oma/sessions/session-1/status");
    expect((await binding.fetch("http://oma/sessions/session-1/events?after_seq=4&limit=20&order=asc")).status).toBe(200);
    expect((await binding.fetch("http://oma/sessions/session-1/exec", {
      method: "POST",
      body: JSON.stringify({ command: "printf ok", timeout_ms: 1000 }),
    })).status).toBe(200);

    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ status: "idle" });
    expect(router.getFullStatus).toHaveBeenCalledWith("session-1");
    expect(router.getEvents).toHaveBeenCalledWith("session-1", {
      afterSeq: 4,
      limit: 20,
      order: "asc",
    });
    expect(router.exec).toHaveBeenCalledWith("session-1", {
      command: "printf ok",
      timeout_ms: 1000,
    });
  });
});

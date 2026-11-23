import { describe, expect, it, vi } from "vitest";
import { TemporalWorkflowEngine } from "@open-managed-agents/workflow-temporal-adapter";

describe("TemporalWorkflowEngine.cancel", () => {
  it("projects an accepted cancellation so Console does not retain a running Run", async () => {
    const cancel = vi.fn(async () => {});
    const publish = vi.fn(async () => true);
    const engine = new TemporalWorkflowEngine({
      client: { workflow: { getHandle: vi.fn(() => ({ cancel })) } } as never,
      runs: {
        get: async () => ({ id: "wr_1", temporal_workflow_id: "oma/wr_1", projection_revision: 7 }),
        publish,
      } as never,
      idempotency: { begin: async () => "created", complete: async () => {} } as never,
      namespace: "default",
      taskQueue: "oma-agent-delivery-v1",
    });

    await engine.cancel({
      tenantId: "tenant_1",
      workflowRunId: "wr_1",
      requestedBy: "user_1",
      reason: "Cancelled from OMA Console",
      idempotencyKey: "cancel-wr-1",
    });

    expect(cancel).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith({
      tenantId: "tenant_1",
      workflowRunId: "wr_1",
      revision: 8,
      status: "cancelled",
      currentStep: "cancelled",
      result: { cancellation: { requested_by: "user_1", reason: "Cancelled from OMA Console" } },
    });
  });
});

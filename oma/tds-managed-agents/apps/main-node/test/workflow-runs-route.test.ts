import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { buildWorkflowRunRoutes } from "../src/routes/workflow-runs.js";

describe("workflow run routes", () => {
  it("passes validated expected artifact paths to Agent Delivery only", async () => {
    const start = vi.fn(async () => ({ workflowRunId: "wr-1", status: "running" as const }));
    const app = new Hono<{ Variables: { tenant_id: string; user_id?: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); await next(); });
    app.route("/", buildWorkflowRunRoutes({
      engine: { start, signal: async () => {}, cancel: async () => {}, describe: async () => null },
      runs: {} as never,
      temporal: { adapter: "temporal", connected: true },
    }));
    const submit = (paths: string[], workflow_type = "agent-delivery-v1") => app.request("http://oma.test/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workflow_type, input: { goal: "Create a report", expected_artifact_paths: paths } }),
    });
    expect((await submit(["session/outputs/report.docx"])).status).toBe(201);
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      input: expect.objectContaining({ expected_artifact_paths: ["session/outputs/report.docx"] }),
    }));
    expect((await submit(["session/resources/input.docx"])).status).toBe(400);
    expect((await submit(["/tmp/report.docx"])).status).toBe(400);
    expect((await submit(["report.docx"], "agent-research-brief-v1")).status).toBe(400);
    expect(start).toHaveBeenCalledTimes(1);
  });
  it("interrupts every linked Session when a workflow is cancelled", async () => {
    const cancel = vi.fn(async () => undefined);
    const interruptSession = vi.fn(async () => undefined);
    const routes = buildWorkflowRunRoutes({
      engine: { start: async () => ({ workflowRunId: "unused", status: "running" }), signal: async () => {}, cancel, describe: async () => null },
      runs: { snapshot: async () => ({ id: "wr-1", sessions: [{ session_id: "sess-1" }, { session_id: "sess-1" }, { session_id: "sess-2" }] }) } as never,
      temporal: { adapter: "temporal", connected: true },
      interruptSession,
    });
    const app = new Hono<{ Variables: { tenant_id: string; user_id?: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); c.set("user_id", "user_1"); await next(); });
    app.route("/", routes);

    const response = await app.request("http://oma.test/wr-1/cancel", {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "cancel-1" }, body: JSON.stringify({ reason: "User cancelled" }),
    });
    expect(response.status).toBe(202);
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ workflowRunId: "wr-1", reason: "User cancelled" }));
    expect(interruptSession).toHaveBeenCalledTimes(2);
    expect(interruptSession).toHaveBeenCalledWith({ tenantId: "tenant_1", sessionId: "sess-1", reason: "User cancelled" });
    expect(interruptSession).toHaveBeenCalledWith({ tenantId: "tenant_1", sessionId: "sess-2", reason: "User cancelled" });
  });

  it("cascades an evaluation workflow through its Eval Run and linked sessions before deleting the record", async () => {
    const deletedSessions: string[] = []; const deletedEvalRuns: string[] = []; const remove = vi.fn(async () => true);
    const routes = buildWorkflowRunRoutes({
      engine: { start: async () => ({ workflowRunId: "unused", status: "running" }), signal: async () => {}, cancel: async () => {}, describe: async () => null },
      runs: { snapshot: async () => ({ id: "wr-1", status: "completed", input: { eval_run_id: "eval-1" }, sessions: [{ session_id: "session-1" }, { session_id: "session-1" }, { session_id: "session-2" }] }), delete: remove } as never,
      temporal: { adapter: "temporal", connected: true },
      deleteSession: async ({ sessionId }) => { deletedSessions.push(sessionId); },
      deleteEvalRun: async ({ runId }) => { deletedEvalRuns.push(runId); },
    });
    const app = new Hono<{ Variables: { tenant_id: string; user_id?: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); await next(); });
    app.route("/", routes);

    const response = await app.request("http://oma.test/wr-1", { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(deletedEvalRuns).toEqual(["eval-1"]);
    expect(deletedSessions).toEqual(["session-1", "session-2"]);
    expect(remove).toHaveBeenCalledWith({ tenantId: "tenant_1", workflowRunId: "wr-1" });
  });

  it("rejects generic starts of evaluation-plan-v1 before a Workflow Run is created", async () => {
    const start = vi.fn();
    const routes = buildWorkflowRunRoutes({
      engine: { start, signal: async () => {}, cancel: async () => {}, describe: async () => null },
      runs: {} as never,
      temporal: { adapter: "temporal", connected: true },
    });
    const app = new Hono<{ Variables: { tenant_id: string; user_id?: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant_1");
      c.set("user_id", "user_1");
      await next();
    });
    app.route("/", routes);

    const response = await app.request("http://oma.test/", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "test-evaluation-plan-generic-start" },
      body: JSON.stringify({ workflow_type: "evaluation-plan-v1", input: { goal: "Run memory conformance" } }),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: "evaluation-plan-v1 must be launched through a published Evaluation Plan using POST /v1/evals/launch",
    });
    expect(start).not.toHaveBeenCalled();
  });

  it("rejects generic starts of platform-owned Ask OMA workflows before a resource snapshot exists", async () => {
    const start = vi.fn();
    const routes = buildWorkflowRunRoutes({
      engine: { start, signal: async () => {}, cancel: async () => {}, describe: async () => null },
      runs: {} as never,
      temporal: { adapter: "temporal", connected: true },
    });
    const app = new Hono<{ Variables: { tenant_id: string; user_id?: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); c.set("user_id", "user_1"); await next(); });
    app.route("/", routes);

    const response = await app.request("http://oma.test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workflow_type: "ask-oma-read-v1", input: { goal: "Inspect another user's private Session" } }),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error: "ask-oma-read-v1 is initiated by its authorized platform capability, not the generic workflow endpoint",
    });
    expect(start).not.toHaveBeenCalled();
  });
});

import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { validExpectedArtifactPaths } from "@open-managed-agents/http-routes";
import { WORKFLOW_CATALOG, type WorkflowEngine, SqlWorkflowRunStore, type WorkflowType, workflowDefinition } from "@open-managed-agents/workflow-engine";

interface Vars { Variables: { tenant_id: string; user_id?: string } }

export interface WorkflowTemporalStatus {
  adapter: "temporal" | "in-memory";
  connected: boolean;
  namespace?: string;
  taskQueue?: string;
}

export function buildWorkflowRunRoutes(deps: {
  engine: WorkflowEngine;
  runs: SqlWorkflowRunStore;
  temporal: WorkflowTemporalStatus;
  /** Runtime-aware session removal, including sandbox and file cleanup. */
  deleteSession?: (input: { tenantId: string; sessionId: string }) => Promise<void>;
  /** Propagates cancellation to any currently running Session linked to this Run. */
  interruptSession?: (input: { tenantId: string; sessionId: string; reason?: string }) => Promise<void>;
  /** Deletes the Eval Run (and its owned resources) when this is an eval workflow. */
  deleteEvalRun?: (input: { tenantId: string; runId: string }) => Promise<void>;
}) {
  const app = new Hono<Vars>();
  const key = (c: { req: { header(name: string): string | undefined } }) => c.req.header("idempotency-key")?.trim() || `auto_${randomUUID()}`;

  app.post("/", async (c) => {
    type StartBody = { application_id?: string; workflow_type?: WorkflowType; input?: { goal?: string; context_refs?: unknown; expected_artifact_paths?: unknown } };
    const body = await c.req.json<StartBody>().catch(() => ({} as StartBody));
    const goal = body.input?.goal?.trim();
    if (!goal) return c.json({ error: "input.goal is required" }, 400);
    const workflowType = body.workflow_type ?? "agent-delivery-v1";
    if (!workflowDefinition(workflowType)) return c.json({ error: "Unsupported workflow_type" }, 422);
    if (workflowType === "evaluation-plan-v1") {
      return c.json({ error: "evaluation-plan-v1 must be launched through a published Evaluation Plan using POST /v1/evals/launch" }, 422);
    }
    // This platform-owned capability must be created only after its resource
    // authorization and evidence snapshot have been established by Ask OMA.
    // The generic workflow endpoint cannot safely perform either operation.
    if (workflowType === "ask-oma-read-v1" || workflowType === "agent-package-test-v1") {
      return c.json({ error: `${workflowType} is initiated by its authorized platform capability, not the generic workflow endpoint` }, 422);
    }
    if (body.input?.context_refs !== undefined && (!Array.isArray(body.input.context_refs) || !body.input.context_refs.every((v: unknown) => typeof v === "string"))) return c.json({ error: "input.context_refs must be an array of strings" }, 400);
    const expectedPaths = body.input?.expected_artifact_paths;
    if (expectedPaths !== undefined && (workflowType !== "agent-delivery-v1" || !validExpectedArtifactPaths(expectedPaths))) {
      return c.json({ error: "input.expected_artifact_paths requires agent-delivery-v1 and up to 20 relative workspace paths" }, 400);
    }
    try {
      const ref = await deps.engine.start({ tenantId: c.var.tenant_id, applicationId: body.application_id, workflowType, requestedBy: { type: c.var.user_id ? "account" : "system", id: c.var.user_id ?? "api-key" }, input: {
        goal, context_refs: body.input?.context_refs as string[] | undefined,
        ...(expectedPaths !== undefined ? { expected_artifact_paths: expectedPaths } : {}),
      }, idempotencyKey: key(c) });
      const run = await deps.engine.describe({ tenantId: c.var.tenant_id, workflowRunId: ref.workflowRunId });
      return c.json(run ?? { id: ref.workflowRunId, status: ref.status }, 201);
    } catch (error) { return workflowError(c, error); }
  });

  app.get("/", async (c) => {
    const limit = Number(c.req.query("limit") ?? 50);
    return c.json({ data: await deps.runs.list({ tenantId: c.var.tenant_id, limit: Number.isFinite(limit) ? limit : 50 }) });
  });

  app.get("/catalog", (c) => c.json({ data: WORKFLOW_CATALOG }));

  // This reports main-node's adapter state. The Console never contacts the
  // Temporal Server directly and does not receive its address or credentials.
  app.get("/status", (c) => c.json({ temporal: deps.temporal }));

  app.get("/:id", async (c) => {
    try {
      const run = await deps.engine.describe({ tenantId: c.var.tenant_id, workflowRunId: c.req.param("id"), refresh: c.req.query("refresh") === "true" });
      return run ? c.json(run) : c.json({ error: "Workflow Run not found" }, 404);
    } catch (error) { return workflowError(c, error); }
  });

  app.post("/:id/signals/approval", async (c) => {
    const body = await c.req.json<{ decision?: string; comment?: string }>().catch(() => ({} as { decision?: string; comment?: string }));
    if (body.decision !== "approved" && body.decision !== "rejected") return c.json({ error: "decision must be approved or rejected" }, 400);
    try {
      await deps.engine.signal({ tenantId: c.var.tenant_id, workflowRunId: c.req.param("id"), signal: "approval", payload: { decision: body.decision, comment: body.comment, decidedBy: c.var.user_id ?? "api-key" }, idempotencyKey: key(c) });
      return c.json({}, 202);
    } catch (error) { return workflowError(c, error); }
  });

  app.post("/:id/cancel", async (c) => {
    const body = await c.req.json<{ reason?: string }>().catch(() => ({} as { reason?: string }));
    try {
      await deps.engine.cancel({ tenantId: c.var.tenant_id, workflowRunId: c.req.param("id"), requestedBy: c.var.user_id ?? "api-key", reason: body.reason, idempotencyKey: key(c) });
      if (deps.interruptSession) {
        const run = await deps.runs.snapshot({ tenantId: c.var.tenant_id, workflowRunId: c.req.param("id") });
        for (const sessionId of new Set(run?.sessions.map((session) => session.session_id) ?? [])) {
          await deps.interruptSession({ tenantId: c.var.tenant_id, sessionId, reason: body.reason });
        }
      }
      return c.json({}, 202);
    } catch (error) { return workflowError(c, error); }
  });

  app.delete("/:id", async (c) => {
    const tenantId = c.var.tenant_id;
    const workflowRunId = c.req.param("id");
    const run = await deps.runs.snapshot({ tenantId, workflowRunId });
    if (!run) return c.json({ error: "Workflow Run not found" }, 404);

    // Temporal cancellation is asynchronous: an Activity can still create a
    // Session after cancel() returns. Never delete the relationship record
    // while that can happen, otherwise such a Session is untracked and cannot
    // be included in this cascade.
    if (["start_pending", "running", "waiting"].includes(run.status)) {
      return c.json({ error: "Workflow Run is still active. Cancel it and wait for all activities to stop before deleting it." }, 409);
    }

    const evalRunId = (run.input as { eval_run_id?: unknown }).eval_run_id;
    try {
      if (!deps.deleteSession) return c.json({ error: "Workflow session deletion is not configured for this runtime." }, 501);
      for (const sessionId of new Set(run.sessions.map((session) => session.session_id))) {
        await deps.deleteSession({ tenantId, sessionId });
      }
      // Eval cleanup is deliberately after linked sessions. If a session
      // teardown fails, the Eval Run remains intact and the user can retry.
      if (typeof evalRunId === "string" && deps.deleteEvalRun) {
        await deps.deleteEvalRun({ tenantId, runId: evalRunId });
      }
      await deps.runs.delete({ tenantId, workflowRunId });
      return c.json({ type: "workflow_run_deleted", id: workflowRunId });
    } catch (error) {
      return c.json({ error: "Workflow Run was retained because cascade cleanup failed.", cleanup_error: error instanceof Error ? error.message : String(error) }, 409);
    }
  });

  // Internal Worker-facing endpoints. Existing API-key tenant authentication remains the guard.
  app.post("/:id/sessions", async (c) => {
    const body = await c.req.json<{ step_key?: string; attempt?: number; session_id?: string }>().catch(() => ({} as { step_key?: string; attempt?: number; session_id?: string }));
    if (!body.step_key || !Number.isInteger(body.attempt) || !body.session_id) return c.json({ error: "step_key, integer attempt and session_id are required" }, 400);
    const run = await deps.runs.get({ tenantId: c.var.tenant_id, workflowRunId: c.req.param("id") });
    if (!run) return c.json({ error: "Workflow Run not found" }, 404);
    await deps.runs.linkSession({ workflowRunId: run.id, stepKey: body.step_key, attempt: body.attempt!, sessionId: body.session_id });
    return c.body(null, 204);
  });

  app.post("/:id/projection", async (c) => {
    const body = await c.req.json<{ revision?: number; status?: "start_pending" | "running" | "waiting" | "completed" | "failed" | "cancelled"; currentStep?: string; result?: unknown; failureSummary?: string }>().catch(() => ({} as { revision?: number; status?: "start_pending" | "running" | "waiting" | "completed" | "failed" | "cancelled"; currentStep?: string; result?: unknown; failureSummary?: string }));
    if (!Number.isInteger(body.revision) || !body.status || !body.currentStep) return c.json({ error: "revision, status and currentStep are required" }, 400);
    const updated = await deps.runs.publish({ tenantId: c.var.tenant_id, workflowRunId: c.req.param("id"), revision: body.revision!, status: body.status, currentStep: body.currentStep, result: body.result, failureSummary: body.failureSummary });
    return c.json({ updated }, 200);
  });
  return app;
}

function workflowError(c: { json: (body: object, status?: number) => Response }, error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("not found")) return c.json({ error: message }, 404);
  if (message.includes("Idempotency-Key")) return c.json({ error: message }, 409);
  if (message.includes("still in progress")) return c.json({ error: message }, 409);
  return c.json({ error: message }, 502);
}

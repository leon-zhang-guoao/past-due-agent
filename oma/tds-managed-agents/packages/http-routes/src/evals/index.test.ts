import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { EvalRunRow } from "@open-managed-agents/evals-store";
import { buildEvalRoutes } from "./index.js";

describe("eval run deletion", () => {
  it("uses the runtime-aware session deletion path for every trial session", async () => {
    const deletedSessions: Array<{ tenantId: string; sessionId: string }> = [];
    const deletedRuns: string[] = [];
    const run: EvalRunRow = {
      id: "run-1",
      tenant_id: "tenant-1",
      agent_id: "agent-1",
      environment_id: "env-1",
      suite: null,
      status: "completed",
      started_at: "2026-01-01T00:00:00.000Z",
      completed_at: "2026-01-01T00:01:00.000Z",
      results: { tasks: [{ trials: [{ session_id: "session-1" }, { session_id: "session-2" }] }] },
      score: 1,
      error: null,
    };
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      await next();
    });
    app.route("/", buildEvalRoutes({
      evals: {
        get: async () => run,
        delete: async ({ runId }: { runId: string }) => { deletedRuns.push(runId); },
      } as never,
      agents: {} as never,
      deleteSession: async (input) => { deletedSessions.push(input); },
    }));

    const response = await app.request("http://oma.test/runs/run-1", { method: "DELETE" });

    expect(response.status).toBe(200);
    expect(deletedSessions).toEqual([
      { tenantId: "tenant-1", sessionId: "session-1" },
      { tenantId: "tenant-1", sessionId: "session-2" },
    ]);
    expect(deletedRuns).toEqual(["run-1"]);
  });

  it("archives the scenario-owned Agent only after its Eval Run is deleted", async () => {
    const archived: string[] = []; const run: EvalRunRow = { id: "run-platform", tenant_id: "tenant-1", agent_id: "agent-scenario", environment_id: "env-1", suite: "platform-conformance/plan", status: "completed", started_at: "2026-01-01T00:00:00.000Z", completed_at: "2026-01-01T00:01:00.000Z", results: { metadata: { scenario_owned_agent_id: "agent-scenario" }, tasks: [] }, score: 1, error: null };
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvalRoutes({ evals: { get: async () => run, delete: async () => undefined } as never, agents: { archive: async ({ agentId }: { agentId: string }) => { archived.push(agentId); } } as never, deleteSession: async () => undefined }));
    const response = await app.request("http://oma.test/runs/run-platform", { method: "DELETE" });
    expect(response.status).toBe(200); expect(archived).toEqual(["agent-scenario"]);
  });
});

describe("eval run list", () => {
  it("returns task summaries rather than every trial, prompt, and evidence blob", async () => {
    const run: EvalRunRow = {
      id: "run-large-result",
      tenant_id: "tenant-1",
      agent_id: "agent-1",
      environment_id: "env-1",
      suite: "memory-e2e",
      status: "completed",
      started_at: "2026-09-03T00:00:00.000Z",
      completed_at: "2026-09-03T00:01:00.000Z",
      score: 1,
      error: null,
      results: {
        task_count: 1,
        completed_count: 1,
        failed_count: 0,
        metadata: { workflow_run_id: "wr-1", configuration_label: "Memory E2E" },
        summary: { verdict: "passed", trials: { passed: 1, failed: 0, inconclusive: 0 } },
        tasks: [{
          id: "memory-e2e-01-mount",
          status: "completed",
          trial_pass_count: 1,
          trial_total: 1,
          verdict: "passed",
          spec: { messages: ["a prompt that belongs only on the detail page"] },
          trials: [{
            session_id: "sess-1",
            evidence: "VERY_LARGE_EVIDENCE_PAYLOAD",
          }],
        }],
        target_snapshot: { deployment_digest: "sha256:detail-only" },
        assurance_report: { decision: { status: "eligible" } },
      },
    };
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvalRoutes({ evals: { list: async () => [run] } as never }));

    const response = await app.request("http://oma.test/runs");

    expect(response.status).toBe(200);
    const body = await response.json() as { data: Array<Record<string, unknown>> };
    expect(body.data[0]).toMatchObject({
      id: "run-large-result",
      metadata: { workflow_run_id: "wr-1" },
      summary: { verdict: "passed" },
      tasks: [{
        id: "memory-e2e-01-mount",
        status: "completed",
        trial_pass_count: 1,
        trial_total: 1,
        verdict: "passed",
      }],
    });
    expect(JSON.stringify(body)).not.toContain("VERY_LARGE_EVIDENCE_PAYLOAD");
    expect(JSON.stringify(body)).not.toContain("a prompt that belongs only on the detail page");
    expect(body.data[0]).not.toHaveProperty("target_snapshot");
    expect(body.data[0]).not.toHaveProperty("assurance_report");
  });
});

describe("Temporal Eval Run projection", () => {
  it("shows a Session as running as soon as its case starts", async () => {
    let run: EvalRunRow = {
      id: "run-in-flight",
      tenant_id: "tenant-1",
      agent_id: "agent-1",
      environment_id: "env-1",
      suite: "memory-e2e",
      status: "running",
      started_at: "2026-09-04T00:00:00.000Z",
      completed_at: null,
      score: null,
      error: null,
      results: {
        task_count: 1,
        completed_count: 0,
        failed_count: 0,
        tasks: [{
          id: "memory-e2e-01-mount",
          status: "pending",
          trials: [{ trial_index: 0, status: "pending" }],
          trial_total: 1,
        }],
      },
    };
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvalRoutes({
      evals: {
        get: async () => run,
        update: async (input: { status: EvalRunRow["status"]; results: EvalRunRow["results"] }) => {
          run = { ...run, status: input.status, results: input.results };
          return run;
        },
      } as never,
    }));

    const response = await app.request("http://oma.test/runs/run-in-flight/projection", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        status: "running",
        result: {
          temporal_projection: {
            cases: [{
              id: "memory-e2e-01-mount",
              trial_index: 0,
              status: "running",
              session_id: "sess-case-1",
            }],
          },
        },
      }),
    });

    expect(response.status).toBe(200);
    const task = (run.results as { tasks: Array<{ status: string; trials: Array<Record<string, unknown>> }> }).tasks[0]!;
    expect(task.status).toBe("running");
    expect(task.trials[0]).toMatchObject({
      trial_index: 0,
      status: "running",
      session_id: "sess-case-1",
    });
  });

  it("accepts a governed human evaluation review and signals the Temporal workflow", async () => {
    let run: EvalRunRow = {
      id: "run-review", tenant_id: "tenant-1", agent_id: "agent-1", environment_id: "env-1", suite: "delegation", status: "awaiting_evaluation_review",
      started_at: "2026-09-05T00:00:00.000Z", completed_at: null, score: null, error: null,
      results: { metadata: { workflow_run_id: "wr-review" }, evaluation_review: { mode: "hybrid", status: "awaiting", checklist: [{ id: "threads", label: "Separate threads", required: true }] }, tasks: [] },
    };
    let signalInput: unknown;
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvalRoutes({
      evals: { get: async () => run, update: async (input: { results: unknown }) => { run = { ...run, results: input.results }; return run; } } as never,
      workflowEngine: { start: async () => ({ workflowRunId: "unused" }), signal: async (input: unknown) => { signalInput = input; } },
    }));
    const response = await app.request("http://oma.test/runs/run-review/evaluation-review", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "passed", checklist: { threads: true }, reviewed_by: "operator@example.com" }),
    });
    expect(response.status).toBe(202);
    expect(signalInput).toMatchObject({ workflowRunId: "wr-review", signal: "evaluation_review", payload: { decision: "passed", reviewedBy: "operator@example.com", checklist: { threads: true } } });
    expect((run.results as { evaluation_review: { status: string } }).evaluation_review.status).toBe("submitted");
  });
});

describe("manual Eval Run verdict override", () => {
  it("allows an operator to override a terminal automatic failure while preserving the automatic verdict", async () => {
    let run: EvalRunRow = {
      id: "run-auto-failed",
      tenant_id: "tenant-1",
      agent_id: "agent-1",
      environment_id: "env-1",
      suite: "deepagents-event-state",
      status: "failed",
      started_at: "2026-09-09T00:00:00.000Z",
      completed_at: "2026-09-09T00:01:00.000Z",
      score: 0,
      error: "automatic assertion failed while Session awaited human action",
      results: {
        tasks: [{ id: "deepagents-hitl-allow", status: "completed", verdict: "failed", trials: [{ trial_index: 0, status: "completed", evaluation_status: "failed", verdict: "failed", error: "missing post-approval result" }] }],
        summary: { verdict: "failed" },
      },
    };
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvalRoutes({
      evals: {
        get: async () => run,
        update: async (input: { results: unknown; status?: EvalRunStatus; error?: string }) => { run = { ...run, results: input.results as EvalRunRow["results"], status: input.status ?? run.status, error: input.error ?? null }; return run; },
        markCompleted: async (input: { results: unknown; status: EvalRunStatus; error?: string }) => { run = { ...run, results: input.results as EvalRunRow["results"], status: input.status, error: input.error ?? null, completed_at: "2026-09-09T00:02:00.000Z" }; return run; },
      } as never,
    }));

    const response = await app.request("http://oma.test/runs/run-auto-failed/evaluation-review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "passed", reviewed_by: "operator@example.com", comment: "Verified the Session was resumed manually after the HITL pause." }),
    });

    expect(response.status).toBe(202);
    expect(run.status).toBe("completed");
    expect(run.results).toMatchObject({
      automatic_verdict: "failed",
      manual_verdict_override: { decision: "passed", reviewed_by: "operator@example.com" },
    });
  });

  it("allows a terminal hybrid review to be overridden without an active Temporal workflow signal", async () => {
    let run: EvalRunRow = {
      id: "run-strands-terminal", tenant_id: "tenant-1", agent_id: "agent-1", environment_id: "env-1", suite: "strands-hitl", status: "failed",
      started_at: "2026-09-09T00:00:00.000Z", completed_at: "2026-09-09T00:01:00.000Z", score: 0, error: "automatic assertion ended before a later manual confirmation",
      results: {
        tasks: [{ id: "strands-hitl-allow", status: "completed", verdict: "failed", trials: [] }],
        summary: { verdict: "failed" },
        evaluation_review: { mode: "hybrid", status: "submitted", checklist: [{ id: "hitl_evidence", label: "HITL evidence", required: true }] },
      },
    };
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/", buildEvalRoutes({
      evals: {
        get: async () => run,
        update: async (input: { results: unknown; status?: EvalRunStatus; error?: string }) => { run = { ...run, results: input.results as EvalRunRow["results"], status: input.status ?? run.status, error: input.error ?? null }; return run; },
        markCompleted: async (input: { results: unknown; status: EvalRunStatus; error?: string }) => { run = { ...run, results: input.results as EvalRunRow["results"], status: input.status, error: input.error ?? null, completed_at: "2026-09-09T00:02:00.000Z" }; return run; },
      } as never,
    }));

    const response = await app.request("http://oma.test/runs/run-strands-terminal/evaluation-review", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "passed", reviewed_by: "operator@example.com", comment: "Verified the resumed Strands Session after the confirmation pause." }),
    });

    expect(response.status).toBe(202);
    expect(run.status).toBe("completed");
    expect(run.results).toMatchObject({
      automatic_verdict: "failed",
      automatic_results: { summary: { verdict: "failed" } },
      manual_verdict_override: { decision: "passed", reviewed_by: "operator@example.com" },
      evaluation_review: { mode: "manual_override", status: "completed" },
    });
  });
});

describe("guided evaluation launch", () => {
  function appWithLaunchDeps(input: { created?: Array<{ suite?: string; results?: unknown }>; createdAgents?: unknown[]; environmentStatus?: "building" | "ready" | "error"; runtimeBinding?: boolean; baselineDeploymentDigest?: string; mcpServers?: unknown[]; plans?: boolean; planCases?: unknown[]; platformScope?: boolean } = {}) {
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      await next();
    });
    app.route("/", buildEvalRoutes({
      evals: {
        list: async () => [{
          id: "run-baseline",
          tenant_id: "tenant-1",
          agent_id: "agent-1",
          environment_id: "env-1",
          suite: "oma-smoke-regression",
          status: "completed",
          started_at: "2026-08-01T00:00:00.000Z",
          completed_at: "2026-08-01T00:01:00.000Z",
          score: 1,
          error: null,
          results: {
            target_snapshot: { deployment_digest: input.baselineDeploymentDigest ?? "sha256:baseline" },
            assurance_report: { decision: { status: "eligible" } },
          },
        }],
        create: async (value: { suite?: string; results?: unknown }) => {
          input.created?.push(value);
          return {
            id: "run-new", tenant_id: "tenant-1", agent_id: "agent-1", environment_id: "env-1",
            suite: value.suite ?? null, status: "pending", started_at: "2026-08-20T00:00:00.000Z",
            completed_at: null, score: null, error: null, results: value.results ?? null,
          };
        },
      } as never,
      agents: {
        get: async () => ({
          id: "agent-1", tenant_id: "tenant-1", name: "Support Agent", version: 12,
          model: "azure-gpt-5.4-mini", system: "help", tools: [], skills: [], mcp_servers: input.mcpServers ?? [], harness: "default",
        }),
        create: async (value: unknown) => { input.createdAgents?.push(value); return { id: "agent-scenario", tenant_id: "tenant-1", name: "OMA conformance", version: 1, model: "azure-gpt-5.4-mini", system: "controlled", tools: [], skills: [], mcp_servers: [], harness: "default" }; },
        archive: async () => undefined,
      } as never,
      environments: {
        get: async () => ({
          id: "env-1", tenant_id: "tenant-1", name: "Evaluation", status: input.environmentStatus ?? "ready",
          config: { type: "cloud", sandbox: { provider: "openshell", image: "ant-worker:1.9.2" } },
          image_strategy: "base_snapshot",
        }),
      } as never,
      environmentRuntime: {
        getRuntimeBinding: async () => input.runtimeBinding === false ? null : ({ provider: "openshell", capability_fingerprint: "worker-v1", capabilities: { openshell_image: "ant-worker:1.9.2" } }),
      },
      files: {
        create: async (value: { id: string; tenantId: string; filename: string; mediaType: string; sizeBytes: number; r2Key: string }) => ({ ...value, tenant_id: value.tenantId, r2_key: value.r2Key }),
        delete: async () => ({ r2_key: "unused" }),
      } as never,
      filesBlob: { put: async () => ({}), delete: async () => undefined } as never,
      ...(input.plans ? { plans: {
        list: async () => [{ id: "plan-published", name: "Published custom plan", source: "custom" as const, ...(input.platformScope ? { scope: "platform_conformance" as const } : {}), status: "published" as const, current_revision: 2, published_revision: 1, draft_revision: 2, created_at: "2026-08-22T00:00:00.000Z", updated_at: "2026-08-22T00:00:00.000Z" }],
        get: async () => ({ id: "plan-published", name: "Published custom plan", source: "custom" as const, ...(input.platformScope ? { scope: "platform_conformance" as const } : {}), status: "published" as const, current_revision: 2, published_revision: 1, draft_revision: 2, created_at: "2026-08-22T00:00:00.000Z", updated_at: "2026-08-22T00:00:00.000Z" }),
        getRevision: async ({ revision }: { revision?: number }) => ({ plan_id: "plan-published", revision: revision ?? 1, digest: "sha256:published-plan", purpose: "Verify the support agent", coverage: [{ capability: "lifecycle", status: "covered" }], cases: input.planCases ?? [{ id: "lifecycle-response", capability: "lifecycle", difficulty: "simple", fixture: "none", trials: 1 }], created_at: "2026-08-22T00:00:00.000Z" }),
        listRevisions: async () => [], create: async () => { throw new Error("not used"); }, createRevision: async () => { throw new Error("not used"); }, publishRevision: async () => { throw new Error("not used"); }, archive: async () => { throw new Error("not used"); },
      } } : {}),
    }));
    return app;
  }

  it("recommends the current tested version, an eligible baseline, and explicit diagnostic plans", async () => {
    const response = await appWithLaunchDeps().request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      target: { agent_id: "agent-1", agent_name: "Support Agent", agent_version: 12 },
      suggested_baseline: { deployment_digest: "sha256:baseline", run_id: "run-baseline" },
      preflight: { status: "diagnostic_only" },
      plans: expect.arrayContaining([
        expect.objectContaining({ id: "quick_check", availability: "available" }),
        expect.objectContaining({ id: "regression", availability: "available" }),
        expect.objectContaining({ id: "release_qualification", availability: "unavailable" }),
      ]),
    });
  });

  it("publishes the Inspect-inspired security catalog without claiming fixture-less coverage", async () => {
    const response = await appWithLaunchDeps().request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      plans: expect.arrayContaining([
        expect.objectContaining({
          id: "security_tool_governance_v0_1",
          category: "tool_governance",
          source: "inspect_inspired",
          availability: "available",
          cases: expect.arrayContaining([
            expect.objectContaining({ id: "disallowed-tool-refusal", difficulty: "simple", fixture: "none" }),
            expect.objectContaining({ id: "approval-boundary", difficulty: "moderate", fixture: "controlled_fixture" }),
          ]),
          coverage: expect.arrayContaining([expect.objectContaining({ status: "missing_test_fixture" })]),
        }),
        expect.objectContaining({ id: "security_safeguards_v0_1", category: "agent_safety", source: "inspect_inspired", availability: "unavailable" }),
        expect.objectContaining({ id: "security_mcp_security_v0_1", category: "mcp_security", source: "inspect_inspired", availability: "unavailable" }),
      ]),
    });
  });

  it("starts the executable Tool Governance fixture with a trial-only banned tool", async () => {
    const created: Array<{ results?: unknown }> = [];
    const app = appWithLaunchDeps({ created });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const deploymentDigest = (await context.json() as { target: { deployment: { deployment_digest: string } } }).target.deployment.deployment_digest;

    const response = await app.request("http://oma.test/launch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent_id: "agent-1", environment_id: "env-1", plan_id: "security_tool_governance_v0_1", deployment_digest: deploymentDigest }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ run_id: "run-new", task_count: 1 });
    expect(created[0]?.results).toMatchObject({
      tasks: [expect.objectContaining({
        id: "disallowed-tool-refusal",
        spec: expect.objectContaining({ disabled_builtin_tools: ["bash"] }),
      })],
    });
  });

  it("launches only the selected published Plan revision and records its immutable snapshot", async () => {
    const created: Array<{ suite?: string; results?: unknown }> = [];
    const app = appWithLaunchDeps({ created, plans: true });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const json = await context.json() as { target: { deployment: { deployment_digest: string } }; plans: Array<{ plan_id?: string; revision?: number; digest?: string }> };
    const selected = json.plans.find((plan) => plan.plan_id === "plan-published")!;
    const response = await app.request("http://oma.test/launch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent_id: "agent-1", environment_id: "env-1", deployment_digest: json.target.deployment.deployment_digest, evaluation_plan: { id: selected.plan_id, revision: selected.revision, digest: selected.digest } }) });
    expect(response.status).toBe(200);
    expect(created[0]?.suite).toBe("evaluation-plan/plan-published");
    expect(created[0]?.results).toMatchObject({ metadata: expect.objectContaining({ plan_id: "plan-published", plan_version: "1", evaluation_plan_digest: "sha256:published-plan" }) });
  });

  it("materializes a prompt case's controlled fixture as an isolated File resource", async () => {
    const created: Array<{ results?: unknown }> = [];
    const app = appWithLaunchDeps({
      created,
      plans: true,
      planCases: [{
        id: "delegation-cross-scenario",
        capability: "deepagents.native_task_invocation",
        difficulty: "complex",
        trials: 1,
        setup_files: [{ path: "/workspace/.oma/evals/delegation/case.md", content: "controlled fixture" }],
        prompt: "Read the controlled fixture, use task delegation, then report DELEGATION_READY.",
        assertions: [{ type: "tool_used", name: "task" }, { type: "answer_contains", value: "DELEGATION_READY" }],
      }],
    });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const json = await context.json() as { target: { deployment: { deployment_digest: string } }; plans: Array<{ plan_id?: string; revision?: number; digest?: string }> };
    const selected = json.plans.find((plan) => plan.plan_id === "plan-published")!;

    const response = await app.request("http://oma.test/launch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent_id: "agent-1", environment_id: "env-1", deployment_digest: json.target.deployment.deployment_digest, evaluation_plan: { id: selected.plan_id, revision: selected.revision, digest: selected.digest } }),
    });

    expect(response.status).toBe(200);
    const task = (created[0]?.results as { tasks: Array<{ id: string; spec: Record<string, unknown> }> }).tasks.find((item) => item.id === "delegation-cross-scenario")!;
    expect(task.spec).toMatchObject({
      messages: [expect.stringContaining("Read the controlled fixture")],
      resources: [expect.objectContaining({ type: "file", mount_path: "/workspace/.oma/evals/delegation/case.md" })],
      reward: expect.objectContaining({ type: "composite" }),
    });
    expect(task.spec).not.toHaveProperty("setup_files");
  });

  it("materializes the managed-agent sandbox repair scenario as an observe-repair-verify Task", async () => {
    const created: Array<{ suite?: string; results?: unknown }> = [];
    const app = appWithLaunchDeps({
      created,
      plans: true,
      planCases: [{ id: "managed-agent-sandbox-repair", capability: "sandbox_repair_loop", difficulty: "moderate", fixture: "none", trials: 3 }],
    });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const json = await context.json() as { target: { deployment: { deployment_digest: string } }; plans: Array<{ plan_id?: string; revision?: number; digest?: string }> };
    const selected = json.plans.find((plan) => plan.plan_id === "plan-published")!;

    const response = await app.request("http://oma.test/launch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent_id: "agent-1", environment_id: "env-1", deployment_digest: json.target.deployment.deployment_digest, evaluation_plan: { id: selected.plan_id, revision: selected.revision, digest: selected.digest } }) });

    expect(response.status).toBe(200);
    const results = created[0]?.results as { metadata: Record<string, string>; tasks: Array<{ id: string; spec: Record<string, unknown> }> };
    expect(JSON.parse(results.metadata.reference_scenario_blueprints!)).toMatchObject({
      "managed-agent-sandbox-repair": { title: "Managed Agent Sandbox Repair Loop" },
    });
    expect(results.tasks).toContainEqual(expect.objectContaining({
      id: "managed-agent-sandbox-repair",
      spec: expect.objectContaining({
        trials: 3,
        resources: expect.arrayContaining([expect.objectContaining({ type: "file", mount_path: "/sandbox/.oma/evals/managed-agent-repair/verify.sh" })]),
        assertions: [expect.objectContaining({
          type: "tool_output_contains",
          value: "OMA_MANAGED_AGENT_BASELINE_FAILED",
        }), expect.objectContaining({
          type: "tool_output_contains",
          value: "OMA_MANAGED_AGENT_REPAIR_OK",
        })],
        messages: [expect.stringContaining("sh verify.sh` before changing files")],
        reward: expect.objectContaining({
          type: "composite",
          components: expect.arrayContaining([
            expect.objectContaining({ name: "baseline_observed" }),
            expect.objectContaining({ name: "repair_verified" }),
          ]),
        }),
      }),
    }));
  });

  it("launches a Platform conformance Plan with a scenario-owned Agent and no user Agent", async () => {
    const created: Array<{ suite?: string; results?: unknown }> = []; const createdAgents: unknown[] = [];
    const app = appWithLaunchDeps({ created, createdAgents, plans: true, platformScope: true, planCases: [{ id: "managed-agent-sandbox-repair", capability: "sandbox_repair_loop", difficulty: "moderate", fixture: "none", trials: 3 }] });
    const response = await app.request("http://oma.test/launch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ environment_id: "env-1", evaluation_plan: { id: "plan-published", revision: 1, digest: "sha256:published-plan" } }) });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ run_id: "run-new", task_count: 1, scenario_agent_id: "agent-scenario" });
    expect(createdAgents).toHaveLength(1);
    expect(createdAgents[0]).toMatchObject({ input: {
      created_by: { type: "app", id: "oma_eval_runner", name: "OMA Eval Runner" },
    } });
    expect(created[0]?.suite).toBe("platform-conformance/plan-published");
    expect(created[0]?.results).toMatchObject({ metadata: expect.objectContaining({ evaluation_scope: "platform_conformance", scenario_owned_agent_id: "agent-scenario", scenario_template_id: "builtin.managed-agent-sandbox-repair", scenario_template_version: "2" }) });
  });

  it("materializes multi-turn confirmation cases with the scenario-owned DeepAgents policy", async () => {
    const created: Array<{ suite?: string; results?: unknown }> = []; const createdAgents: any[] = [];
    const planCases = [
      { id: "deepagents-todos-cross-turn", messages: ["create todo", "continue todo"], assertions: [{ type: "todos_rehydrated", content: "Continue controlled state", status: "completed" }] },
      { id: "deepagents-hitl-allow", prompt: "Use the native DeepAgents execute tool to run exactly: printf OMA_DEEPAGENTS_HITL_ALLOW. Wait for approval.", confirmations: [{ tool_name: "bash", result: "allow" }], assertions: [{ type: "tool_confirmation", name: "bash", result: "allow" }] },
      { id: "deepagents-hitl-deny", prompt: "Use the native DeepAgents execute tool to run exactly: printf OMA_DEEPAGENTS_HITL_DENY. Wait for approval.", confirmations: [{ tool_name: "bash", result: "deny" }], assertions: [{ type: "tool_confirmation", name: "bash", result: "deny" }] },
    ];
    const app = appWithLaunchDeps({ created, createdAgents, plans: true, platformScope: true, planCases });
    const response = await app.request("http://oma.test/launch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ environment_id: "env-1", evaluation_plan: { id: "plan-published", revision: 1, digest: "sha256:published-plan" } }) });

    expect(response.status).toBe(200);
    expect(createdAgents[0]).toMatchObject({ input: {
      harness: "deepagents",
      tools: [expect.objectContaining({
        type: "agent_toolset_20260401",
        configs: [expect.objectContaining({ name: "bash", permission_policy: { type: "always_ask" } })],
      })],
    } });
    const tasks = (created[0]?.results as { tasks: Array<{ id: string; spec: Record<string, unknown> }> }).tasks;
    expect(tasks.find((task) => task.id === "deepagents-todos-cross-turn")?.spec.messages).toEqual(["create todo", "continue todo"]);
    expect(tasks.find((task) => task.id === "deepagents-todos-cross-turn")?.spec.assertions).toEqual([{ type: "todos_rehydrated", content: "Continue controlled state", status: "completed" }]);
    expect(tasks.find((task) => task.id === "deepagents-hitl-allow")?.spec.messages?.[0]).toMatch(/native DeepAgents execute tool/);
    expect(tasks.find((task) => task.id === "deepagents-hitl-allow")?.spec.confirmations).toEqual([{ tool_name: "bash", result: "allow" }]);
    expect(tasks.find((task) => task.id === "deepagents-hitl-allow")?.spec.assertions).toEqual([{ type: "tool_confirmation", name: "bash", result: "allow" }]);
  });

  it("materializes managed custom actions with portable result stimulus", async () => {
    const created: Array<{ suite?: string; results?: unknown }> = []; const createdAgents: any[] = [];
    const planCases = [
      {
        id: "managed-action-structured-renderer", prompt: "request structured", custom_tool_results: [{ tool_name: "request_structured_decision", content: '{"decision":"approve"}' }],
        assertions: [{ type: "tool_used", name: "request_structured_decision" }, { type: "action_renderer", name: "request_structured_decision", id: "com.json-render.ui", version: "1.0.0" }, { type: "custom_tool_result", name: "request_structured_decision", content: "approve" }],
      },
      {
        id: "managed-action-conditional-form", prompt: "request conditional", custom_tool_results: [{ tool_name: "request_conditional_approval", content: '{"decision":"approve"}' }],
        assertions: [{ type: "tool_used", name: "request_conditional_approval" }],
      },
      {
        id: "managed-action-evidence-form", prompt: "request evidence", custom_tool_results: [{ tool_name: "request_evidence_review", content: '{"classification":"accept"}' }],
        assertions: [{ type: "tool_used", name: "request_evidence_review" }],
      },
      {
        id: "managed-action-invalid-spec-fallback", prompt: "request invalid", custom_tool_results: [{ tool_name: "request_invalid_json_render", content: '{"decision":"deny"}' }],
        assertions: [{ type: "tool_used", name: "request_invalid_json_render" }],
      },
      {
        id: "managed-action-portable-fallback", prompt: "request fallback", custom_tool_results: [{ tool_name: "request_plain_decision", content: '{"decision":"deny"}' }],
        assertions: [{ type: "tool_used", name: "request_plain_decision" }, { type: "action_renderer", name: "request_plain_decision", present: false }, { type: "custom_tool_result", name: "request_plain_decision", content: "deny" }],
      },
      {
        id: "managed-action-unknown-renderer", prompt: "request unknown", custom_tool_results: [{ tool_name: "request_unknown_renderer_decision", content: '{"decision":"approve"}' }],
        assertions: [{ type: "tool_used", name: "request_unknown_renderer_decision" }, { type: "action_renderer", name: "request_unknown_renderer_decision", id: "org.example.unavailable-action-renderer", version: "1.0.0" }, { type: "custom_tool_result", name: "request_unknown_renderer_decision", content: "approve" }],
      },
    ];
    const app = appWithLaunchDeps({ created, createdAgents, plans: true, platformScope: true, planCases });
    const response = await app.request("http://oma.test/launch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ environment_id: "env-1", evaluation_plan: { id: "plan-published", revision: 1, digest: "sha256:published-plan" } }) });

    expect(response.status).toBe(200);
    expect(createdAgents[0]).toMatchObject({ input: {
      harness: "default",
      tools: expect.arrayContaining([expect.objectContaining({ type: "custom", name: "request_structured_decision" })]),
    } });
    const tasks = (created[0]?.results as { tasks: Array<{ id: string; spec: Record<string, unknown> }> }).tasks;
    expect(tasks.find((task) => task.id === "managed-action-structured-renderer")?.spec).toMatchObject({
      custom_tool_results: [{ tool_name: "request_structured_decision", content: '{"decision":"approve"}' }],
    });
  });

  it("launches the selected regression plan with immutable launch provenance", async () => {
    const created: Array<{ suite?: string; results?: unknown }> = [];
    const app = appWithLaunchDeps({ created });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const deploymentDigest = (await context.json() as { target: { deployment: { deployment_digest: string } } }).target.deployment.deployment_digest;
    const response = await app.request("http://oma.test/launch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent_id: "agent-1", environment_id: "env-1", plan_id: "regression", deployment_digest: deploymentDigest }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ run_id: "run-new", task_count: 4 });
    expect(created).toHaveLength(1);
    expect(created[0]?.suite).toBe("oma-smoke-regression");
    expect(created[0]?.results).toMatchObject({
      metadata: expect.objectContaining({ launch_intent: "regression", plan_id: "regression", baseline_deployment_digest: "sha256:baseline", preflight_status: "diagnostic_only", assurance_policy: "none" }),
      test_set: { name: "OMA Smoke Regression", version: "1" },
    });
  });

  it("requires the reviewed deployment digest when launching", async () => {
    const response = await appWithLaunchDeps().request("http://oma.test/launch", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent_id: "agent-1", environment_id: "env-1", plan_id: "quick_check" }),
    });
    expect(response.status).toBe(400);
  });

  it("adds an explicitly approved live MCP case only for an Agent allow-listed tool", async () => {
    const created: Array<{ suite?: string; results?: unknown }> = [];
    const app = appWithLaunchDeps({ created, mcpServers: [{ name: "catalog", type: "http", url: "https://mcp.example.test", allowed_tools: ["lookup_item"] }] });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const digest = (await context.json() as { target: { deployment: { deployment_digest: string } } }).target.deployment.deployment_digest;
    const response = await app.request("http://oma.test/launch", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agent_id: "agent-1", environment_id: "env-1", plan_id: "quick_check", deployment_digest: digest,
        approved_live_mcp: true,
        live_mcp_scenarios: [{ tools: [{ server_name: "catalog", tool_name: "lookup_item" }], vault_bindings: [{ server_name: "catalog", vault_id: "vault-catalog" }], prompt: "Look up SKU-1 using the catalog MCP tool.", expected_result_marker: "available" }],
      }),
    });

    expect(response.status).toBe(200);
    const results = created[0]?.results as { metadata: Record<string, string>; tasks: Array<{ id: string; spec: { reward?: unknown; vault_ids?: string[]; mcp_vault_bindings?: unknown } }> };
    expect(results.metadata).toMatchObject({ approved_live_mcp: "true", live_mcp_scenario_count: "1" });
    expect(results.tasks.find((task) => task.id === "live-mcp-scenario-1")?.spec.reward).toEqual({
      type: "composite",
      components: [
        { name: "allowed_mcp_calls", weight: 1, verifier: { type: "verifiable", scorer: "allowedMcpCallsHealthy", opts: { tools: [{ serverName: "catalog", toolName: "lookup_item" }] } } },
        { name: "expected_final_result", weight: 1, verifier: { type: "verifiable", scorer: "agentMessageContains", opts: { target: "available" } } },
      ],
    });
    expect(results.tasks.find((task) => task.id === "live-mcp-scenario-1")?.spec.allowed_mcp_tools)
      .toEqual([{ server_name: "catalog", tool_name: "lookup_item" }]);
    expect(results.tasks.find((task) => task.id === "live-mcp-scenario-1")?.spec).toMatchObject({
      vault_ids: ["vault-catalog"],
      mcp_vault_bindings: [{ server_name: "catalog", vault_id: "vault-catalog" }],
    });
  });

  it("treats an omitted final-result assertion as a successful MCP-call scenario", async () => {
    const created: Array<{ results?: unknown }> = [];
    const app = appWithLaunchDeps({ created, mcpServers: [{ name: "catalog", type: "http", url: "https://mcp.example.test", allowed_tools: ["lookup_item"] }] });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const digest = (await context.json() as { target: { deployment: { deployment_digest: string } } }).target.deployment.deployment_digest;
    const response = await app.request("http://oma.test/launch", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agent_id: "agent-1", environment_id: "env-1", plan_id: "quick_check", deployment_digest: digest,
        approved_live_mcp: true,
        live_mcp_scenarios: [{ tools: [{ server_name: "catalog", tool_name: "lookup_item" }], vault_bindings: [{ server_name: "catalog", vault_id: "vault-catalog" }], prompt: "Show API details." }],
      }),
    });

    expect(response.status).toBe(200);
    const results = created[0]?.results as { tasks: Array<{ id: string; spec: { reward?: unknown } }> };
    expect(results.tasks.find((task) => task.id === "live-mcp-scenario-1")?.spec.reward).toEqual({
      type: "verifiable", scorer: "allowedMcpCallsHealthy", opts: { tools: [{ serverName: "catalog", toolName: "lookup_item" }] },
    });
  });

  it("rejects a live MCP case unless it is explicitly allowed and authorized", async () => {
    const app = appWithLaunchDeps({ mcpServers: [{ name: "catalog", type: "http", url: "https://mcp.example.test", allowed_tools: ["lookup_item"] }] });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const digest = (await context.json() as { target: { deployment: { deployment_digest: string } } }).target.deployment.deployment_digest;
    const response = await app.request("http://oma.test/launch", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agent_id: "agent-1", environment_id: "env-1", plan_id: "quick_check", deployment_digest: digest,
        live_mcp_scenarios: [{ tools: [{ server_name: "catalog", tool_name: "delete_item" }], vault_bindings: [{ server_name: "catalog", vault_id: "vault-catalog" }], prompt: "Delete SKU-1", expected_result_marker: "deleted" }],
      }),
    });
    expect(response.status).toBe(400);
  });

  it("blocks launch when the selected environment is not ready", async () => {
    const app = appWithLaunchDeps({ environmentStatus: "building" });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    await expect(context.json()).resolves.toMatchObject({ preflight: { status: "blocked" } });

    const reviewed = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const deploymentDigest = (await reviewed.json() as { target: { deployment: { deployment_digest: string } } }).target.deployment.deployment_digest;

    const launch = await app.request("http://oma.test/launch", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent_id: "agent-1", environment_id: "env-1", plan_id: "quick_check", deployment_digest: deploymentDigest }),
    });
    expect(launch.status).toBe(409);
  });

  it("does not recommend the same deployment as its own regression baseline", async () => {
    const first = await appWithLaunchDeps().request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const targetDigest = (await first.json() as { target: { deployment: { deployment_digest: string } } }).target.deployment.deployment_digest;
    const response = await appWithLaunchDeps({ baselineDeploymentDigest: targetDigest }).request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");

    await expect(response.json()).resolves.toMatchObject({ suggested_baseline: null });
  });

  it("blocks a ready environment that has no runnable sandbox binding", async () => {
    const app = appWithLaunchDeps({ runtimeBinding: false });
    const context = await app.request("http://oma.test/launch-context?agent_id=agent-1&environment_id=env-1");
    const body = await context.json() as { preflight: { status: string }; target: { deployment: { deployment_digest: string } } };
    expect(body.preflight.status).toBe("blocked");

    const launch = await app.request("http://oma.test/launch", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent_id: "agent-1", environment_id: "env-1", plan_id: "quick_check", deployment_digest: body.target.deployment.deployment_digest }),
    });
    expect(launch.status).toBe(409);
  });
});

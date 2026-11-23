// @ts-nocheck
import { env, exports } from "cloudflare:workers";
import { describe, it, expect } from "vitest";
import { registerHarness } from "../../apps/agent/src/harness/registry";
import { tickEvalRuns } from "../../apps/main/src/eval-runner";
import { buildCfServices } from "@open-managed-agents/services";

// Lightweight test harness: emits a single agent.message per turn, then idle.
class EvalTestHarness {
  async run(ctx: any) {
    const text = ctx.userMessage?.content?.[0]?.text || "";
    ctx.runtime.broadcast({
      type: "agent.message",
      content: [{ type: "text", text: `eval-ack: ${text}` }],
    });
  }
}
registerHarness("eval-test", () => new EvalTestHarness());

// Models a portable harness pause. The evaluator must not confuse the normal
// idle boundary with terminal completion while an OMA action is unresolved.
class EvalHumanActionHarness {
  async run(ctx: any) {
    const alreadyConfirmed = ctx.runtime.history.getEvents().some((event: any) =>
      event.type === "user.tool_confirmation" && event.tool_use_id === "eval-human-action",
    );
    if (alreadyConfirmed) {
      ctx.runtime.broadcast({
        type: "agent.message",
        content: [{ type: "text", text: "HUMAN_ACTION_RESUMED" }],
      });
      return;
    }
    ctx.runtime.broadcast({
      type: "agent.tool_use",
      id: "eval-human-action",
      name: "bash",
      input: { command: "printf waiting" },
      evaluated_permission: "ask",
    });
    ctx.runtime.broadcast({
      type: "session.requires_action",
      action_type: "tool_confirmation",
      tool_name: "bash",
      tool_use_id: "eval-human-action",
    });
  }
}
registerHarness("eval-human-action", () => new EvalHumanActionHarness());

const HEADERS = { "x-api-key": "test-key", "Content-Type": "application/json" };

function api(path: string, init?: RequestInit) {
  return exports.default.fetch(new Request(`http://localhost${path}`, init));
}

async function setupAgentAndEnv(harness = "eval-test") {
  const agentRes = await api("/v1/agents", {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({
      name: "Eval Agent",
      model: "claude-sonnet-4-6",
      system: "you are helpful",
      tools: [{ type: "agent_toolset_20260401" }],
      harness,
    }),
  });
  const agent = (await agentRes.json()) as any;
  const envRes = await api("/v1/environments", {
    method: "POST",
    headers: HEADERS,
    body: JSON.stringify({ name: "eval-test-env", config: { type: "cloud" } }),
  });
  const environment = (await envRes.json()) as any;
  return { agent, environment };
}

describe("POST /v1/evals/runs", () => {
  it("requires auth", async () => {
    const res = await api("/v1/evals/runs", { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
  });

  it("rejects missing agent_id", async () => {
    const res = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ environment_id: "env-x", tasks: [] }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects empty tasks array", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const res = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ agent_id: agent.id, environment_id: environment.id, tasks: [] }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects task missing messages", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const res = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "t1" }],
      }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects unknown agent", async () => {
    const { environment } = await setupAgentAndEnv();
    const res = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: "agent-ghost",
        environment_id: environment.id,
        tasks: [{ id: "t1", messages: ["hi"] }],
      }),
    });
    expect(res.status).toBe(404);
  });

  it("creates a pending run and returns run_id", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const res = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [
          { id: "t1", messages: ["hello"] },
          { id: "t2", messages: ["world"] },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.run_id).toMatch(/^evrun-/);
    expect(body.task_count).toBe(2);

    // Fetch via GET — record should exist with status pending
    const getRes = await api(`/v1/evals/runs/${body.run_id}`, { headers: HEADERS });
    expect(getRes.status).toBe(200);
    const run = (await getRes.json()) as any;
    expect(run.status).toBe("pending");
    expect(run.task_count).toBe(2);
    expect(run.tasks).toHaveLength(2);
    expect(run.tasks[0].status).toBe("pending");
    expect(run.tasks[0].trials).toHaveLength(1);
    expect(run.tasks[0].trial_total).toBe(1);
    expect(run.tasks[0].trials[0].status).toBe("pending");
    expect(run.completed_count).toBe(0);
  });

  it("captures a safe versioned Agent Deployment snapshot without credentials", async () => {
    const agentRes = await api("/v1/agents", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        name: "Snapshot Agent",
        model: { id: "claude-sonnet-4-6", speed: "fast" },
        system: "private operating instructions",
        tools: [{ type: "agent_toolset_20260401" }],
        skills: [{ skill_id: "skill-code-review", type: "prompt", version: "3" }],
        mcp_servers: [{
          name: "github",
          type: "url",
          url: "https://mcp.example.test/rpc?access_token=url-secret",
          authorization_token: "bearer-secret",
        }],
        harness: "eval-test",
        harness_config: { "eval-test": { tools: { bash: true } } },
      }),
    });
    expect(agentRes.status).toBe(201);
    const agent = (await agentRes.json()) as any;
    const envRes = await api("/v1/environments", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        name: "snapshot-env",
        config: {
          type: "cloud",
          sandbox: { provider: "test", image: "oma/test:1", policy: "isolated" },
        },
      }),
    });
    const environment = (await envRes.json()) as any;

    const createRes = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "snapshot", messages: ["hello"] }],
      }),
    });
    const { run_id } = (await createRes.json()) as any;
    const run = (await (await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS })).json()) as any;
    const snapshot = run.target_snapshot;

    expect(snapshot).toMatchObject({
      schema_version: "oma.agent-deployment.v1",
      agent: { id: agent.id, version: agent.version },
      skills: [{ skill_id: "skill-code-review", declared_version: "3" }],
      mcp_servers: [{ name: "github", type: "url", endpoint: "https://mcp.example.test/rpc" }],
      harness: { name: "eval-test" },
      model: { id: "claude-sonnet-4-6", speed: "fast" },
      environment: {
        id: environment.id,
        sandbox: { provider: "test", image: "oma/test:1", policy: "isolated" },
      },
      provenance: { status: "partial" },
    });
    expect(snapshot.system_prompt_digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(snapshot.deployment_digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(JSON.stringify(snapshot)).not.toContain("bearer-secret");
    expect(JSON.stringify(snapshot)).not.toContain("url-secret");
    expect(JSON.stringify(snapshot)).not.toContain("private operating instructions");

    const repeatCreate = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "snapshot-repeat", messages: ["hello again"] }],
      }),
    });
    const repeatRunId = ((await repeatCreate.json()) as any).run_id;
    const repeatRun = (await (await api(`/v1/evals/runs/${repeatRunId}`, { headers: HEADERS })).json()) as any;
    expect(repeatRun.target_snapshot.deployment_digest).toBe(snapshot.deployment_digest);
  }, 60_000);
});

describe("GET /v1/evals/runs", () => {
  it("lists runs for tenant in reverse chronological order", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const r1 = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "t", messages: ["m1"] }],
      }),
    });
    const run1 = (await r1.json()) as any;
    await new Promise((r) => setTimeout(r, 10));
    const r2 = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "t", messages: ["m2"] }],
      }),
    });
    const run2 = (await r2.json()) as any;

    const listRes = await api("/v1/evals/runs", { headers: HEADERS });
    const list = (await listRes.json()) as any;
    expect(list.data.length).toBeGreaterThanOrEqual(2);
    const ids = list.data.map((r: any) => r.id);
    expect(ids.indexOf(run2.run_id)).toBeLessThan(ids.indexOf(run1.run_id));
  });
});

describe("POST /v1/evals/batches/report", () => {
  it("returns a target scorecard without taking ownership of the caller matrix", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const created = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "mcp-case", tags: ["mcp"], messages: ["hello"] }],
      }),
    });
    const { run_id } = (await created.json()) as any;
    const report = await api("/v1/evals/batches/report", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ run_ids: [run_id] }),
    });
    expect(report.status).toBe(200);
    const body = (await report.json()) as any;
    expect(body.verdict).toBe("running");
    expect(body.runs[0].run_id).toBe(run_id);
    expect(body.capability_scorecard).toEqual([
      { tag: "mcp", planned: 1, passed: 0, failed: 0, inconclusive: 0 },
    ]);
  });
});

describe("tickEvalRuns advances state", () => {
  it("keeps a run active across a human action boundary and finalizes only after the same Session resumes", async () => {
    const { agent, environment } = await setupAgentAndEnv("eval-human-action");
    const createRes = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "human-action-continuation", messages: ["wait for an operator"] }],
      }),
    });
    const { run_id } = (await createRes.json()) as any;

    await tickEvalRuns(env);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await tickEvalRuns(env);

    let run = await (await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS })).json() as any;
    const trial = run.tasks[0].trials[0];
    expect(run.status).toBe("running");
    expect(trial.status).toBe("running");
    expect(trial.trajectory_id).toBeUndefined();
    expect(trial.pending_action).toMatchObject({ action_type: "tool_confirmation", tool_name: "bash", tool_use_id: "eval-human-action" });

    const confirmation = await api(`/v1/sessions/${trial.session_id}/events`, {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({ events: [{ type: "user.tool_confirmation", tool_use_id: "eval-human-action", result: "allow" }] }),
    });
    expect(confirmation.status).toBe(200);

    for (let index = 0; index < 5; index++) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      await tickEvalRuns(env);
      run = await (await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS })).json() as any;
      if (run.status === "completed" || run.status === "failed") break;
    }
    expect(run.status).toBe("completed");
    expect(run.tasks[0].trials[0].evaluation_status).toBe("passed");
  }, 60_000);

  it("does not verify a trial before an in-flight session reaches idle under rapid ticks", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const createRes = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "rapid-tick", messages: ["hello"] }],
      }),
    });
    const { run_id } = (await createRes.json()) as any;

    // Equivalent to shortening EVAL_TICK_CRON: several scheduler invocations
    // occur before the asynchronous harness turn is able to become idle.
    await tickEvalRuns(env);
    await tickEvalRuns(env);
    await tickEvalRuns(env);

    let runRes = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
    let run = (await runRes.json()) as any;
    expect(run.tasks[0].trials[0].status).toBe("running");
    expect(run.tasks[0].trials[0].trajectory_id).toBeUndefined();
    expect(run.tasks[0].trial_pass_count).toBe(0);

    await new Promise((r) => setTimeout(r, 500));
    await tickEvalRuns(env);

    runRes = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
    run = (await runRes.json()) as any;
    expect(run.status).toBe("completed");
    expect(run.tasks[0].trial_pass_count).toBe(1);
    expect(run.tasks[0].trials[0].evaluation_status).toBe("passed");
  });

  it("advances pending → running → completed for a single-message task", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const createRes = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "single", messages: ["hello world"] }],
      }),
    });
    const { run_id } = (await createRes.json()) as any;

    // Initially pending
    let runRes = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
    let run = (await runRes.json()) as any;
    expect(run.status).toBe("pending");

    // Tick 1: pending → running, creates session, sends first message
    await tickEvalRuns(env);
    runRes = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
    run = (await runRes.json()) as any;
    expect(run.status).toBe("running");
    expect(run.tasks[0].status).toBe("running");
    expect(run.tasks[0].trials[0].status).toBe("running");
    expect(run.tasks[0].trials[0].session_id).toMatch(/^sess-/);

    // Wait for harness to complete + go idle
    await new Promise((r) => setTimeout(r, 500));

    // Tick 2: session is idle, only one message → build trajectory + finalize
    await tickEvalRuns(env);
    runRes = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
    run = (await runRes.json()) as any;
    expect(run.status).toBe("completed");
    expect(run.tasks[0].status).toBe("completed");
    expect(run.tasks[0].trials[0].trajectory_id).toMatch(/^tr-/);
    expect(run.tasks[0].trial_pass_count).toBe(1);
    expect(run.completed_count).toBe(1);
    expect(run.failed_count).toBe(0);
    expect(run.ended_at).toBeDefined();
    expect(run.summary).toMatchObject({
      verdict: "passed",
      tasks: { planned: 1, passed: 1, failed: 0, inconclusive: 0 },
      trials: { planned: 1, passed: 1, failed: 0, inconclusive: 0 },
    });
    expect(run.assurance_report).toMatchObject({
      schema_version: "oma.assurance.v1",
      effectiveness: { passed: 1, evaluated: 1, rate: 1 },
      operational_health: { attempts: 1, dependency_failures: 0, platform_failures: 0 },
      decision: { status: "eligible", reasons: [] },
    });
  }, 60_000);

  it("attributes setup failures to the platform and persists an insufficient-evidence report", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const createRes = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{
          id: "bad-setup",
          setup_files: [{ path: "relative.txt", content: "fixture" }],
          messages: ["hello"],
        }],
      }),
    });
    const { run_id } = (await createRes.json()) as any;

    await tickEvalRuns(env);

    const run = (await (await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS })).json()) as any;
    expect(run.status).toBe("failed");
    expect(run.tasks[0].trials[0]).toMatchObject({
      status: "failed",
      failure_category: "setup_failed",
      failure_attribution: "platform",
      failure_source: "sandbox",
      failure_retryable: false,
      failure_attribution_confidence: "high",
      evaluation_status: "inconclusive",
    });
    expect(run.assurance_report).toMatchObject({
      operational_health: { attempts: 1, platform_failures: 1, platform_failure_rate: 1 },
      evidence_coverage: { planned_trials: 1, capability_evaluated_trials: 0, rate: 0 },
      decision: { status: "insufficient_evidence" },
    });
  }, 60_000);

  it("multi-task run completes all tasks across multiple ticks", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const createRes = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [
          { id: "ta", messages: ["one"] },
          { id: "tb", messages: ["two"] },
          { id: "tc", messages: ["three"] },
        ],
      }),
    });
    const { run_id } = (await createRes.json()) as any;

    // Tick + wait loop
    for (let i = 0; i < 6; i++) {
      await tickEvalRuns(env);
      await new Promise((r) => setTimeout(r, 400));
      const r = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
      const body = (await r.json()) as any;
      if (body.status === "completed" || body.status === "failed") break;
    }

    const finalRes = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
    const final = (await finalRes.json()) as any;
    expect(final.status).toBe("completed");
    expect(final.completed_count).toBe(3);
    for (const task of final.tasks) {
      expect(task.status).toBe("completed");
      expect(task.trials[0].trajectory_id).toMatch(/^tr-/);
    }
  });

  it("multi-message task sends each message in turn", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const createRes = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "multi", messages: ["msg-A", "msg-B", "msg-C"] }],
      }),
    });
    const { run_id } = (await createRes.json()) as any;

    for (let i = 0; i < 8; i++) {
      await tickEvalRuns(env);
      await new Promise((r) => setTimeout(r, 400));
      const r = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
      const body = (await r.json()) as any;
      if (body.status === "completed" || body.status === "failed") break;
    }

    const finalRes = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
    const final = (await finalRes.json()) as any;
    expect(final.status).toBe("completed");
    expect(final.tasks[0].trials[0].trajectory_id).toMatch(/^tr-/);

    // The trajectory should record exactly 3 user messages (one per spec.messages)
    // Fetch trajectory via session GET
    const sessionId = final.tasks[0].trials[0].session_id;
    const trajRes = await api(`/v1/sessions/${sessionId}/trajectory`, { headers: HEADERS });
    const traj = (await trajRes.json()) as any;
    const userMsgs = traj.events.filter((e: any) => e.type === "user.message");
    expect(userMsgs.length).toBe(3);
  });

  it("removes run from active index on completion", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const createRes = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "x", messages: ["hi"] }],
      }),
    });
    const { run_id } = (await createRes.json()) as any;

    // Active list (status-driven via services.evals.listActive) should
    // contain the new run.
    const services = buildCfServices(env, env.AUTH_DB);
    const activeBefore = await services.evals.listActive();
    expect(activeBefore.some((r: any) => r.id === run_id)).toBe(true);

    // Drive to completion
    for (let i = 0; i < 5; i++) {
      await tickEvalRuns(env);
      await new Promise((r) => setTimeout(r, 400));
      const r = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
      const body = (await r.json()) as any;
      if (body.status === "completed" || body.status === "failed") break;
    }

    // Active list should no longer include the run (status flipped to terminal).
    const activeAfter = await services.evals.listActive();
    expect(activeAfter.some((r: any) => r.id === run_id)).toBe(false);
  });

  it("trials > 1: spawns N independent sessions per task and stores N trajectories", async () => {
    const { agent, environment } = await setupAgentAndEnv();
    const createRes = await api("/v1/evals/runs", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify({
        agent_id: agent.id,
        environment_id: environment.id,
        tasks: [{ id: "trial-task", messages: ["hello"], trials: 3 }],
      }),
    });
    const { run_id } = (await createRes.json()) as any;

    // Initial state: 3 pending trials, no session_ids yet
    let initial = (await (await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS })).json()) as any;
    expect(initial.tasks[0].trials).toHaveLength(3);
    expect(initial.tasks[0].trial_total).toBe(3);
    expect(initial.tasks[0].trials.every((t: any) => t.status === "pending")).toBe(true);

    // Drive to completion
    for (let i = 0; i < 8; i++) {
      await tickEvalRuns(env);
      await new Promise((r) => setTimeout(r, 400));
      const r = await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS });
      const body = (await r.json()) as any;
      if (body.status === "completed" || body.status === "failed") break;
    }

    const final = (await (await api(`/v1/evals/runs/${run_id}`, { headers: HEADERS })).json()) as any;
    expect(final.status).toBe("completed");
    expect(final.tasks[0].status).toBe("completed");
    expect(final.tasks[0].trials).toHaveLength(3);
    expect(final.tasks[0].trial_pass_count).toBe(3);

    // Each trial got its own session and its own trajectory
    const sessionIds = final.tasks[0].trials.map((t: any) => t.session_id);
    const trajectoryIds = final.tasks[0].trials.map((t: any) => t.trajectory_id);
    expect(new Set(sessionIds).size).toBe(3); // all unique
    expect(new Set(trajectoryIds).size).toBe(3); // all unique
    expect(sessionIds.every((s: string) => s.startsWith("sess-"))).toBe(true);
    expect(trajectoryIds.every((t: string) => t.startsWith("tr-"))).toBe(true);
  });
});

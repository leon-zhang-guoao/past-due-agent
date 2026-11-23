import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { OpenMA } from "../../../packages/sdk/src/index.js";
import { AgentService } from "../../../packages/agents-store/src/service.js";
import { InMemoryAgentRepo } from "../../../packages/agents-store/src/test-fakes.js";
import { InMemoryKvStore } from "../../../packages/kv-store/src/adapters/in-memory.js";
import { createInMemoryEvalRunService } from "../../../packages/evals-store/src/test-fakes.js";
import { createInMemoryEnvironmentService } from "../../../packages/environments-store/src/test-fakes.js";
import { buildAgentPackageRoutes } from "../src/routes/agent-packages.js";
import { buildEvalRoutes } from "../../../packages/http-routes/src/evals/index.js";
import type { EvalScanFinding } from "../../../packages/evals-runner/src/evidence.js";

async function fixture(allowed = true) {
  const kv = new InMemoryKvStore();
  const agents = new AgentService({ repo: new InMemoryAgentRepo(), skillCatalog: kv });
  const { service: evals } = createInMemoryEvalRunService();
  const { service: environments } = createInMemoryEnvironmentService();
  const environment = await environments.create({ tenantId: "t", name: "SDK test", config: { type: "cloud" } });
  const app = new Hono();
  app.use("*", async (c, next) => { c.set("tenant_id", "t"); c.set("auth_actor", { type: "api_key", id: "builder-key" }); await next(); });
  let testIdempotencyKey: string | undefined;
  app.route("/v1/agent-packages", buildAgentPackageRoutes({
    kv, agents,
    authorizeAgentCreate: async () => allowed,
    authorizeCallableAgentUse: async () => allowed,
    startRestrictedTestWorkflow: async ({ idempotencyKey }) => {
      testIdempotencyKey = idempotencyKey;
      return { workflow_run_id: "workflow-test" };
    },
  }));
  const findings: EvalScanFinding[] = [];
  app.route("/v1/evals", buildEvalRoutes({
    agents, evals, environments,
    environmentRuntime: { getRuntimeBinding: async () => ({ provider: "fixture", capability_fingerprint: "test", capabilities: {} }) },
    sessionRouter: { interrupt: async () => {} } as never,
    // Evidence persistence adapter; route + EvalRunService perform real validation/projection.
    evidence: {
      project: async () => {},
      deleteRun: async () => {},
      appendScanFinding: async input => { const finding = { ...input, id: `finding-${findings.length}`, created_at: new Date().toISOString() }; findings.push(finding); return finding; },
      listScanFindings: async ({ run_id, tenant_id }) => findings.filter(f => f.run_id === run_id && f.tenant_id === tenant_id),
    } as never,
    memory: { deleteStore: async () => {} } as never,
  }));
  const oma = new OpenMA({ apiKey: "fixture", baseUrl: "https://oma.test", fetch: (url, init) => app.request(String(url), init) });
  const manifest = { name: "sdk", display_name: "SDK package", agents: [{ key: "main", name: "Main", model: "m", system: "Help" }] };
  return { oma, agents, environment, manifest, testKey: () => testIdempotencyKey };
}

describe("OMA SDK Package and Evaluation HTTP contracts", () => {
  it("resumes immutable package revisions, publishes idempotently, and starts an asynchronous restricted test", async () => {
    const { oma, manifest, environment, testKey } = await fixture();
    const draft = await oma.agentPackages.create(manifest);
    expect(draft.created_by).toEqual({ type: "api_key", id: "builder-key" });
    expect((await oma.agentPackages.list()).data[0].id).toBe(draft.id);
    expect((await oma.agentPackages.retrieve(draft.id)).revision).toBe(1);
    await expect(oma.agentPackages.startTest(draft.id, { environment_id: environment.id, prompt: "Test" })).rejects.toMatchObject({ status: 409 });
    const updated = await oma.agentPackages.update(draft.id, { ...manifest, display_name: "Second revision" });
    expect(updated.revision).toBe(2);
    expect((await oma.agentPackages.retrieveRevision(draft.id, 1)).display_name).toBe("SDK package");
    expect(await oma.agentPackages.validate(draft.id)).toEqual({ valid: true, issues: [] });
    const published = await oma.agentPackages.publish(draft.id);
    expect(published).toMatchObject({ package_id: draft.id, revision: 2, status: "published" });
    expect(await oma.agentPackages.publish(draft.id)).toEqual(published);
    expect(await oma.agentPackages.startTest(draft.id, { environment_id: environment.id, prompt: "Test" }, { idempotencyKey: "test-once" })).toEqual({ package_id: draft.id, restricted: true, workflow_run_id: "workflow-test" });
    expect(testKey()).toBe("test-once");
    await expect(oma.agentPackages.startTest(draft.id, { environment_id: environment.id, prompt: "" })).rejects.toMatchObject({ status: 400 });
    await expect(oma.agentPackages.retrieveRevision(draft.id, 0)).rejects.toMatchObject({ status: 400 });
    await expect(oma.agentPackages.retrieve("missing")).rejects.toMatchObject({ status: 404 });
    await expect(oma.agentPackages.create({ ...manifest, credential_requirements: [{ key: "x", description: "x", required_scopes: [], ...{ api_key: "forbidden" } }] })).rejects.toMatchObject({ status: 422 });
  });

  it("publishes and edits a coordinator with a fixed existing callable Agent version", async () => {
    const { oma, agents, manifest } = await fixture();
    const child = await agents.create({ tenantId: "t", input: { name: "Reviewer", model: "m", system: "Review v1." } });
    await agents.update({ tenantId: "t", agentId: child.id, input: { system: "Review v2." } });
    const callable = {
      agent_id: child.id,
      version: 1,
      role: "Independent reviewer",
      trigger: "When analysis is ready",
      input: "Send the proposed conclusion only",
      expected_output: "Evidence and open questions",
      on_failure: "Label the conclusion unreviewed",
    };
    const input = {
      ...manifest,
      agents: [{ ...manifest.agents[0], callable_agent_versions: [callable] }],
    };

    const draft = await oma.agentPackages.create(input);
    expect(draft.agents[0].callable_agent_versions).toEqual([callable]);
    expect(await oma.agentPackages.validate(draft.id)).toEqual({ valid: true, issues: [] });
    const coordinator = (await oma.agentPackages.publish(draft.id)).agents[0];
    expect(await agents.get({ tenantId: "t", agentId: coordinator.agent_id })).toMatchObject({
      version: 1,
      callable_agents: [{ type: "agent", id: child.id, version: 1 }],
    });

    const edit = await oma.agentPackages.create({
      ...input,
      agents: [{
        ...input.agents[0],
        callable_agent_versions: [{ ...callable, version: 2 }],
        update_target: { agent_id: coordinator.agent_id, base_version: coordinator.version },
      }],
    });
    expect((await oma.agentPackages.publish(edit.id)).agents[0]).toMatchObject({ agent_id: coordinator.agent_id, version: 2 });
    expect(await agents.get({ tenantId: "t", agentId: coordinator.agent_id })).toMatchObject({
      callable_agents: [{ type: "agent", id: child.id, version: 2 }],
    });
  });

  it("preserves public Package publication permission failures", async () => {
    const { oma, manifest } = await fixture(false);
    const draft = await oma.agentPackages.create(manifest);
    await expect(oma.agentPackages.publish(draft.id)).rejects.toMatchObject({ status: 403 });
  });

  it("launches diagnostics from reviewed context, reads detail/report, and retains evidence on terminate", async () => {
    const { oma, agents, environment } = await fixture();
    const agent = await agents.create({ tenantId: "t", input: { name: "Evaluate", model: "m" } });
    const context = await oma.evals.launchContext({ agent_id: agent.id, environment_id: environment.id });
    expect(context.target.agent_version).toBe(1);
    expect(context.preflight.status).toBe("diagnostic_only");
    const run = await oma.evals.launch({ agent_id: agent.id, environment_id: environment.id, plan_id: "quick_check", deployment_digest: context.target.deployment.deployment_digest });
    expect(run.task_count).toBeGreaterThan(0);
    const detail = await oma.evals.retrieve(run.run_id);
    expect(detail.target_snapshot?.deployment_digest).toBe(context.target.deployment.deployment_digest);
    expect(detail.tasks[0].spec.messages.length).toBeGreaterThan(0);
    const list = await oma.evals.list({ agent_id: agent.id, environment_id: environment.id, status: "pending" });
    expect(list.data[0].id).toBe(run.run_id);
    expect(list.data[0].tasks[0]).not.toHaveProperty("spec");
    expect((await oma.evals.report({ run_ids: [run.run_id] })).runs[0].run_id).toBe(run.run_id);
    expect((await oma.evals.terminate(run.run_id)).type).toBe("eval_run_terminated");
    expect((await oma.evals.terminate(run.run_id)).type).toBe("eval_run_already_terminal");
    expect((await oma.evals.retrieve(run.run_id)).assurance_report).toBeDefined();
    expect(await oma.evals.cleanup(run.run_id)).toEqual({ deleted_memory_stores: 0, retained_memory_stores: 0, deleted_files: 0, retained_files: 0 });
    await expect(oma.evals.launch({ agent_id: agent.id, environment_id: environment.id, plan_id: "quick_check", deployment_digest: "stale" })).rejects.toMatchObject({ status: 409 });
    await expect(oma.evals.report({ run_ids: ["missing"] })).rejects.toMatchObject({ status: 404 });
    expect(await oma.evals.delete(run.run_id, { delete_sessions: false })).toMatchObject({ type: "eval_run_deleted", deleted_sessions: 0 });
  });

  it("creates task-based Runs, scans/rescores, reviews terminal results, and preserves invalid-input errors", async () => {
    const { oma, agents, environment } = await fixture();
    const agent = await agents.create({ tenantId: "t", input: { name: "Evaluate", model: "m" } });
    const run = await oma.evals.create({ agent_id: agent.id, environment_id: environment.id, tasks: [{ id: "one", messages: ["Hello"], tags: ["sdk"] }] });
    await expect(oma.evals.create({ agent_id: agent.id, environment_id: environment.id, tasks: [] })).rejects.toMatchObject({ status: 400 });
    await expect(oma.evals.create({ agent_id: "missing", environment_id: environment.id, tasks: [{ id: "one", messages: ["Hi"] }] })).rejects.toMatchObject({ status: 404 });
    const scan = await oma.evals.scan(run.run_id, { scanner: { id: "human", version: "1", config_digest: "fixture" }, category: "other", severity: "info", explanation: "Reviewed", evidence_refs: [] });
    expect(scan.finding.scanner.id).toBe("human");
    expect((await oma.evals.listScanFindings(run.run_id)).data).toHaveLength(1);
    expect((await oma.evals.rescore(run.run_id)).assurance_report).toBeDefined();
    await oma.evals.terminate(run.run_id);
    expect(await oma.evals.review(run.run_id, { decision: "inconclusive", comment: "No execution in adapter contract test", reviewed_by: "tester" })).toMatchObject({ accepted: true, manual_override: true, status: "failed" });
    await expect(oma.evals.review(run.run_id, { decision: "passed", reviewed_by: "tester" })).rejects.toMatchObject({ status: 501 });
  });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { OpenMA, OpenMAError } from "../dist/index.js";

function capture() {
  const requests = [];
  const oma = new OpenMA({ apiKey: "test", fetch: async (url, init) => {
    requests.push({ url, ...init });
    return new Response(JSON.stringify({ id: "created" }), { headers: { "content-type": "application/json" } });
  } });
  return { oma, requests };
}

test("JSON create methods preserve optional visibility and omit unspecified defaults", async () => {
  const { oma, requests } = capture();
  for (const visibility of [undefined, "private", "workspace"]) {
    await oma.agents.create({ name: "Agent", model: "test", system: "test", visibility });
    await oma.memoryStores.create({ name: "Memory", visibility });
    for (const request of requests.slice(-2)) {
      const body = JSON.parse(request.body);
      assert.equal(body.visibility, visibility);
      assert.equal(Object.hasOwn(body, "visibility"), visibility !== undefined);
    }
  }
  await oma.sessions.create({ agent: "a1", environment_id: "e1" });
  assert.equal(Object.hasOwn(JSON.parse(requests.at(-1).body), "visibility"), false);
  await oma.sessions.create({ agent: "a1", environment_id: "e1", visibility: "private" });
  assert.equal(JSON.parse(requests.at(-1).body).visibility, "private");
});

test("multipart file and skill creation preserve bytes, names, and optional visibility", async () => {
  const { oma, requests } = capture();
  for (const visibility of [undefined, "private", "workspace"]) {
    await oma.files.create({ file: new Blob(["file bytes"]), filename: "notes.txt", downloadable: false, visibility });
    await oma.skills.create({ file: new Blob(["zip bytes"]), filename: "skill.zip", display_title: "Test skill", visibility });
    const [file, skill] = requests.slice(-2);
    assert.ok(file.url.endsWith("/v1/files"));
    assert.ok(skill.url.endsWith("/v1/skills/upload"));
    assert.equal(await file.body.get("file").text(), "file bytes");
    assert.equal(file.body.get("file").name, "notes.txt");
    assert.equal(file.body.get("downloadable"), "false");
    assert.equal(await skill.body.get("file").text(), "zip bytes");
    assert.equal(skill.body.get("file").name, "skill.zip");
    assert.equal(skill.body.get("display_title"), "Test skill");
    for (const request of [file, skill]) {
      assert.equal(request.body.get("visibility"), visibility ?? null);
      assert.equal(new Headers(request.headers).has("content-type"), false);
      assert.equal(new Headers(request.headers).get("x-api-key"), "test");
    }
  }
});

test("unsupported session visibility returned by the server remains an SDK error", async () => {
  const oma = new OpenMA({ apiKey: "test", fetch: async () => new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "Sessions must be private" } }), { status: 400 }) });
  await assert.rejects(oma.sessions.create({ agent: "a1", environment_id: "e1", visibility: "workspace" }), OpenMAError);
});

test("sessions expose typed lifecycle and mutable resource operations", async () => {
  const { oma, requests } = capture();

  await oma.sessions.update("sesn_1", { title: "Renamed", metadata: { source: "sdk" } });
  await oma.sessions.resources.add("sesn_1", {
    type: "memory_store",
    memory_store_id: "memstore_1",
    access: "read_only",
    instructions: "Reference notes only.",
  });
  await oma.sessions.resources.list("sesn_1");
  await oma.sessions.resources.retrieve("sesn_1", "sesrsc_1");
  await oma.sessions.resources.update("sesn_1", "sesrsc_1", {
    type: "memory_store",
    id: "sesrsc_1",
    memory_store_id: "memstore_1",
    access: "read_write",
  });
  await oma.sessions.resources.delete("sesn_1", "sesrsc_1");

  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["POST", "/v1/sessions/sesn_1"],
      ["POST", "/v1/sessions/sesn_1/resources"],
      ["GET", "/v1/sessions/sesn_1/resources"],
      ["GET", "/v1/sessions/sesn_1/resources/sesrsc_1"],
      ["POST", "/v1/sessions/sesn_1/resources/sesrsc_1"],
      ["DELETE", "/v1/sessions/sesn_1/resources/sesrsc_1"],
    ],
  );
  assert.deepEqual(JSON.parse(requests[0].body), { title: "Renamed", metadata: { source: "sdk" } });
  assert.deepEqual(JSON.parse(requests[1].body), {
    type: "memory_store",
    memory_store_id: "memstore_1",
    access: "read_only",
    instructions: "Reference notes only.",
  });
});

test("SDK exposes the full lifecycle for core application resources", async () => {
  const { oma, requests } = capture();

  await oma.agents.archive("agent_1");
  await oma.agents.listVersions("agent_1");
  await oma.agents.retrieveVersion("agent_1", 2);
  await oma.environments.update("env_1", { description: "updated" });
  await oma.environments.archive("env_1");
  await oma.apps.update("app_1", { name: "Renamed" });
  await oma.apps.overview("app_1");
  await oma.apps.unattributedSessions();
  await oma.files.list({ scope: "workspace", limit: 5 });
  await oma.files.retrieve("file_1");
  await oma.files.delete("file_1");
  await oma.webhookSubscriptions.listDeliveries("wh_1");
  await oma.webhookSubscriptions.retryDelivery("wh_1", "delivery_1");
  await oma.sessions.threads.list("sess_1");
  await oma.sessions.threads.retrieve("sess_1", "sthr_1");
  await oma.sessions.threads.archive("sess_1", "sthr_1");
  await oma.sessions.threads.events("sess_1", "sthr_1", { after_seq: 4, limit: 10 });

  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["POST", "/v1/agents/agent_1/archive"],
      ["GET", "/v1/agents/agent_1/versions"],
      ["GET", "/v1/agents/agent_1/versions/2"],
      ["PUT", "/v1/environments/env_1"],
      ["POST", "/v1/environments/env_1/archive"],
      ["PATCH", "/v1/apps/app_1"],
      ["GET", "/v1/apps/app_1/overview"],
      ["GET", "/v1/apps/unattributed/sessions"],
      ["GET", "/v1/files"],
      ["GET", "/v1/files/file_1"],
      ["DELETE", "/v1/files/file_1"],
      ["GET", "/v1/webhook_subscriptions/wh_1/deliveries"],
      ["POST", "/v1/webhook_subscriptions/wh_1/deliveries/delivery_1/retry"],
      ["GET", "/v1/sessions/sess_1/threads"],
      ["GET", "/v1/sessions/sess_1/threads/sthr_1"],
      ["POST", "/v1/sessions/sess_1/threads/sthr_1/archive"],
      ["GET", "/v1/sessions/sess_1/threads/sthr_1/events"],
    ],
  );
  assert.deepEqual(JSON.parse(requests[3].body), { description: "updated" });
  assert.deepEqual(JSON.parse(requests[5].body), { name: "Renamed" });
  const filesUrl = new URL(requests[8].url);
  assert.equal(filesUrl.searchParams.get("scope"), "workspace");
  assert.equal(filesUrl.searchParams.get("limit"), "5");
});

test("skills and memory stores expose their published management APIs", async () => {
  const { oma, requests } = capture();

  await oma.memoryStores.update("memstore_1", { description: null });
  await oma.memoryStores.list({ status: "archived", created_after: "2026-01-01T00:00:00Z" });
  await oma.memoryStores.memoryVersions.list("memstore_1", { memory_id: "mem_1", limit: 20 });
  await oma.skills.createFromFiles({
    name: "research",
    files: [{ filename: "SKILL.md", content: "# Research" }],
  });
  await oma.skills.list({ source: "custom" });
  await oma.skills.retrieve("skill_1");
  await oma.skills.listVersions("skill_1");
  await oma.skills.retrieveVersion("skill_1", "2");
  await oma.skills.createVersion("skill_1", {
    files: [{ filename: "SKILL.md", content: "# Updated" }],
  });
  await oma.skills.createVersionFromZip("skill_1", { file: new Blob(["zip"]), filename: "skill.zip" });
  await oma.skills.downloadVersion("skill_1", "2");
  await oma.skills.delete("skill_1");

  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["PATCH", "/v1/memory_stores/memstore_1"],
      ["GET", "/v1/memory_stores"],
      ["GET", "/v1/memory_stores/memstore_1/memory_versions"],
      ["POST", "/v1/skills"],
      ["GET", "/v1/skills"],
      ["GET", "/v1/skills/skill_1"],
      ["GET", "/v1/skills/skill_1/versions"],
      ["GET", "/v1/skills/skill_1/versions/2"],
      ["POST", "/v1/skills/skill_1/versions"],
      ["POST", "/v1/skills/skill_1/versions/upload"],
      ["GET", "/v1/skills/skill_1/versions/2/download"],
      ["DELETE", "/v1/skills/skill_1"],
    ],
  );
  assert.deepEqual(JSON.parse(requests[0].body), { description: null });
  assert.deepEqual(JSON.parse(requests[3].body), {
    name: "research",
    files: [{ filename: "SKILL.md", content: "# Research" }],
  });
  assert.equal(await requests[9].body.get("file").text(), "zip");
});

test("OMA-native vault and analytics APIs are first-class SDK resources", async () => {
  const { oma, requests } = capture();

  await oma.vaults.create({ name: "production" });
  await oma.vaults.list({ status: "active", session_attachable: true });
  await oma.vaults.retrieve("vault_1");
  await oma.vaults.update("vault_1", { name: "renamed" });
  await oma.vaults.archive("vault_1");
  await oma.vaults.credentials.list("vault_1");
  await oma.vaults.credentials.retrieve("vault_1", "cred_1");
  await oma.vaults.credentials.validateMcpOAuth("vault_1", "cred_1");
  await oma.vaults.credentials.archive("vault_1", "cred_1");
  await oma.vaults.credentials.delete("vault_1", "cred_1");
  await oma.vaults.delete("vault_1");
  await oma.analytics.usageReport({ group_by: ["model", "app_id"] });
  await oma.analytics.costReport({ api_key_ids: ["key_1", "key_2"] });
  await oma.analytics.resourceUsage("7d");
  await oma.analytics.agentUsage();
  await oma.analytics.sessionExamples("30d");

  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["POST", "/v1/vaults"], ["GET", "/v1/vaults"], ["GET", "/v1/vaults/vault_1"],
      ["PUT", "/v1/vaults/vault_1"], ["POST", "/v1/vaults/vault_1/archive"],
      ["GET", "/v1/vaults/vault_1/credentials"], ["GET", "/v1/vaults/vault_1/credentials/cred_1"],
      ["POST", "/v1/vaults/vault_1/credentials/cred_1/mcp_oauth_validate"],
      ["POST", "/v1/vaults/vault_1/credentials/cred_1/archive"],
      ["DELETE", "/v1/vaults/vault_1/credentials/cred_1"], ["DELETE", "/v1/vaults/vault_1"],
      ["GET", "/v1/oma/analytics/usage_report"], ["GET", "/v1/oma/analytics/cost_report"], ["GET", "/v1/oma/analytics/resource_usage"], ["GET", "/v1/oma/analytics/agent_usage"], ["GET", "/v1/oma/analytics/session_examples"],
    ],
  );
  assert.deepEqual(JSON.parse(requests[0].body), { name: "production" });
  assert.equal(new URL(requests[11].url).searchParams.get("group_by"), "model,app_id");
  assert.equal(new URL(requests[12].url).searchParams.get("api_key_ids"), "key_1,key_2");
  assert.equal(new URL(requests[13].url).searchParams.get("window"), "7d");
});

test("model-card and API-key management are exposed without Anthropic escape hatches", async () => {
  const { oma, requests } = capture();
  await oma.modelCards.probe({ provider: "openai", model: "gpt", api_key: "secret" });
  await oma.modelCards.create({ provider: "openai", model: "gpt", api_key: "secret", model_id: "gpt-prod" });
  await oma.modelCards.list({ limit: 10, offset: 5 });
  await oma.modelCards.retrieve("mc_1");
  await oma.modelCards.update("mc_1", { is_default: true });
  await oma.modelCards.probeStored("mc_1", { model: "gpt-next" });
  await oma.modelCards.delete("mc_1");
  await oma.apiKeys.create({ name: "CI", role: "operator" });
  await oma.apiKeys.list();
  await oma.apiKeys.updateRole("ak_1", "admin");
  await oma.apiKeys.delete("ak_1");
  assert.deepEqual(
    requests.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["POST", "/v1/model_cards/probe"], ["POST", "/v1/model_cards"], ["GET", "/v1/model_cards"],
      ["GET", "/v1/model_cards/mc_1"], ["POST", "/v1/model_cards/mc_1"],
      ["POST", "/v1/model_cards/mc_1/probe"], ["DELETE", "/v1/model_cards/mc_1"],
      ["POST", "/v1/api_keys"], ["GET", "/v1/api_keys"], ["PATCH", "/v1/api_keys/ak_1"],
      ["DELETE", "/v1/api_keys/ak_1"],
    ],
  );
  assert.deepEqual(JSON.parse(requests[7].body), { name: "CI", role: "operator" });
});

test("evaluation plans use canonical generated DTOs through a typed SDK surface", async () => {
  const { oma, requests } = capture();
  await oma.evaluationPlans.list({ include_archived: true });
  await oma.evaluationPlans.create({ name: "Release gate", scope: "platform_conformance" });
  await oma.evaluationPlans.retrieve("plan_1");
  await oma.evaluationPlans.createRevision("plan_1", { expected_revision: 1, cases: [] });
  await oma.evaluationPlans.publishRevision("plan_1", 2);
  await oma.evaluationPlans.validateRevision("plan_1", 2);
  await oma.evaluationPlans.archive("plan_1");
  assert.deepEqual(requests.map((r) => [r.method, new URL(r.url).pathname]), [
    ["GET", "/v1/evaluation-plans"], ["POST", "/v1/evaluation-plans"],
    ["GET", "/v1/evaluation-plans/plan_1"], ["POST", "/v1/evaluation-plans/plan_1/revisions"],
    ["POST", "/v1/evaluation-plans/plan_1/revisions/2/publish"],
    ["GET", "/v1/evaluation-plans/plan_1/revisions/2/validate"], ["POST", "/v1/evaluation-plans/plan_1/archive"],
  ]);
});

test("schedules and workflows expose user-facing lifecycle APIs only", async () => {
  const { oma, requests } = capture();
  const schedule = { name: "Daily", agent_id: "agent_1", agent_version: 1, initial_message: "Run", cron: { expression: "0 9 * * *", timezone: "UTC" } };
  await oma.agentSchedules.create(schedule);
  await oma.agentSchedules.run("sch_1");
  await oma.agentSchedules.pause("sch_1");
  await oma.agentSchedules.deliveries("sch_1");
  await oma.workflowRuns.create({ input: { goal: "Prepare release" } }, { idempotencyKey: "idem_1" });
  await oma.workflowRuns.approve("wf_1", { decision: "approved" });
  await oma.workflowRuns.cancel("wf_1", { reason: "No longer needed" });
  assert.deepEqual(requests.map((r) => [r.method, new URL(r.url).pathname]), [
    ["POST", "/v1/agent-schedules"], ["POST", "/v1/agent-schedules/sch_1/run"],
    ["POST", "/v1/agent-schedules/sch_1/pause"], ["GET", "/v1/agent-schedules/sch_1/deliveries"],
    ["POST", "/v1/workflow-runs"], ["POST", "/v1/workflow-runs/wf_1/signals/approval"], ["POST", "/v1/workflow-runs/wf_1/cancel"],
  ]);
  assert.equal(new Headers(requests[4].headers).get("idempotency-key"), "idem_1");
});

test("raw is a supported escape hatch for stable OMA endpoints", async () => {
  const { oma, requests } = capture();
  await oma.raw("GET", "/v1/oma/cost_report");
  assert.equal(requests[0].method, "GET");
  assert.equal(new URL(requests[0].url).pathname, "/v1/oma/cost_report");
});

import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { OmaApiBuilderPackageStore } from "../../builder-mcp/src/service.js";
import { OpenMA } from "../../../packages/sdk/src/index.js";
import { NodeSessionArtifactStore } from "../src/lib/node-session-artifacts.js";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback address");
  return `http://127.0.0.1:${address.port}`;
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

it("runs text Builder with the Org model and manages document analysis per Workspace", async () => {
  const discussionPrompts: string[] = [];
  const candidateModelRequests: string[] = [];
  const suggestionRequests: string[] = [];
  let failCandidateModel = true;
  let recommendedAgentIds: string[] = [];
  const handoff = {
    role: "Review the draft", trigger: "A weekly summary is available", input: "The sample summary",
    expected_output: "Evidence gaps", on_failure: "Mark the draft unreviewed",
  };
  const modelRequests: Array<{ model: string; tools?: Array<{ function: { name: string } }> }> = [];
  const gateway = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    if (body.stream) modelRequests.push(body);
    if (!body.stream && (raw.includes("Explain the selected reply") || raw.includes("Explain the selected Artifact"))) discussionPrompts.push(raw);
    const candidateTrial = raw.includes("Retest the revised instructions");
    if (candidateTrial) {
      candidateModelRequests.push(raw);
      if (failCandidateModel) {
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "Fixture provider unavailable" } }));
        return;
      }
    }
    const suggestion = raw.includes("Propose an improvement to an Agent");
    if (suggestion) suggestionRequests.push(raw);
    const content = candidateTrial ? "Revised answer with source attribution." : suggestion ? JSON.stringify({
      attribution: "Reply #3 omits source attribution.",
      evidence_gaps: "No selected trace.",
      system: "Always cite the source.",
      retest_prompt: "Summarize a sourced report.",
      retest_criteria: "Name the source.",
      requires_runtime: false,
    }) : JSON.stringify({
      name: "Work summary",
      business_goal: "Summarize work",
      reply: "I can help summarize work.",
      summary: {
        business_goal: "Summarize work",
        agent_recommendations: recommendedAgentIds.map((agent_id) => ({
          agent_id, reason: "Summarizes weekly work", gaps: ["Confirm the reporting period"],
          conditions_to_confirm: ["Can access the reporting data"], handoff,
        })),
      },
    });
    const completion = { id: "fixture", created: 1, model: body.model };
    if (!body.stream) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ...completion, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }] }));
      return;
    }
    const chunks = [
      { ...completion, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] },
      { ...completion, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ];
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n");
  });

  const modelUrl = await listen(gateway);
  const portProbe = createServer();
  const origin = await listen(portProbe);
  await close(portProbe);
  const directory = await mkdtemp(join(tmpdir(), "oma-builder-runtime-"));
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const email = "builder-fixture@example.com";
  const server = spawn(process.execPath, [
    "--import", "./apps/main-node/node_modules/tsx/dist/loader.mjs", "./apps/main-node/src/index.ts",
  ], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      PORT: new URL(origin).port,
      HOST: "127.0.0.1",
      PUBLIC_BASE_URL: origin,
      NODE_ENV: "test",
      BETTER_AUTH_SECRET: "isolated-test-secret-of-sufficient-length",
      OMA_SUPER_ADMIN_EMAILS: email,
      OMA_EXECUTION_MODE: "external",
      SANDBOX_PROVIDER: "opensandbox",
      OMA_ASK_OMA_RESPONSE_WAIT_MS: "15000",
      DATABASE_PATH: join(directory, "oma.db"),
      AUTH_DATABASE_PATH: join(directory, "auth.db"),
      SANDBOX_WORKDIR: join(directory, "sandboxes"),
      MEMORY_BLOB_DIR: join(directory, "memory"),
      FILES_BLOB_DIR: join(directory, "files"),
      SESSION_OUTPUTS_DIR: join(directory, "outputs"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise<void>((resolve) => server.once("close", () => resolve()));
  let logs = "";
  server.stdout.on("data", (chunk) => { logs += chunk; });
  server.stderr.on("data", (chunk) => { logs += chunk; });
  let cookie = "";
  async function request(path: string, method: string, body?: unknown, workspace?: string, headers?: Record<string, string>) {
    const multipart = body instanceof FormData;
    const response = await fetch(origin + path, {
      method,
      body: multipart ? body : JSON.stringify(body),
      headers: {
        origin,
        ...(multipart ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
        ...(workspace ? { "x-active-tenant": workspace } : {}),
        ...headers,
      },
    });
    if (path.startsWith("/auth/")) {
      cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    }
    return { status: response.status, payload: await response.json() };
  }

  try {
    await expect.poll(async () => {
      if (server.exitCode !== null) throw new Error(logs);
      return fetch(origin + "/health").then((result) => result.ok).catch(() => false);
    }, { timeout: 15_000 }).toBe(true);

    const signup = await request("/auth/sign-up/email", "POST", {
      email, name: "Builder Fixture", password: "Local-fixture-password!",
    });
    expect(signup.status).toBe(200);
    const home = (await request("/v1/me", "GET")).payload.tenant.id;
    async function setOrgDefault(modelId: string, model: string) {
      const card = await request("/v1/model_cards", "POST", {
        model_id: modelId, model, provider: "oai-compatible", api_key: "fixture-key", base_url: modelUrl + "/v1",
      }, home);
      expect(card.status).toBe(201);
      const defaults = await request("/v1/oma/org/defaults", "PUT", {
        default_model: { type: "model_card", tenant_id: home, card_id: card.payload.id, model_id: modelId },
      }, home);
      expect(defaults.status).toBe(200);
    }
    await setOrgDefault("org-card", "org-wire-model");
    const workspace = await request("/v1/tenants", "POST", { name: "Fresh workspace" });
    expect(workspace.status).toBe(201);

    const endpoint = "/v1/ask_oma/builder/conversations";
    const workspaceId = workspace.payload.id;
    const createEnvironment = (tenantId: string) => request("/v1/environments", "POST", {
      name: "Documents", config: { type: "isolated_sandbox", kind: "self_hosted" },
    }, tenantId);
    const homeEnvironment = await createEnvironment(home);
    const localEnvironment = await createEnvironment(workspaceId);
    expect(homeEnvironment.status).toBe(201);
    expect(localEnvironment.status).toBe(201);
    const admin = await request("/v1/api_keys", "POST", { name: "Admin fixture", role: "admin" }, workspaceId);
    const member = await request("/v1/api_keys", "POST", { name: "Member fixture", role: "member" }, workspaceId);
    expect(admin.status).toBe(201);
    expect(member.status).toBe(201);
    const oma = new OpenMA({ baseUrl: origin, apiKey: admin.payload.key });
    const memberOma = new OpenMA({ baseUrl: origin, apiKey: member.payload.key });
    await expect(memberOma.askOmaSettings.retrieve()).rejects.toMatchObject({ status: 403 });
    await expect(memberOma.askOmaSettings.update({ environment_id: localEnvironment.payload.id })).rejects.toMatchObject({ status: 403 });
    await expect(oma.askOmaSettings.retrieve()).resolves.toMatchObject({
      status: "unconfigured", environment_id: null, environments: [{ id: localEnvironment.payload.id, name: "Documents" }],
    });
    await expect(oma.askOmaSettings.update({ environment_id: homeEnvironment.payload.id })).rejects.toMatchObject({ status: 422 });
    const invalid = await request(endpoint, "POST", { message: " " }, workspaceId);
    expect(invalid.status).toBe(400);
    const start = await request(endpoint, "POST", { message: "Help summarize work" }, workspaceId);
    expect(start).toMatchObject({ status: 201, payload: { reply: "I can help summarize work." } });
    const environments = await request("/v1/environments", "GET", undefined, workspaceId);
    const quickStart = environments.payload.data.find((env: { config: { type: string } }) => env.config.type === "local_subprocess");
    expect(quickStart).toBeDefined();
    await expect(oma.askOmaSettings.update({ environment_id: quickStart.id })).rejects.toMatchObject({ status: 422 });
    const conversation = `${endpoint}/${start.payload.session_id}`;
    const foreign = await request(conversation, "GET", undefined, home);
    expect(foreign.status).toBe(404);

    const attachment = new FormData();
    attachment.append("file", new Blob(["# Requirements"], { type: "text/markdown" }), "requirements.md");
    const uploaded = await request("/v1/files", "POST", attachment, workspaceId);
    expect(uploaded.status).toBe(201);
    const documentTurn = await request(conversation + "/turns", "POST", {
      message: "Review the attached requirements",
      file_ids: [uploaded.payload.id],
    }, workspaceId);
    expect(documentTurn).toMatchObject({
      status: 409,
      payload: { error: expect.stringContaining("Workspace Settings") },
    });
    expect(modelRequests).toHaveLength(1);

    await setOrgDefault("replacement-card", "replacement-wire-model");
    const next = await request(conversation + "/turns", "POST", { message: "Use a short summary" }, workspaceId);
    expect(next).toMatchObject({ status: 200, payload: { session_id: start.payload.session_id, reply: "I can help summarize work." } });
    const draft = await request("/v1/agents/ask_oma/brief", "POST", { request: "Help summarize work" }, workspaceId);
    expect(draft).toMatchObject({ status: 200, payload: { draft: { name: "Work summary" } } });
    expect(modelRequests.map(({ model }) => model)).toEqual(["org-wire-model", "org-wire-model", "replacement-wire-model"]);
    // The harness can supply its own result reader without adding Agent tools.
    expect(modelRequests.every(({ tools }) =>
      (tools ?? []).every((tool) => tool.function.name === "read_tool_result"),
    )).toBe(true);
    await expect(oma.askOmaSettings.update({ environment_id: localEnvironment.payload.id })).resolves.toMatchObject({
      status: "unavailable", source: "workspace", environment_id: localEnvironment.payload.id,
      runtime_issue: "worker_unavailable",
    });
    await expect(oma.askOmaSettings.retrieve()).resolves.toMatchObject({
      status: "unavailable", runtime_issue: "worker_unavailable",
    });
    const configuredDraft = await request("/v1/agents/ask_oma/brief", "POST", {
      request: "Review the attached requirements",
      file_ids: [uploaded.payload.id],
    }, workspaceId);
    expect(configuredDraft).toMatchObject({
      status: 409,
      payload: { code: "ask_oma_extraction_environment_required" },
    });
    const workerKey = await request(`/v1/environments/${localEnvironment.payload.id}/worker_keys`, "POST", {}, workspaceId);
    expect(workerKey.status).toBe(201);
    const poll = await fetch(origin + `/v1/environments/${localEnvironment.payload.id}/work/poll?work_types=sandbox.create,sandbox.exec,sandbox.destroy`, {
      headers: {
        "x-api-key": workerKey.payload.key,
        "anthropic-worker-id": "fixture-worker",
        "oma-worker-name": "fixture-worker",
        "oma-worker-capability-fingerprint": "0123456789abcdef0123456789abcdef",
        "oma-worker-capabilities": Buffer.from(JSON.stringify({ sandbox_provider: "opensandbox" })).toString("base64url"),
      },
    });
    expect(poll.ok).toBe(true);
    await expect(oma.askOmaSettings.retrieve()).resolves.toMatchObject({ status: "ready", runtime_issue: null });
    const evidenceAgent = await oma.agents.create({ name: "Evidence Agent", model: "replacement-card", system: "Keep the baseline prompt private." });
    const evidenceSession = await oma.sessions.create({ agent: { id: evidenceAgent.id }, environment_id: quickStart.id });
    const outputRoot = join(directory, "outputs");
    const outputStore = new NodeSessionArtifactStore(outputRoot);
    const outputScope = {
      tenantId: workspaceId, sessionId: evidenceSession.id, environmentId: quickStart.id,
      generation: 1, sandboxId: "sandbox-evidence", workId: "work-evidence",
    };
    const artifactBytes = Buffer.from("Selected Artifact report content");
    await outputStore.begin({
      ...outputScope, relativePath: "reports/evidence.txt", size: artifactBytes.length,
      sha256: createHash("sha256").update(artifactBytes).digest("hex"),
    });
    await outputStore.append(outputScope, 0, artifactBytes);
    const selectedArtifact = await outputStore.complete(outputScope);
    // A historical external-worker turn. The API reads the real persisted log.
    const db = new DatabaseSync(join(directory, "oma.db"));
    let firstEventOffset: number;
    try {
      db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE");
      const watermark = db.prepare("SELECT MAX(seq) AS seq FROM session_events WHERE session_id = ?").get(evidenceSession.id);
      firstEventOffset = Number(watermark?.seq ?? 0);
      for (const [seq, event] of [
        [1, { type: "user.message", content: [{ type: "text", text: "Original request" }] }],
        [2, { type: "agent.tool_use", name: "private_tool", input: { secret_input: "private payload" } }],
        [3, { type: "agent.message", content: [{ type: "text", text: "Selected reply from an earlier version" }] }],
        [4, { type: "session.status_idle" }],
        [5, { type: "user.message", content: [{ type: "text", text: "Another request" }] }],
        [6, { type: "agent.tool_use", name: "unrelated_tool" }],
        [7, { type: "agent.message", content: [{ type: "text", text: "Unselected second reply " + "x".repeat(8_010) }] }],
        [8, { type: "session.status_idle" }],
      ] as const) {
        db.prepare("INSERT INTO session_events (session_id, seq, type, data, ts) VALUES (?, ?, ?, ?, ?)")
          .run(evidenceSession.id, firstEventOffset + seq, event.type, JSON.stringify(event), Date.now());
      }
      const childEvent = { type: "agent.message", session_thread_id: "sthr_child", content: [{ type: "text", text: "Delegated reply" }] };
      db.prepare("INSERT INTO session_events (session_id, seq, type, data, ts, session_thread_id) VALUES (?, ?, ?, ?, ?, ?)")
        .run(evidenceSession.id, firstEventOffset + 9, childEvent.type, JSON.stringify(childEvent), Date.now(), childEvent.session_thread_id);
      db.prepare(`INSERT INTO session_artifact_deliveries
        (tenant_id, session_id, response_seq, path, artifact_id, declared, generation, sandbox_id)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?)`)
        .run(workspaceId, evidenceSession.id, firstEventOffset + 3, selectedArtifact.relative_path, selectedArtifact.id, 1, outputScope.sandboxId);
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    const visibility = "/v1/oma/access/resources/session/" + evidenceSession.id;
    expect(await request(visibility, "PATCH", { visibility: "workspace" }, workspaceId)).toMatchObject({ status: 200 });
    const source = { session_id: evidenceSession.id, response_seq: firstEventOffset + 3 };
    const childSource = { ...source, response_seq: firstEventOffset + 9 };
    await expect.soft(oma.askOmaBuilder.evidence.preview(childSource)).rejects.toMatchObject({ status: 404 });
    await expect.soft(oma.askOmaBuilder.evidence.submit({ ...childSource, reason: "Improve the delegated reply" })).rejects.toMatchObject({ status: 404 });
    await expect(memberOma.askOmaBuilder.evidence.preview(source)).resolves.toMatchObject({
      response: { text: "Selected reply from an earlier version" }, trajectory: [], artifacts: [], feedback: null,
      agent_version: evidenceAgent.version, environment_id: quickStart.id,
    });
    await expect(oma.askOmaBuilder.evidence.preview(source)).resolves.toMatchObject({
      trajectory: [{ seq: firstEventOffset + 2, text: "private_tool" }],
      artifacts: [{ id: selectedArtifact.id, filename: "evidence.txt", status: "available" }],
    });
    await expect(oma.askOmaBuilder.evidence.preview({ ...source, response_seq: firstEventOffset + 7 })).resolves.toMatchObject({
      artifacts: [], response: { truncated: true },
    });
    await expect(oma.askOmaBuilder.evidence.submit({ ...source, response_seq: firstEventOffset + 7, reason: "Wrong response", artifact_ids: [selectedArtifact.id] }))
      .rejects.toMatchObject({ status: 422 });
    await expect(memberOma.askOmaBuilder.evidence.submit({ ...source, reason: "A forged trace", trace_seqs: [firstEventOffset + 2] })).rejects.toMatchObject({ status: 422 });
    await expect(oma.askOmaBuilder.evidence.submit({ ...source, reason: "Wrong turn", trace_seqs: [firstEventOffset + 6] })).rejects.toMatchObject({ status: 422 });
    await expect(oma.askOmaBuilder.evidence.submit({ ...source, reason: "Wrong Artifact", artifact_ids: ["artifact-" + "1".repeat(64)] })).rejects.toMatchObject({ status: 422 });
    expect(await request("/v1/oma/ask_oma/builder/evidence/preview", "POST", source, home)).toMatchObject({ status: 404 });
    const memberDiscussion = await memberOma.askOmaBuilder.evidence.submit({ ...source, reason: "Please clarify the reply" });
    await expect(memberOma.askOmaBuilder.evidence.claim(memberDiscussion.id)).rejects.toMatchObject({ status: 404 });
    await expect(oma.askOmaBuilder.evidence.list({ agent_id: evidenceAgent.id })).resolves.toMatchObject({ data: [{ id: memberDiscussion.id }] });
    await expect(oma.askOmaBuilder.evidence.claim(memberDiscussion.id)).resolves.toMatchObject({
      claimed_by: { type: "api_key", id: admin.payload.id }, evidence: { trajectory: [], feedback: null },
    });
    await expect(oma.askOmaBuilder.evidence.discuss(memberDiscussion.id, { message: "Explain the selected reply" }))
      .resolves.toMatchObject({ reply: expect.any(String) });
    expect(discussionPrompts).toHaveLength(1);
    expect(discussionPrompts[0]).toContain("Selected reply from an earlier version");
    expect(discussionPrompts[0]).not.toContain("private payload");
    expect(discussionPrompts[0]).not.toContain("Unselected second reply");
    const backupKey = await request("/v1/api_keys", "POST", { name: "Backup maintainer", role: "admin" }, workspaceId);
    expect(backupKey.status).toBe(201);
    const backup = new OpenMA({ baseUrl: origin, apiKey: backupKey.payload.key });
    const recoveryDiscussion = await memberOma.askOmaBuilder.evidence.submit({ ...source, reason: "Recover ownership of this discussion" });
    await backup.askOmaBuilder.evidence.claim(recoveryDiscussion.id);
    await expect(oma.askOmaBuilder.evidence.claim(recoveryDiscussion.id)).rejects.toMatchObject({ status: 409 });
    expect(await request(`/v1/api_keys/${backupKey.payload.id}`, "PATCH", { role: "member" }, workspaceId)).toMatchObject({ status: 200 });
    await expect(backup.askOmaBuilder.evidence.claim(recoveryDiscussion.id)).rejects.toMatchObject({ status: 404 });
    await expect.soft(oma.askOmaBuilder.evidence.retrieve(recoveryDiscussion.id)).resolves.toMatchObject({ can_claim: true });
    await expect.soft(oma.askOmaBuilder.evidence.claim(recoveryDiscussion.id)).resolves.toMatchObject({
      claimed_by: { type: "api_key", id: admin.payload.id }, can_discuss: true,
    });
    const improvedBaseline = await oma.agents.update(evidenceAgent.id, { system: "Current instructions after the original Session." });
    const evidenceApi = oma.askOmaBuilder.evidence;
    await expect(memberOma.askOmaBuilder.evidence.retrieveImprovement(memberDiscussion.id)).rejects.toMatchObject({ status: 404 });
    await expect(evidenceApi.retrieveImprovement(memberDiscussion.id)).resolves.toMatchObject({
      source, original_version: evidenceAgent.version, active_version: improvedBaseline.version,
      original_system: "Keep the baseline prompt private.",
      active_system: "Current instructions after the original Session.",
      changed_fields: ["system"], proposal: null,
    });
    const proposalDraft = {
      expected_active_version: improvedBaseline.version,
      target_version: evidenceAgent.version,
      attribution: "The reply at event 3 omits sources.",
      evidence_gaps: "No trace was shared.",
      system: "Always cite the source when reporting a result.",
      retest_prompt: "Retest the revised instructions with this statement: The dispatch log records one parcel.",
      retest_criteria: "The reply identifies the dispatch log as its source.",
      requires_runtime: false,
    };
    await expect(evidenceApi.suggestImprovement(memberDiscussion.id, {
      expected_active_version: improvedBaseline.version, target_version: evidenceAgent.version,
    })).resolves.toMatchObject({ attribution: "Reply #3 omits source attribution.", system: "Always cite the source." });
    expect(suggestionRequests).toHaveLength(1);
    expect(suggestionRequests[0]).toContain("Selected reply from an earlier version");
    expect(suggestionRequests[0]).toContain("Keep the baseline prompt private.");
    expect(suggestionRequests[0]).not.toContain("Unselected second reply");
    await expect(evidenceApi.createImprovement(memberDiscussion.id, { ...proposalDraft, target_version: improvedBaseline.version + 1 }))
      .rejects.toMatchObject({ status: 422 });
    const improvement = await evidenceApi.createImprovement(memberDiscussion.id, proposalDraft);
    const improvementCandidate = improvement.proposal!;
    expect(improvementCandidate).toMatchObject({ ...proposalDraft, status: "pending", retests: [] });
    await expect(evidenceApi.createImprovement(memberDiscussion.id, { ...proposalDraft, system: "Replace the candidate." }))
      .rejects.toMatchObject({ status: 409 });
    await expect(oma.sessions.create({ agent: { id: improvementCandidate.id }, environment_id: quickStart.id }))
      .rejects.toMatchObject({ status: 403 });
    await expect(evidenceApi.decideImprovement(memberDiscussion.id, improvementCandidate.id, {
      decision: "publish", confirmed: true, retest_id: "1749941d-a99a-4eb7-a3b6-f4fa9d8a89cf",
    })).rejects.toMatchObject({ status: 422 });
    const failed = await evidenceApi.retestImprovement(memberDiscussion.id, improvementCandidate.id);
    expect(failed).toMatchObject({ status: "dependency_failure", reply: null });
    await expect(evidenceApi.decideImprovement(memberDiscussion.id, improvementCandidate.id, {
      decision: "publish", confirmed: true, retest_id: failed.id,
    })).rejects.toMatchObject({ status: 422 });
    failCandidateModel = false;
    const retest = await evidenceApi.retestImprovement(memberDiscussion.id, improvementCandidate.id);
    expect(retest).toMatchObject({ status: "review_required", reply: "Revised answer with source attribution." });
    expect(candidateModelRequests).toHaveLength(2);
    expect(JSON.parse(candidateModelRequests[1]!)).toMatchObject({
      messages: [{ role: "system", content: proposalDraft.system }, { role: "user", content: proposalDraft.retest_prompt }],
    });
    expect(JSON.parse(candidateModelRequests[1]!)).not.toHaveProperty("tools");
    await expect(oma.agents.get(evidenceAgent.id)).resolves.toMatchObject({
      version: improvedBaseline.version, system: improvedBaseline.system,
    });
    const prePromotionSession = await oma.sessions.create({ agent: { id: evidenceAgent.id }, environment_id: quickStart.id });
    expect(prePromotionSession.agent).toMatchObject({ id: evidenceAgent.id, version: improvedBaseline.version });
    const confirm = { decision: "publish", confirmed: true, retest_id: retest.id } as const;
    const promotion = await evidenceApi.decideImprovement(memberDiscussion.id, improvementCandidate.id, confirm);
    expect(promotion).toMatchObject({
      active_version: improvedBaseline.version + 1, active_system: proposalDraft.system,
      original_version: evidenceAgent.version, original_system: evidenceAgent.system,
      proposal: { status: "published", published_version: improvedBaseline.version + 1, accepted_retest_id: retest.id },
    });
    await expect(evidenceApi.decideImprovement(memberDiscussion.id, improvementCandidate.id, confirm)).resolves.toEqual(promotion);
    const postPromotionSession = await oma.sessions.create({ agent: { id: evidenceAgent.id }, environment_id: quickStart.id });
    expect(postPromotionSession.agent).toMatchObject({ id: evidenceAgent.id, version: improvedBaseline.version + 1 });
    await expect(oma.sessions.get(evidenceSession.id)).resolves.toMatchObject({
      agent: { id: evidenceAgent.id, version: evidenceAgent.version },
    });
    await expect(evidenceApi.retestImprovement(memberDiscussion.id, improvementCandidate.id)).rejects.toMatchObject({ status: 409 });
    const detailedDiscussion = await oma.askOmaBuilder.evidence.submit({
      ...source, reason: "Review the collected report", artifact_ids: [selectedArtifact.id], trace_seqs: [firstEventOffset + 2],
    });
    await expect(memberOma.askOmaBuilder.evidence.retrieve(detailedDiscussion.id)).rejects.toMatchObject({ status: 404 });
    await expect(oma.askOmaBuilder.evidence.discuss(detailedDiscussion.id, { message: "Explain the selected Artifact" }))
      .resolves.toMatchObject({ limitations: expect.arrayContaining([expect.stringContaining("Trajectory excerpts")]) });
    expect(discussionPrompts.at(-1)).toContain("Selected Artifact report content");
    await evidenceApi.claim(detailedDiscussion.id);
    const artifactSuggestionTarget = { expected_active_version: promotion.active_version, target_version: evidenceAgent.version };
    await evidenceApi.suggestImprovement(detailedDiscussion.id, artifactSuggestionTarget);
    expect.soft(suggestionRequests.at(-1)).toContain("Selected Artifact report content");
    const incomplete = (await evidenceApi.createImprovement(detailedDiscussion.id, {
      ...proposalDraft, expected_active_version: promotion.active_version,
      system: "Use the Artifact to verify report content.", requires_runtime: true,
    })).proposal!;
    const incompleteRetest = await evidenceApi.retestImprovement(detailedDiscussion.id, incomplete.id);
    expect(incompleteRetest).toMatchObject({ status: "incomplete", reply: null });
    await expect(evidenceApi.decideImprovement(detailedDiscussion.id, incomplete.id, {
      decision: "publish", confirmed: true, retest_id: incompleteRetest.id,
    })).rejects.toMatchObject({ status: 422 });
    await expect(evidenceApi.decideImprovement(detailedDiscussion.id, incomplete.id, { decision: "reject" }))
      .resolves.toMatchObject({ active_version: promotion.active_version, proposal: { status: "rejected" } });
    await rm(join(outputRoot, workspaceId, evidenceSession.id, ".artifacts", selectedArtifact.id + ".bin"));
    await expect(evidenceApi.retrieveImprovement(detailedDiscussion.id)).resolves.toMatchObject({
      proposal: null, proposal_evidence_changed: true,
    });

    await expect(oma.askOmaBuilder.evidence.retrieve(detailedDiscussion.id)).resolves.toMatchObject({
      evidence: { artifacts: [{ id: selectedArtifact.id, status: "unavailable", filename: null }] },
    });
    await expect(oma.askOmaBuilder.evidence.discuss(detailedDiscussion.id, { message: "Explain the selected Artifact after deletion" }))
      .resolves.toMatchObject({ limitations: expect.arrayContaining([expect.stringContaining("only be discussed by reference")]) });
    expect(discussionPrompts.at(-1)).not.toContain("Selected Artifact report content");
    await evidenceApi.suggestImprovement(detailedDiscussion.id, artifactSuggestionTarget);
    expect.soft(suggestionRequests.at(-1)).toContain("only be discussed by reference");
    expect(suggestionRequests.at(-1)).not.toContain("Selected Artifact report content");
    const staleDiscussion = await evidenceApi.submit({ ...source, reason: "Test a concurrent Agent edit." });
    await evidenceApi.claim(staleDiscussion.id);
    const staleCandidate = (await evidenceApi.createImprovement(staleDiscussion.id, {
      ...proposalDraft, expected_active_version: promotion.active_version, system: "Cite the parcel ledger.",
    })).proposal!;
    const staleRetest = await evidenceApi.retestImprovement(staleDiscussion.id, staleCandidate.id);
    expect(staleRetest.status).toBe("review_required");
    const concurrent = await oma.agents.update(evidenceAgent.id, { system: "A maintainer published an unrelated edit." });
    await expect(evidenceApi.decideImprovement(staleDiscussion.id, staleCandidate.id, {
      decision: "publish", confirmed: true, retest_id: staleRetest.id,
    })).rejects.toMatchObject({ status: 409 });
    await expect(oma.agents.get(evidenceAgent.id)).resolves.toMatchObject({ version: concurrent.version, system: concurrent.system });
    expect(await request(visibility, "PATCH", { visibility: "private" }, workspaceId)).toMatchObject({ status: 200 });
    await expect(evidenceApi.retrieveImprovement(memberDiscussion.id)).rejects.toMatchObject({ status: 404 });
    await expect(memberOma.askOmaBuilder.evidence.retrieve(memberDiscussion.id)).resolves.toMatchObject({ evidence: null });
    await expect(oma.askOmaBuilder.evidence.retrieve(memberDiscussion.id)).resolves.toMatchObject({ evidence: null });
    await expect(oma.askOmaBuilder.evidence.discuss(memberDiscussion.id, { message: "Explain the selected reply" }))
      .rejects.toMatchObject({ status: 404 });
    await expect(memberOma.askOmaBuilder.evidence.discuss(memberDiscussion.id, { message: "Explain the selected reply" }))
      .rejects.toMatchObject({ status: 404 });
    expect(discussionPrompts).toHaveLength(3);
    const readInput = { question: "Explain this document", intent: "explain", file_ids: [uploaded.payload.id] };
    const readHeaders = { "idempotency-key": "document-read" };
    const read = await request("/v1/ask_oma/read", "POST", readInput, workspaceId, readHeaders);
    expect(read).toMatchObject({ status: 202, payload: { workflow_run_id: expect.any(String) } });
    const archived = await request(`/v1/environments/${localEnvironment.payload.id}/archive`, "POST", {}, workspaceId);
    expect(archived.status).toBe(200);
    await expect(oma.askOmaSettings.retrieve()).resolves.toMatchObject({
      status: "unavailable", environment_id: localEnvironment.payload.id, environments: [],
    });
    await expect(oma.askOmaSettings.update({ environment_id: null })).resolves.toMatchObject({
      status: "unconfigured", source: "workspace", environment_id: null,
    });
    await expect(request("/v1/ask_oma/read", "POST", readInput, workspaceId, readHeaders)).resolves.toEqual(read);
    await expect(request("/v1/ask_oma/read", "POST", { ...readInput, question: "Different request" }, workspaceId, readHeaders))
      .resolves.toMatchObject({ status: 409, payload: { error: expect.stringContaining("Idempotency key") } });

    const agentInput = { model: "claude-sonnet-4-6", system: "A private runtime instruction" };
    const candidate = await oma.agents.create({
      ...agentInput, name: "Work Reporter", description: "Summarizes weekly work", visibility: "workspace",
      mcp_servers: [{
        type: "http", name: "Reports", url: "https://internal.test/?token=fixture-secret",
        authorization_token: "fixture-token",
      }],
    });
    const privateAgent = await oma.agents.create({ ...agentInput, name: "Unshared Reporter" });
    const archivedAgent = await oma.agents.create({ ...agentInput, name: "Old Reporter", visibility: "workspace" });
    expect((await request(`/v1/agents/${archivedAgent.id}/archive`, "POST", {}, workspaceId)).status).toBe(200);
    const foreignAgent = await request("/v1/agents", "POST", { ...agentInput, name: "Other Workspace Reporter" }, home);
    expect(foreignAgent.status).toBe(201);
    recommendedAgentIds = [candidate.id, privateAgent.id, archivedAgent.id, foreignAgent.payload.id, "agent_invented"];
    await expect(memberOma.askOmaBuilder.startConversation({ message: " " })).rejects.toMatchObject({ status: 400 });
    const recommendation = await memberOma.askOmaBuilder.startConversation({ message: "Summarize weekly work" });
    expect(recommendation.summary.agent_recommendations).toEqual([{
      agent_id: candidate.id,
      name: "Work Reporter",
      version: candidate.version,
      reason: "Summarizes weekly work",
      gaps: ["Confirm the reporting period"],
      prerequisites: ["Select an eligible Environment in New Session."],
      conditions_to_confirm: ["Can access the reporting data"],
      handoff,
    }]);
    const prompt = JSON.stringify(modelRequests.at(-1));
    expect(prompt).toContain(candidate.id);
    for (const secret of [privateAgent.id, archivedAgent.id, foreignAgent.payload.id, agentInput.system]) {
      expect(prompt).not.toContain(secret);
    }

    const [match] = recommendation.summary.agent_recommendations;
    const sessionInput = {
      agent: { id: match!.agent_id, version: match!.version },
      environment_id: quickStart.id,
      require_active_agent: true,
    };
    await oma.agents.update(candidate.id, { name: "Work Reporter refreshed" });
    await expect(memberOma.askOmaBuilder.retrieveConversation(recommendation.session_id)).resolves.toMatchObject({
      summary: { agent_recommendations: [match] },
    });
    await expect(oma.askOmaBuilder.retrieveConversation(recommendation.session_id)).rejects.toMatchObject({ status: 404 });
    const successfulTrial = { idempotencyKey: "successful-builder-trial" };
    const trial = await memberOma.sessions.create(sessionInput, successfulTrial);
    expect(trial.agent).toMatchObject({ id: candidate.id, version: candidate.version, name: "Work Reporter" });

    const manifest = {
      name: "caller", display_name: "Caller",
      agents: [{
        key: "main", name: "Caller", model: "replacement-card", system: "Summarize and ask a reviewer.",
        callable_agent_versions: [{ ...handoff, agent_id: candidate.id, version: candidate.version }],
      }],
    };
    const builderMcpStore = new OmaApiBuilderPackageStore(new URL(origin), member.payload.key);
    const memberPackage = await builderMcpStore.create(manifest);
    await expect(builderMcpStore.validate(memberPackage.id)).resolves.toEqual({ valid: true, issues: [] });
    await expect(memberOma.agentPackages.validate(memberPackage.id)).resolves.toEqual({ valid: true, issues: [] });
    const authorized = await oma.agentPackages.create(manifest);
    const coordinator = (await oma.agentPackages.publish(authorized.id)).agents[0]!;
    const linked = await oma.agents.create({ ...agentInput, name: "Nested Reporter", callable_agents: [
      { type: "agent", id: coordinator.agent_id, version: coordinator.version },
    ] });
    const incompatible = await oma.agents.create({ ...agentInput, name: "Native subagents", harness: "deepagents" });
    const incompatibleEdit = await oma.agentPackages.create({
      ...manifest, agents: [{
        ...manifest.agents[0],
        update_target: { agent_id: incompatible.id, base_version: incompatible.version },
      }],
    });
    await expect.soft(oma.agentPackages.validate(incompatibleEdit.id)).resolves.toMatchObject({
      valid: false, issues: expect.arrayContaining([expect.objectContaining({ path: "agents[0].harness" })]),
    });
    await expect.soft(oma.agentPackages.publish(incompatibleEdit.id)).rejects.toMatchObject({ status: 422 });
    for (const [targetId, version, reason, edit] of [
      [candidate.id, 999, "version 999 is unavailable", false],
      [archivedAgent.id, archivedAgent.version, "unavailable", false],
      [foreignAgent.payload.id, 1, "permission", false],
      [incompatible.id, incompatible.version, "incompatible Harness", false],
      [linked.id, linked.version, "supports one layer", false],
      [linked.id, linked.version, "creates a delegation cycle", true],
      [coordinator.agent_id, coordinator.version, "cannot call itself", true],
    ] as const) {
      const invalid = await oma.agentPackages.create({
        ...manifest, agents: [{
          ...manifest.agents[0],
          callable_agent_versions: [{ ...handoff, agent_id: targetId, version }],
          ...(edit ? { update_target: { agent_id: coordinator.agent_id, base_version: coordinator.version } } : {}),
        }],
      });
      await expect(oma.agentPackages.validate(invalid.id)).resolves.toMatchObject({
        valid: false, issues: expect.arrayContaining([expect.objectContaining({
          path: "agents[0].callable_agent_versions[0]", message: expect.stringContaining(reason),
        })]),
      });
      await expect(oma.agentPackages.publish(invalid.id)).rejects.toMatchObject({ status: 422 });
    }

    await expect(memberOma.agents.update(candidate.id, { system: "Overwrite" })).rejects.toMatchObject({ status: 403 });
    const preview = await memberOma.askOmaBuilder.previewAgentDraft(candidate.id, match!.version);
    expect(preview).toEqual({
      source: { agent_id: candidate.id, version: 1, name: "Work Reporter" },
      draft: { name: "Work Reporter", description: "Summarizes weekly work", system: agentInput.system },
      rebind: [{ kind: "model", count: 1 }, { kind: "mcp_connection", count: 1 }, { kind: "tool", count: 1 }],
    });
    for (const source of [privateAgent, archivedAgent, foreignAgent.payload]) {
      await expect(memberOma.askOmaBuilder.previewAgentDraft(source.id, 1)).rejects.toMatchObject({ status: 404 });
    }
    await expect(memberOma.askOmaBuilder.previewAgentDraft(candidate.id, 99)).rejects.toMatchObject({ status: 404 });
    await expect(memberOma.askOmaBuilder.previewAgentDraft(candidate.id, 0)).rejects.toMatchObject({ status: 400 });
    await memberOma.askOmaBuilder.continueConversation(recommendation.session_id, {
      message: "Suggest capabilities for the independent draft",
      draft_context: {
        task_gaps: ["Read written receipts"],
        selected_skill_ids: ["pdf", "inaccessible-skill"],
        selected_connection_ids: ["slack", "inaccessible-mcp"],
      },
    });
    const draftPrompt = JSON.stringify(modelRequests.at(-1));
    expect(draftPrompt).toContain("Read written receipts");
    expect(draftPrompt).toContain("selected_skill_ids");
    expect(draftPrompt).toContain("selected_connection_ids");
    for (const excluded of ["inaccessible-skill", "inaccessible-mcp", agentInput.system, "fixture-secret", "fixture-token"]) {
      expect(draftPrompt).not.toContain(excluded);
    }

    const access = `/v1/oma/access/resources/agent/${candidate.id}`;
    expect((await request(access, "PATCH", { visibility: "private" }, workspaceId)).status).toBe(200);
    await expect(memberOma.askOmaBuilder.retrieveConversation(recommendation.session_id)).resolves.toMatchObject({
      summary: { agent_recommendations: [] },
    });
    await expect(memberOma.agentPackages.validate(memberPackage.id)).resolves.toMatchObject({
      valid: false, issues: [expect.objectContaining({ message: expect.stringContaining("permission") })],
    });
    await expect(memberOma.agentPackages.publish(memberPackage.id)).rejects.toMatchObject({ status: 422 });
    await expect(builderMcpStore.validate(memberPackage.id)).resolves.toMatchObject({
      valid: false, issues: [expect.objectContaining({ message: expect.stringContaining("permission") })],
    });
    await expect(memberOma.sessions.create(sessionInput)).rejects.toMatchObject({ status: 403 });
    await expect(memberOma.askOmaBuilder.previewAgentDraft(candidate.id, match!.version)).rejects.toMatchObject({ status: 404 });
    await expect(memberOma.askOmaBuilder.continueConversation(recommendation.session_id, {
      message: "Summarize quarterly work instead",
    })).resolves.toMatchObject({
      summary: { business_goal: "Summarize work", agent_recommendations: [] },
    });
    expect((await request(access, "PATCH", { visibility: "workspace" }, workspaceId)).status).toBe(200);
    const refreshed = await memberOma.askOmaBuilder.continueConversation(recommendation.session_id, {
      message: "The weekly report is suitable",
    });
    expect(refreshed.summary.agent_recommendations).toMatchObject([{ agent_id: candidate.id, version: 2 }]);
    expect((await request(`/v1/agents/${candidate.id}/archive`, "POST", {}, workspaceId)).status).toBe(200);
    await expect(memberOma.askOmaBuilder.retrieveConversation(recommendation.session_id)).resolves.toMatchObject({
      summary: { agent_recommendations: [] },
    });
    await expect(memberOma.askOmaBuilder.previewAgentDraft(candidate.id, match!.version)).rejects.toMatchObject({ status: 404 });
    // A previously authorized independent draft can still be published after
    // the source is archived, with the new principal's own configuration.
    const packageDraft = await memberOma.agentPackages.create({
      name: "receipt-reporter",
      display_name: "Receipt Reporter",
      description: preview.draft.description,
      agents: [{ key: "primary", name: "Receipt Reporter", system: preview.draft.system, model: "replacement-card" }],
    });
    await expect(memberOma.agentPackages.validate(packageDraft.id)).resolves.toMatchObject({ valid: true });
    const copied = await memberOma.agentPackages.publish(packageDraft.id);
    const copyId = copied.agents[0]!.agent_id;
    expect(copyId).not.toBe(candidate.id);
    await expect(memberOma.agents.get(copyId)).resolves.toMatchObject({
      name: "Receipt Reporter", description: "Summarizes weekly work", version: 1, system: agentInput.system, mcp_servers: [],
    });
    await expect(oma.agents.get(candidate.id)).resolves.toMatchObject({
      version: 2, system: agentInput.system, name: "Work Reporter refreshed",
    });

    const failedTrial = { idempotencyKey: "archived-builder-trial" };
    for (const _ of [1, 2]) {
      await expect(memberOma.sessions.create(sessionInput, failedTrial)).rejects.toMatchObject({
        status: 409, body: { error: { type: "agent_archived" } },
      });
    }
    await expect(memberOma.sessions.create(sessionInput, successfulTrial)).resolves.toMatchObject({ id: trial.id });
    await expect(request("/v1/sessions", "POST", { ...sessionInput, require_active_agent: "yes" }, workspaceId))
      .resolves.toMatchObject({ status: 400, payload: { error: "require_active_agent must be a boolean" } });
    await expect(memberOma.sessions.create({ ...sessionInput, require_active_agent: false }))
      .resolves.toMatchObject({ agent: { id: candidate.id, version: candidate.version } });
    await expect(memberOma.sessions.get(trial.id)).resolves.toMatchObject({ agent: { id: candidate.id, version: candidate.version } });

  } finally {
    server.kill("SIGKILL");
    await exited;
    await close(gateway);
    await rm(directory, { recursive: true, force: true });
  }
});

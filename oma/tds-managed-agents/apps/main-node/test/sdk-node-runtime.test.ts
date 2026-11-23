import { createHash } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { createServer as createHttpServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { OpenMA } from "../../../packages/sdk/src/index.js";
import { NodeSessionArtifactStore } from "../src/lib/node-session-artifacts";

let gateway: Server | undefined;
let child: ChildProcess | undefined;
let directory: string | undefined;
afterEach(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise<void>(done => child!.once("exit", () => done()));
    child.kill("SIGKILL");
    await exited;
  }
  if (gateway) await new Promise<void>((done) => gateway!.close(() => done()));
  if (directory) await rm(directory, { recursive: true, force: true });
});

it("uses the public SDK against isolated main-node for Files, Artifacts, composition and Decisions", async () => {
  directory = await mkdtemp(join(tmpdir(), "oma-sdk-contract-"));
  const port = await new Promise<number>((done, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("No test port"));
      server.close(() => done(address.port));
    });
  });
  const requests: { path?: string; body: any; authorization?: string }[] = [];
  let delegationFailure = false;
  let choiceMode: "predicate" | "choice" | "invalid-choice" | "malformed-choice" = "predicate";
  gateway = createHttpServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push({ path: req.url, body, authorization: req.headers.authorization });
    if (req.url === "/v1/decisions" || req.url === "/ai/decision/luna-alias/decisions") {
      res.setHeader("content-type", "application/json");
      if (body.questions[0].type === "choice") {
        return res.end(JSON.stringify({ answers: [{
          name: body.questions[0].name, type: "choice", choice: "delivered",
          probabilities: [{ value: "delivered", probability: 0.8 }, { value: choiceMode === "malformed-choice" ? "delivered" : "pending", probability: 0.2 }],
          confidence: 0.6,
        }] }));
      }
      return res.end(JSON.stringify({ answers: [{ type: "predicate", name: body.questions[0].name, probability: 0.8 }] }));
    }
    const tool = body.tools?.find((entry: { name: string }) => entry.name === "decide" || entry.name === "oma_probe" || entry.name.startsWith("call_agent_"));
    const priorResult = body.input?.find?.((item: { type: string }) => item.type === "function_call_output");
    const hasResult = Boolean(priorResult);
    const payload = JSON.stringify(body);
    const isReviewer = payload.includes("Pinned reviewer instructions v1.") || payload.includes("Incompatible replacement v2.");
    if (isReviewer && delegationFailure) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "Reviewer fixture unavailable" } }));
    }
    const reply = isReviewer
      ? payload.includes("Pinned reviewer instructions v1.") ? "Reviewed using published v1." : "Reviewed using current v2."
      : tool?.name.startsWith("call_agent_") && hasResult
        ? JSON.stringify(priorResult).includes("Sub-agent error") ? "Unreviewed estimate." : "Reviewed estimate using v1."
        : "Done.";
    const delegationInput = tool?.name.startsWith("call_agent_") ? JSON.stringify({ message: "Synthetic estimate: 12." }) : undefined;
    const item = {
      type: "function_call", id: "fc_1", call_id: "call_1", name: tool?.name,
      arguments: delegationInput ?? (tool?.name === "oma_probe" ? "{}" : JSON.stringify(choiceMode !== "predicate"
        ? { type: "choice", input: "The parcel arrived.", question: "What is its status?", choices: [{ value: "delivered" }, { value: choiceMode === "invalid-choice" ? "delivered" : "pending" }] }
        : { input: "The parcel arrived.", question: "Was it delivered?" })),
      status: "completed",
    };
    if (!body.stream) {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ output: [item] }));
    }
    const events = [
      { type: "response.created", response: { id: "resp_1", created_at: 1, model: body.model } },
      ...(tool && !hasResult ? [
        { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } },
        { type: "response.output_item.done", output_index: 0, item },
      ] : [
        { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1" } },
        { type: "response.output_text.delta", item_id: "msg_1", delta: reply },
      ]),
      { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } },
    ];
    res.setHeader("content-type", "text/event-stream");
    res.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n");
  });
  await new Promise<void>((done, reject) => {
    gateway!.once("error", reject);
    gateway!.listen(0, "127.0.0.1", done);
  });
  const gatewayAddress = gateway.address();
  if (!gatewayAddress || typeof gatewayAddress === "string") throw new Error("Gateway address unavailable");
  const gatewayUrl = `http://127.0.0.1:${gatewayAddress.port}/v1`;
  const root = resolve(__dirname, "../../..");
  child = spawn(process.execPath, ["--import", pathToFileURL(join(root, "apps/main-node/node_modules/tsx/dist/loader.mjs")).href, join(root, "apps/main-node/src/index.ts")], {
    cwd: root,
    env: {
      ...process.env, PORT: String(port), HOST: "127.0.0.1", AUTH_DISABLED: "1", NODE_ENV: "test",
      DATABASE_PATH: join(directory, "oma.db"), AUTH_DATABASE_PATH: join(directory, "auth.db"),
      SANDBOX_WORKDIR: join(directory, "sandboxes"), MEMORY_BLOB_DIR: join(directory, "memory"),
      FILES_BLOB_DIR: join(directory, "files"), SESSION_OUTPUTS_DIR: join(directory, "outputs"),
      ANTHROPIC_API_KEY: "test-deployment-key",
      BETTER_AUTH_SECRET: "test-secret-only-for-vitest", OMA_EXECUTION_MODE: "embedded",
    },
    stdio: ["ignore", "ignore", "ignore"],
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && child.exitCode === null) {
    try { ready = (await fetch(`${baseUrl}/health`)).ok; } catch { /* booting */ }
    if (ready) break;
    await new Promise(done => setTimeout(done, 100));
  }
  expect(ready, `isolated main-node startup (exit ${child.exitCode})`).toBe(true);
  const oma = new OpenMA({ apiKey: "local-fixture", baseUrl, maxRetries: 0 });
  const harnesses = await oma.harnesses.list();
  expect(harnesses.data.length).toBeGreaterThan(0);
  expect((await oma.harnesses.retrieve(harnesses.data[0].id)).id).toBe(harnesses.data[0].id);
  await expect(oma.harnesses.retrieve("not-installed")).rejects.toMatchObject({ status: 404 });
  const bytes = new Uint8Array([0, 255, 42, 10]);
  const file = await oma.files.create({ file: new Blob([bytes]), filename: "bytes.bin", downloadable: true });
  expect(file.media_type).toBe("application/octet-stream");
  const response = await oma.files.content(file.id);
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...bytes]);
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  const hidden = await oma.files.create({ file: new Blob(["private"]), filename: "hidden.txt", downloadable: false });
  await expect(oma.files.download(hidden.id)).rejects.toMatchObject({ status: 403 });
  await oma.files.delete(file.id);
  await expect(oma.files.content(file.id)).rejects.toMatchObject({ status: 404 });
  expect(await oma.access.self()).toMatchObject({ auth_disabled: true, role: null });
  const agent = await oma.agents.create({ name: "Artifact fixture", model: "claude-sonnet-4-6", system: "Test fixture" });
  const environment = await oma.environments.create({ name: "Artifact fixture", config: { type: "self_hosted" } });
  const session = await oma.sessions.create({ agent: { id: agent.id }, environment_id: environment.id, title: "Report fixture" });
  // Publish through the real collected-output store. The separate worker contract
  // covers the transport that supplies the verified bytes.
  const collected = new NodeSessionArtifactStore(join(directory, "outputs"));
  const scope = { tenantId: "default", sessionId: session.id, environmentId: environment.id, sandboxId: "fixture-sandbox", generation: 1, workId: "fixture-work" };
  await collected.begin({ ...scope, relativePath: "report.bin", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  await collected.append(scope, 0, bytes);
  const source = await collected.complete(scope);
  const saved = await oma.artifacts.save(session.id, source.id);
  await oma.sessions.delete(session.id);
  expect((await oma.artifacts.list({ q: "Report fixture" })).data).toEqual([saved]);
  expect(new Uint8Array(await (await oma.artifacts.download(saved.id)).arrayBuffer())).toEqual(bytes);
  const card = await oma.modelCards.create({
    model_id: "fixture-luna", model: "luna-alias", provider: "oai-responses-compatible",
    api_key: "fixture-provider-key", base_url: gatewayUrl,
    decisions_url: `http://127.0.0.1:${gatewayAddress.port}/ai/decision/luna-alias/decisions`,
    supports_decisions: true,
  });
  expect(card.probe).toMatchObject({ ok: true, decisions: { ok: true } });
  const reviewer = await oma.agents.create({
    name: "Reviewer", model: card.model_id, system: "Pinned reviewer instructions v1.",
  });
  await oma.agents.update(reviewer.id, { system: "Incompatible replacement v2." });
  const handoff = {
    agent_id: reviewer.id, version: reviewer.version, role: "Review estimates",
    trigger: "A sample estimate is provided", input: "Share only the synthetic estimate",
    expected_output: "A reviewed estimate", on_failure: "Return an unreviewed estimate",
  };
  const manifest = {
    name: "trial-coordinator", display_name: "Trial coordinator",
    agents: [{ key: "main", name: "Trial coordinator", model: card.model_id, system: "Coordinate a sample estimate.", callable_agent_versions: [handoff] }],
  };
  const draft = await oma.agentPackages.create(manifest);
  expect(await oma.agentPackages.validate(draft.id)).toEqual({ valid: true, issues: [] });
  const published = (await oma.agentPackages.publish(draft.id)).agents[0]!;
  expect(published.version).toBe(1);
  const edit = await oma.agentPackages.create({
    ...manifest, agents: [{
      ...manifest.agents[0], system: "Coordinate a reviewed estimate.",
      update_target: { agent_id: published.agent_id, base_version: published.version },
    }],
  });
  const edited = (await oma.agentPackages.publish(edit.id)).agents[0]!;
  expect(edited).toMatchObject({ agent_id: published.agent_id, version: 2 });
  for (const failed of [false, true]) {
    delegationFailure = failed;
    const start = requests.length;
    const coordinator = failed ? edited : published;
    const trial = await oma.sessions.create({
      agent: { id: coordinator.agent_id, version: coordinator.version }, require_active_agent: true,
    });
    await oma.sessions.sendEvents(trial.id, [{
      type: "user.message", content: [{ type: "text", text: "Review the synthetic estimate of 12." }],
    }]);
    await expect.poll(async () => (await oma.sessions.events(trial.id)).data.at(-1)?.type, { timeout: 10_000 }).toBe("session.status_idle");
    const threads = (await oma.sessions.threads.list(trial.id)).data;
    const child = threads.find((thread) => thread.agent_id === reviewer.id);
    expect(child).toMatchObject({ agent_version: reviewer.version, parent_thread_id: "sthr_primary" });
    const ledger = (await oma.sessions.events(trial.id)).data;
    expect(ledger.map((event) => event.data ?? event)).toContainEqual(expect.objectContaining({
      type: "session.thread_created", agent_id: reviewer.id, agent_version: reviewer.version,
    }));
    expect((await oma.sessions.threads.events(trial.id, child!.id)).data.map((event) => event.data ?? event))
      .toContainEqual(failed
        ? expect.objectContaining({ type: "span.model_request_end", is_error: true })
        : expect.objectContaining({ type: "agent.message", content: [{ type: "text", text: "Reviewed using published v1." }] }));
    expect(ledger.map((event) => event.data ?? event)).toContainEqual(expect.objectContaining({
      type: "agent.message", session_thread_id: "sthr_primary",
      content: expect.arrayContaining([expect.objectContaining({ text: failed ? "Unreviewed estimate." : "Reviewed estimate using v1." })]),
    }));
    expect(requests.slice(start).some(({ body }) => JSON.stringify(body).includes("Send only this input: Share only the synthetic estimate"))).toBe(true);
    expect(requests.slice(start).some(({ body }) => JSON.stringify(body).includes("Pinned reviewer instructions v1."))).toBe(true);
  }
  // Ordinary REST-created configurations historically put v1 on a callable
  // reference without opting in to Builder's concrete versioned handoff.
  delegationFailure = false;
  const legacyCoordinator = await oma.agents.create({
    name: "Legacy coordinator", model: card.model_id, system: "Coordinate a sample estimate.",
    callable_agents: [{ type: "agent", id: reviewer.id, version: 1 }],
  });
  const legacyTrial = await oma.sessions.create({ agent: { id: legacyCoordinator.id } });
  await oma.sessions.sendEvents(legacyTrial.id, [{
    type: "user.message", content: [{ type: "text", text: "Review the synthetic estimate of 12." }],
  }]);
  await expect.poll(async () => (await oma.sessions.events(legacyTrial.id)).data.at(-1)?.type, { timeout: 10_000 }).toBe("session.status_idle");
  expect((await oma.sessions.threads.list(legacyTrial.id)).data).toContainEqual(expect.objectContaining({
    agent_id: reviewer.id, agent_version: reviewer.version + 1,
  }));

  const { callable_agent_versions: _pins, ...ordinaryEdit } = manifest.agents[0]!;
  const updateWithoutComposition = await oma.agentPackages.create({
    ...manifest, agents: [{
      ...ordinaryEdit, system: "A change that leaves the existing review handoff in place.",
      update_target: { agent_id: edited.agent_id, base_version: edited.version },
    }],
  });
  const resultWithoutComposition = (await oma.agentPackages.publish(updateWithoutComposition.id)).agents[0]!;
  expect(await oma.agents.get(resultWithoutComposition.agent_id)).toMatchObject({
    version: resultWithoutComposition.version, metadata: { agent_package: { callable_agent_versions: [handoff] } },
  });
  const deciding = await oma.agents.create({
    name: "Decision fixture", model: card.model_id, system: "Use decide.",
    tools: [{ type: "agent_toolset_20260401", configs: [{
      name: "decide", enabled: true, permission_policy: { type: "always_ask" },
    }] }],
  });
  const decisions = () => requests.filter((request) => request.path?.endsWith("/decisions"));
  const initial = decisions().length;
  const ineligible = await oma.modelCards.create({
    model_id: "other-fixture", model: "other-alias", provider: card.provider,
    api_key: "other-key", base_url: gatewayUrl,
  });
  const ordinary = await oma.agents.create({
    name: "Ineligible fixture", model: ineligible.model_id, system: "Reply normally.",
  });
  const ordinarySession = await oma.sessions.create({ agent: { id: ordinary.id } });
  await oma.sessions.sendEvents(ordinarySession.id, [{ type: "user.message", content: [{ type: "text", text: "Reply normally." }] }]);
  await expect.poll(async () => {
    const events = (await oma.sessions.events(ordinarySession.id)).data;
    return events.some((event) => event.type === "agent.message") && events.at(-1)?.type === "session.status_idle";
  }, { timeout: 10_000 }).toBe(true);
  const ordinaryEvents = (await oma.sessions.events(ordinarySession.id)).data;
  const responseSeq = ordinaryEvents.find((event) => event.type === "agent.message")!.seq;
  expect(await oma.sessions.listResponseFeedback(ordinarySession.id)).toEqual({
    responses: [{ response_seq: responseSeq, feedback: null }],
  });
  const changedAgent = await oma.agents.update(ordinary.id, { system: "Updated after the first reply." });
  expect(changedAgent.version).toBeGreaterThan(ordinary.version);
  const firstFeedback = await oma.sessions.setResponseFeedback(ordinarySession.id, responseSeq, { rating: "helpful" });
  expect(firstFeedback).toMatchObject({
    session_id: ordinarySession.id, response_seq: responseSeq,
    agent_id: ordinary.id, agent_version: ordinary.version, rating: "helpful", reason: null,
  });
  const correctedFeedback = await oma.sessions.setResponseFeedback(ordinarySession.id, responseSeq, {
    rating: "unhelpful", reason: "Missing a source",
  });
  expect(correctedFeedback).toMatchObject({ rating: "unhelpful", reason: "Missing a source", created_at: firstFeedback.created_at });
  await oma.sessions.sendEvents(ordinarySession.id, [{ type: "user.message", content: [{ type: "text", text: "Reply again." }] }]);
  await expect.poll(async () => (await oma.sessions.listResponseFeedback(ordinarySession.id)).responses, { timeout: 10_000 })
    .toEqual([
      { response_seq: responseSeq, feedback: correctedFeedback },
      { response_seq: expect.any(Number), feedback: null },
    ]);
  const secondResponse = (await oma.sessions.listResponseFeedback(ordinarySession.id)).responses[1]!;
  await oma.sessions.setResponseFeedback(ordinarySession.id, secondResponse.response_seq, { rating: "helpful" });
  const resumed = new OpenMA({ apiKey: "local-fixture", baseUrl, maxRetries: 0 });
  expect((await resumed.sessions.listResponseFeedback(ordinarySession.id)).responses).toEqual([
    { response_seq: responseSeq, feedback: correctedFeedback },
    { response_seq: secondResponse.response_seq, feedback: expect.objectContaining({ rating: "helpful", agent_version: ordinary.version }) },
  ]);
  const evidenceSource = { session_id: ordinarySession.id, response_seq: responseSeq };
  await expect(oma.askOmaBuilder.evidence.preview(evidenceSource)).resolves.toMatchObject({
    session_id: ordinarySession.id, response_seq: responseSeq, agent_id: ordinary.id, agent_version: ordinary.version,
    response: { status: "available", text: expect.any(String) }, feedback: { rating: "unhelpful", reason: "Missing a source" },
  });
  const discussion = await oma.askOmaBuilder.evidence.submit({
    ...evidenceSource, reason: "Discuss the reproducible gap", include_feedback: true,
  });
  expect(discussion).toMatchObject({
    reason: "Discuss the reproducible gap", claimed_by: null, evidence: {
      agent_version: ordinary.version, feedback: { rating: "unhelpful", reason: "Missing a source" },
    },
  });
  await expect(oma.askOmaBuilder.evidence.retrieve(discussion.id)).resolves.toEqual(discussion);
  await expect(oma.askOmaBuilder.evidence.list({ agent_id: ordinary.id })).resolves.toMatchObject({ data: [{ id: discussion.id }] });
  await expect(oma.askOmaBuilder.evidence.claim(discussion.id)).resolves.toMatchObject({
    claimed_by: { type: "user", id: "auth-disabled" }, can_claim: false,
  });
  const idleSeq = ordinaryEvents.find((event) => event.type === "session.status_idle")!.seq;
  await expect(oma.sessions.setResponseFeedback(ordinarySession.id, idleSeq, { rating: "helpful" })).rejects.toMatchObject({ status: 404 });
  const ordinaryRequest = requests.find((request) => request.path === "/v1/responses"
    && request.body.model === "other-alias" && request.body.stream);
  expect(ordinaryRequest).toBeDefined();
  expect(ordinaryRequest?.body.tools ?? []).not.toContainEqual(expect.objectContaining({ name: "decide" }));
  expect(decisions()).toHaveLength(initial);
  for (const scenario of ["deny", "allow", "choice", "invalid-choice", "malformed-choice", "changed"] as const) {
    choiceMode = scenario === "choice" || scenario.endsWith("-choice")
      ? scenario as typeof choiceMode : "predicate";
    const result = scenario === "deny" ? "deny" : "allow";
    const before = decisions().length;
    const requestOffset = requests.length;
    const active = await oma.sessions.create({ agent: { id: deciding.id } });
    await oma.sessions.sendEvents(active.id, [{ type: "user.message", content: [{ type: "text", text: "Private turn context" }] }]);
    let toolUseId = "";
    await expect.poll(async () => {
      const events = (await oma.sessions.events(active.id)).data;
      toolUseId = events.map((event) => (event.data ?? event) as typeof event.data).find((event) => event.type === "agent.tool_use" && event.name === "decide")?.id ?? "";
      return events.at(-1)?.type === "session.status_idle" && (scenario === "invalid-choice"
        ? events.some((event) => event.type === "agent.tool_result") : Boolean(toolUseId));
    }, { timeout: 10_000 }).toBe(true);
    expect(decisions()).toHaveLength(before);
    if (scenario === "invalid-choice") {
      const events = (await oma.sessions.events(active.id)).data;
      expect(events.some((event) => event.type === "agent.tool_result")).toBe(true);
      continue;
    }
    if (scenario === "changed") {
      await oma.modelCards.update(card.id, { model: "replacement-alias" });
      await oma.modelCards.update(card.id, { supports_decisions: true });
    }
    await oma.sessions.sendEvents(active.id, [{ type: "user.tool_confirmation", tool_use_id: toolUseId, result }]);
    const getResult = async () => {
      const events = (await oma.sessions.events(active.id)).data;
      return events.map((event) => (event.data ?? event) as typeof event.data)
        .find((event) => event.type === "agent.tool_result" && event.tool_use_id === toolUseId);
    };
    await expect.poll(getResult, { timeout: 10_000 }).toMatchObject(scenario === "changed"
      ? { is_error: true, content: expect.stringContaining("connection changed") }
      : scenario === "malformed-choice"
        ? { content: expect.stringContaining("invalid answer") }
        : { type: "agent.tool_result" });
    if (scenario === "choice") {
      const answer = await getResult();
      expect(JSON.parse(String(answer?.content))).toEqual({
        status: "answered", type: "choice", choice: "delivered",
        probabilities: [{ value: "delivered", probability: 0.8 }, { value: "pending", probability: 0.2 }],
        confidence: 0.6,
      });
      await expect.poll(() => requests.slice(requestOffset).some((request) =>
        request.path === "/v1/responses" && request.body.input?.some?.(
          (item: { type: string; call_id?: string }) => item.type === "function_call_output" && item.call_id === toolUseId,
        )), { timeout: 10_000 }).toBe(true);
    }
    expect(decisions()).toHaveLength(before + (scenario === "allow" || scenario === "choice" || scenario === "malformed-choice" ? 1 : 0));
  }
  expect(decisions()).toHaveLength(initial + 3);
  const advertised = requests.flatMap(({ body }) => body.tools ?? [])
    .filter((tool) => tool.name === "decide");
  expect(advertised.length).toBeGreaterThan(0);
  for (const tool of advertised) expect(tool.parameters).toMatchObject({ type: "object" });
  expect(decisions().at(-3)).toMatchObject({
    authorization: "Bearer fixture-provider-key",
    body: { model: "luna-alias", input: "The parcel arrived.", questions: [{ type: "predicate" }] },
  });
  expect(decisions().at(-1)?.body).toMatchObject({
    questions: [{ type: "choice", choices: [{ value: "delivered" }, { value: "pending" }] }],
  });
}, 45_000);

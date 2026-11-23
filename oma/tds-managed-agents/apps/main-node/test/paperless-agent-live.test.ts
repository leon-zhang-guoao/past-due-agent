import { DatabaseSync } from "node:sqlite";
import type { SqlClient, SqlStatement } from "@open-managed-agents/sql-client";
import { NodeResourceAccess } from "../src/lib/resource-access";
import { ResourceAccessStore } from "../src/lib/resource-access-store";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import type { AgentConfig, SessionEvent } from "@open-managed-agents/shared";
import { buildTools } from "@open-managed-agents/agent/harness/tools";
import { DefaultHarness } from "@open-managed-agents/agent/harness/default-loop";
import { InMemoryHistory } from "@open-managed-agents/agent/runtime/history";
import { createNodeMcpBinding } from "../src/lib/node-mcp-binding";
import { buildNodeMcpProxyRoutes } from "../src/routes/mcp-proxy";
import { AgentService } from "../../../packages/agents-store/src/service";
import { InMemoryAgentRepo } from "../../../packages/agents-store/src/test-fakes";
import { SessionService } from "../../../packages/sessions-store/src/service";
import { InMemorySessionRepo } from "../../../packages/sessions-store/src/test-fakes";
import { InMemoryKvStore } from "../../../packages/kv-store/src/index";
import { EnvironmentWorkService } from "../../../packages/execution-plane/src/environment-work-service";
import { InMemoryEnvironmentWorkRepo } from "../../../packages/execution-plane/src/test-fakes";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store";
import { Client } from "../../../packages/sdk/src/client";
import { PaperlessConnectionsResource } from "../../../packages/sdk/src/resources/paperless-connections";
import { SessionsResource } from "../../../packages/sdk/src/resources/sessions";
import { buildSessionRoutes } from "../../../packages/http-routes/src/sessions/index";
import { buildPaperlessConnectionRoutes } from "../src/routes/paperless-connections";
import { buildEnvironmentWorkerRoutes } from "../src/routes/environment-work";
import { PaperlessDocumentService } from "../src/lib/paperless-document";
import { NodeSessionFileMounter } from "../src/lib/node-session-file-mounter";
import { RemoteSandboxProvider } from "../src/lib/remote-sandbox-provider";
import { OpenSandboxSdkClient, OpenSandboxSessionRunner } from "../../sandbox-worker/src/opensandbox-session-runner";
import type { EnvironmentConfig } from "../../../packages/api-types/src/types";
import type { SandboxOperationResult } from "../src/lib/sandbox-operation-store";

const tokenFile = process.env.PAPERLESS_TEST_TOKEN_FILE;
const sandboxKeyFile = process.env.OPENSANDBOX_TEST_API_KEY_FILE;

describe.skipIf(!tokenFile || !sandboxKeyFile)("Paperless Agent MCP to external sandbox", () => {
  it("executes MCP search in the Agent harness, then separately authorizes and mounts its pinned result", async () => {
    const tenantId = "paperless-browse-live";
    const environmentId = "paperless-browse-env";
    const actor = { type: "user" as const, id: "browse-owner" };
    const origin = process.env.PAPERLESS_TEST_ORIGIN ?? "http://127.0.0.1:18000";
    const token = readFileSync(tokenFile!, "utf8").trim();
    const apiKey = readFileSync(sandboxKeyFile!, "utf8").trim();
    const connectionId = "live-paperless";
    const connection = { id: connectionId, name: "Local Paperless", url: origin, approved_scope: "Isolated fixture",
      vault_id: "test-vault", credential_id: "test-credential", allowed_principals: [actor], enabled: true,
      health: { state: "reachable" as const, api_version: 10, server_version: "3.4.1", documents: true,
        tasks: true, publication: "granted" as const, checked_at: Date.now(), message: null } };
    let revoked = false;
    const credentials = { get: async () => revoked ? null : ({ auth: { type: "static_bearer", token } }) } as never;
    const vaults = { list: async () => [{ id: "test-vault" }] } as never;
    const documents = new PaperlessDocumentService({ connections: { get: async (tenant: string, id: string) =>
      tenant === tenantId && id === connectionId ? connection : null } as never,
      credentials, vaults, allowedOrigins: [origin] });
    const kv = new InMemoryKvStore();
    const agents = new AgentService({ repo: new InMemoryAgentRepo(), skillCatalog: kv });
    const agent = await agents.create({ tenantId, input: { created_by: actor, name: "MCP input", model: "test", system: "test",
      tools: [{ type: "agent_toolset_20260401", default_config: { enabled: false } }],
      mcp_servers: [{ name: "paperless", type: "http", url: `https://paperless.oma.internal/${connectionId}/mcp` }] } });
    const sessions = new SessionService({ repo: new InMemorySessionRepo(), skillCatalog: kv });
    const environment = { id: environmentId, name: "test", config: { type: "isolated_sandbox" },
      created_at: "2026-11-02T00:00:00Z" } as EnvironmentConfig;
    const created = await sessions.create({ tenantId, agentId: agent.id, environmentId,
      agentSnapshot: agent, environmentSnapshot: environment, createdBy: actor });
    const { access, db } = await resourceBoundary(tenantId, created.session.id, actor.id, kv);
    const work = new EnvironmentWorkService({ repo: new InMemoryEnvironmentWorkRepo() });
    const results = new Map<string, SandboxOperationResult>();
    const app = new Hono();
    app.use("/v1/*", async (c, next) => {
      const key = c.req.header("x-api-key");
      c.set("tenant_id" as never, (key === "foreign" ? "foreign" : tenantId) as never);
      c.set("auth_actor" as never, (key === "unrelated" ? { type: "user", id: "unrelated" } : actor) as never);
      await next();
    });
    // Worker control callbacks authenticate with their environment key.
    app.use("/v1/*", (c, next) => c.req.path.startsWith("/v1/environments/") ? next() : access.middleware()(c, next));
    const binding = (executingAgent?: AgentConfig) => createNodeMcpBinding({ sessions, executingAgent,
      credentials: { listByVaults: async () => [] } as never, paperlessService: documents });
    app.route("/v1/mcp-proxy", buildNodeMcpProxyRoutes({ binding: binding(),
      authorizeSession: ({ tenantId: tenant, sessionId, actor: caller }) => access.can(tenant, caller, "use", "session", sessionId) }));
    app.route("/v1/paperless-connections", buildPaperlessConnectionRoutes({
      store: { list: async () => [connection], get: async () => connection } as never,
      credentials, vaults, context: async () => ({ role: "member" }), allowedOrigins: [origin], documents,
    }));
    app.route("/v1/sessions", buildSessionRoutes({ services: { sessions, agents, kv } as never,
      router: {} as never, loadEnvironment: async () => environment,
      resolvePaperlessDocument: ({ tenantId: tenant, actor: principal, resource }) => documents.resolve(tenant, principal, resource) as never,
    }));
    app.route("/v1/environments", buildEnvironmentWorkerRoutes({
      work, authenticate: async ({ environmentId: id, apiKey: key }) => id === environmentId && key === "worker-key" ? { tenantId } : null,
      reportSandbox: async () => {}, reportWorkFailure: async () => {},
      reportSandboxOperationResult: async (input) => { results.set(input.workId, { tenantId, environmentId,
        sessionId: input.sessionId, workId: input.workId, ok: input.ok, resultText: input.resultText ?? null,
        errorText: input.errorText ?? null, reportedAt: new Date().toISOString() }); },
    }));
    const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Node server did not bind");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const sdkClient = new Client({ apiKey: "owner", baseUrl });
    const browse = new PaperlessConnectionsResource(sdkClient);
    const sdk = new SessionsResource(sdkClient);
    const sandboxClient = new OpenSandboxSdkClient({ url: "http://127.0.0.1:18080", apiKey,
      image: "ubuntu:22.04", homeDir: "/sandbox", useServerProxy: false, requestTimeoutSeconds: 120 });
    let sandboxId: string | undefined;
    let running = true;
    const runner = new OpenSandboxSessionRunner({ client: sandboxClient, controlPlaneUrl: baseUrl,
      environmentKey: "worker-key", workerName: "browse-worker", image: "ubuntu:22.04" });
    const worker = (async () => {
      while (running) {
        const item = await work.poll({ tenantId, environmentId, workerId: "browse-worker:live", workTypes: ["sandbox.write_files", "sandbox.write_file", "sandbox.exec"] });
        if (!item) { await new Promise((resolve) => setTimeout(resolve, 10)); continue; }
        const ack = await work.acknowledge({ tenantId, environmentId, workId: item.id, workerId: "browse-worker:live" });
        const handle = await runner.open({ work: { ...item, lease_epoch: ack.lease_epoch, state: "active" }, workerId: "browse-worker:live", signal: new AbortController().signal });
        const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
        try { await handle.runInput(input!, new AbortController().signal); }
        finally { await handle.close(); await work.stop({ tenantId, environmentId, workId: item.id, force: true }); }
      }
    })();
    try {
      const proxyUrl = `${baseUrl}/v1/mcp-proxy/${created.session.id}/paperless`;
      const tools = await buildTools(agent, {} as never, { tenantId, sessionId: created.session.id,
        mcpBinding: { fetch: (request) => fetch(proxyUrl, { method: request.method, headers: request.headers,
          body: request.body, duplex: "half" } as RequestInit) } });
      expect(Object.keys(tools).filter((name) => name.startsWith("mcp__"))).toEqual(["mcp__paperless__search_documents", "mcp__paperless__get_document_metadata"]);
      const events = await executeAgentTool(agent, tools, "mcp__paperless__search_documents", { query: "OMA" });
      expect(events.some((event) => event.type === "agent.mcp_tool_use")).toBe(true);
      const searchResult = events.find((event) => event.type === "agent.mcp_tool_result") as any;
      const output = typeof searchResult.content === "string" ? JSON.parse(searchResult.content) : searchResult.content;
      const found = JSON.parse(output.content[0].text);
      expect(found.results.length).toBeGreaterThan(0);
      const selected = found.results[0];
      const metadataEvents = await executeAgentTool(agent, tools, "mcp__paperless__get_document_metadata", { document_id: selected.id });
      const metadataResult = metadataEvents.find((event) => event.type === "agent.mcp_tool_result") as any;
      const metadataOutput = typeof metadataResult.content === "string" ? JSON.parse(metadataResult.content) : metadataResult.content;
      const inspected = JSON.parse(metadataOutput.content[0].text);
      expect(inspected.id).toBe(selected.id);
      expect(inspected).not.toHaveProperty("content");
      expect(inspected).not.toHaveProperty("download_url");
      const visible = JSON.stringify([...events, ...metadataEvents]);
      expect(visible).not.toContain(token);
      expect(visible).not.toContain(apiKey);
      for (const hit of found.results) expect(Object.keys(hit).every((key) =>
        ["id", "title", "created", "modified", "correspondent", "document_type", "tags", "versions"].includes(key))).toBe(true);
      expect(await sdk.resources.list(created.session.id)).toEqual({ data: [] });
      const rpc = async (method: string, params?: unknown, key = "owner") => {
        const response = await fetch(proxyUrl, { method: "POST", headers: { "content-type": "application/json", "x-api-key": key },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
        const text = await response.text();
        expect(text).not.toContain(token);
        expect(text).not.toContain(apiKey);
        return { status: response.status, body: JSON.parse(text) as any };
      };
      expect((await rpc("tools/list", undefined, "foreign")).status).toBe(403);
      expect((await rpc("tools/list", undefined, "unrelated")).status).toBe(403);
      expect((await rpc("tools/call", { name: "download_document", arguments: { document_id: selected.id } })).body.error.message).toContain("Unknown MCP tool");
      const delegated = { ...agent, id: "delegated", mcp_servers: [{ ...agent.mcp_servers![0]!,
        allowed_tools: ["search_documents", "get_document_metadata"], denied_tools: ["get_document_metadata"] }] };
      const delegatedBinding = binding(delegated);
      const delegatedTools = await buildTools(delegated, {} as never, { tenantId, sessionId: created.session.id, mcpBinding: delegatedBinding });
      expect(Object.keys(delegatedTools).filter((name) => name.startsWith("mcp__"))).toEqual(["mcp__paperless__search_documents"]);
      const delegatedEvents = await executeAgentTool(delegated, delegatedTools, "mcp__paperless__search_documents", { query: "OMA" });
      const delegatedResult = delegatedEvents.find((event) => event.type === "agent.mcp_tool_result") as any;
      const delegatedOutput = typeof delegatedResult.content === "string" ? JSON.parse(delegatedResult.content) : delegatedResult.content;
      expect(JSON.parse(delegatedOutput.content[0].text).results.length).toBeGreaterThan(0);
      const delegatedRequest = (name: string) => new Request(agent.mcp_servers![0]!.url!, { method: "POST",
        headers: { "content-type": "application/json", "x-oma-tenant": tenantId, "x-oma-session": created.session.id, "x-oma-mcp-server": "paperless" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: { document_id: selected.id } } }) });
      expect((await (await delegatedBinding.fetch(delegatedRequest("get_document_metadata"))).json() as any).error.message).toContain("not allowed");
      expect((await (await binding({ ...delegated, created_by: { type: "user", id: "other-owner" } }).fetch(delegatedRequest("search_documents"))).json() as any).error.message).toContain("not authorized");
      connection.enabled = false;
      expect((await rpc("tools/list")).body.error.message).toContain("not authorized");
      connection.enabled = true;
      revoked = true;
      expect((await rpc("tools/list")).body.error.message).toContain("credential unavailable");
      expect((await rpc("tools/call", { name: "search_documents", arguments: { query: "OMA" } })).body.error.message).toContain("credential unavailable");
      revoked = false;
      const originalUrl = connection.url;
      connection.url = "http://127.0.0.1:1";
      const unavailable = new PaperlessDocumentService({ connections: { get: async () => connection } as never,
        credentials, vaults, allowedOrigins: [connection.url] });
      const outageBinding = createNodeMcpBinding({ sessions, credentials: { listByVaults: async () => [] } as never, paperlessService: unavailable });
      expect((await (await outageBinding.fetch(delegatedRequest("search_documents"))).json() as any).error).toBeDefined();
      connection.url = originalUrl;
      const version = selected.versions.at(-1)!;
      const detail = await browse.retrieveDocument(connectionId, selected.id, version.id);
      expect(detail.original.selectable).toBe(true);
      const input = { type: "paperless_document" as const, connection_id: connectionId,
        document_id: selected.id, version_id: version.id, variant: "original" as const,
        expected_checksum: detail.original.checksum };
      await expect(sdk.resources.add(created.session.id, { ...input, expected_checksum: "f".repeat(64) }))
        .rejects.toMatchObject({ status: 409 });
      await expect(new PaperlessConnectionsResource(new Client({ apiKey: "foreign", baseUrl })).searchDocuments(connectionId))
        .rejects.toMatchObject({ status: 404 });
      await expect(new PaperlessConnectionsResource(new Client({ apiKey: "unrelated", baseUrl })).searchDocuments(connectionId))
        .rejects.toMatchObject({ status: 403 });
      await expect(new SessionsResource(new Client({ apiKey: "unrelated", baseUrl })).resources.add(created.session.id, input))
        .rejects.toMatchObject({ status: 403 });
      await expect(sdk.resources.add(created.session.id, { ...input, version_id: 999999999 }))
        .rejects.toMatchObject({ status: 422 });
      const bound = await sdk.resources.add(created.session.id, input);
      expect(bound).toMatchObject({ checksum: detail.original.checksum, version_id: version.id, variant: "original" });
      const sandbox = await sandboxClient.create({ sessionId: created.session.id, environmentId, generation: 1 });
      sandboxId = sandbox.sandboxId;
      await sandbox.close();
      const scope = { tenantId, environmentId, sessionId: created.session.id };
      const provider = new RemoteSandboxProvider({ provider: "opensandbox", image: "ubuntu:22.04", homeDir: "/sandbox",
        work, results: { get: async ({ workId }: { workId: string }) => results.get(workId) ?? null } as never,
        pollMs: 10, timeoutMs: 60_000, supportsBatchWrite: async () => true, findLiveSandbox: async () => null });
      const attached = await provider.attach({ ...scope, handle: { provider: "opensandbox", sandbox_id: sandboxId, generation: 1 } });
      const mounter = new NodeSessionFileMounter({ tenantId, sessionId: created.session.id, sessions,
        files: { list: async () => [], get: async () => null } as never, blobs: new InMemoryBlobStore(),
        paperlessBytes: (resource) => documents.bytes(tenantId, resource) });
      await mounter.sync(attached.executor);
      const mounted = mounter.attachmentManifest();
      expect(mounted).toHaveLength(1);
      const hash = (await attached.executor.execChecked(`sha256sum '${mounted[0]!.path}'`)).trim().split(" ")[0];
      expect(hash).toBe(detail.original.checksum);
      expect(hash).toBe(bound.checksum);
      console.info("Paperless Agent MCP mount evidence", { document_id: selected.id, version_id: version.id,
        variant: "original", checksum: hash, mounted_resources: mounted.length });
      expect(createHash("sha256").update(await documents.bytes(tenantId, bound as never)).digest("hex")).toBe(hash);
    } finally {
      running = false;
      await worker;
      if (sandboxId) await sandboxClient.destroy(sandboxId).catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    }
  }, 120_000);
});

// Only the language model is deterministic; production harness and MCP tools run normally.
async function executeAgentTool(agent: AgentConfig, tools: Awaited<ReturnType<typeof buildTools>>, name: string, input: unknown) {
  let step = 0;
  const model = new MockLanguageModelV3({ doStream: async () => ({ stream: new ReadableStream({ start(controller) {
    const call = step++ === 0;
    if (call) controller.enqueue({ type: "tool-call", toolCallId: "paperless-call", toolName: name, input: JSON.stringify(input) });
    else {
      controller.enqueue({ type: "text-start", id: "done" });
      controller.enqueue({ type: "text-delta", id: "done", delta: "Selection available" });
      controller.enqueue({ type: "text-end", id: "done" });
    }
    controller.enqueue({ type: "finish", finishReason: { unified: call ? "tool-calls" : "stop", raw: call ? "tool_calls" : "stop" },
      usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } });
    controller.close();
  } }) }) });
  const history = new InMemoryHistory();
  const userMessage = { type: "user.message", content: [{ type: "text", text: "Find a source document" }] } as SessionEvent;
  history.append(userMessage);
  const events: SessionEvent[] = [];
  await new DefaultHarness().run({ agent: { ...agent, metadata: { compaction_enabled: false } }, tools, model, userMessage,
    systemPrompt: "Search metadata only", env: {}, runtime: { history, sandbox: {},
      broadcast: (event: SessionEvent) => { events.push(event); history.append(event); },
      broadcastStreamStart: vi.fn(), broadcastChunk: vi.fn(), broadcastStreamEnd: vi.fn(),
      broadcastThinkingStart: vi.fn(), broadcastThinkingChunk: vi.fn(), broadcastThinkingEnd: vi.fn(),
      broadcastToolInputStart: vi.fn(), broadcastToolInputChunk: vi.fn(), broadcastToolInputEnd: vi.fn(), reportUsage: vi.fn(),
    } } as any);
  return events;
}

// Authorization uses real SQLite, ResourceAccessStore and production enforce-mode
// middleware. Session business records remain in the ordinary in-memory test repo.
async function resourceBoundary(tenant: string, session: string, owner: string, kv: InMemoryKvStore) {
  const db = new DatabaseSync(":memory:");
  const statement = (query: string, params: unknown[] = []): SqlStatement => ({
    bind: (...values) => statement(query, values),
    async first<T>() { return (db.prepare(query).get(...params as never[]) as T | undefined) ?? null; },
    async all<T>() { return { results: db.prepare(query).all(...params as never[]) as T[] }; },
    async run() { return { meta: { changes: Number(db.prepare(query).run(...params as never[]).changes) } }; },
  });
  const sql: SqlClient = { prepare: (query) => statement(query), exec: async (query) => { db.exec(query); },
    batch: async (items) => Promise.all(items.map((item) => item.run())) as never };
  db.exec(`CREATE TABLE tenant (id TEXT);
    CREATE TABLE membership (tenant_id TEXT, user_id TEXT, role TEXT);
    CREATE TABLE sessions (id TEXT, tenant_id TEXT, created_by_type TEXT, created_by_id TEXT);`);
  db.prepare("INSERT INTO membership VALUES (?, ?, 'operator'), (?, 'unrelated', 'operator')").run(tenant, owner, tenant);
  db.prepare("INSERT INTO sessions VALUES (?, ?, 'user', ?)").run(session, tenant, owner);
  const store = new ResourceAccessStore(sql, kv);
  await store.ensureSchema();
  await store.setMode(tenant, "enforce");
  await store.setMode("foreign", "enforce");
  await store.register({ tenant_id: tenant, resource_type: "session", resource_id: session,
    owner_type: "user", owner_id: owner, visibility: "private", migration_state: "resolved" });
  return { access: new NodeResourceAccess(store, sql, kv), db };
}

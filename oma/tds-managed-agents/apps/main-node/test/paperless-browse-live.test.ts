import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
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

describe.skipIf(!tokenFile || !sandboxKeyFile)("Paperless browse to external sandbox", () => {
  it("selects through the SDK and Node routes, then mounts the displayed original checksum through the real OpenSandbox worker", async () => {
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
    const credentials = { get: async () => ({ auth: { type: "static_bearer", token } }) } as never;
    const vaults = { list: async () => [{ id: "test-vault" }] } as never;
    const documents = new PaperlessDocumentService({ connections: { get: async (tenant: string, id: string) =>
      tenant === tenantId && id === connectionId ? connection : null } as never,
      credentials, vaults, allowedOrigins: [origin] });
    const kv = new InMemoryKvStore();
    const agents = new AgentService({ repo: new InMemoryAgentRepo(), skillCatalog: kv });
    const agent = await agents.create({ tenantId, input: { name: "Browse input", model: "test", system: "test" } });
    const sessions = new SessionService({ repo: new InMemorySessionRepo(), skillCatalog: kv });
    const environment = { id: environmentId, name: "test", config: { type: "isolated_sandbox" },
      created_at: "2026-11-02T00:00:00Z" } as EnvironmentConfig;
    const created = await sessions.create({ tenantId, agentId: agent.id, environmentId,
      agentSnapshot: agent, environmentSnapshot: environment, createdBy: actor });
    const work = new EnvironmentWorkService({ repo: new InMemoryEnvironmentWorkRepo() });
    const results = new Map<string, SandboxOperationResult>();
    const app = new Hono();
    app.use("/v1/*", async (c, next) => {
      const key = c.req.header("x-api-key");
      c.set("tenant_id" as never, (key === "foreign" ? "foreign" : tenantId) as never);
      c.set("auth_actor" as never, (key === "unrelated" ? { type: "user", id: "unrelated" } : actor) as never);
      await next();
    });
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
      const page = await browse.searchDocuments(connectionId, { text: "OMA", page: 1, page_size: 1 });
      expect(page.count).toBeGreaterThan(0);
      expect(page.results).toHaveLength(1);
      const selected = page.results[0]!;
      const version = selected.versions.at(-1)!;
      const detail = await browse.retrieveDocument(connectionId, selected.id, version.id);
      expect(detail.original.selectable).toBe(true);
      const input = { type: "paperless_document" as const, connection_id: connectionId,
        document_id: selected.id, version_id: version.id, variant: "original" as const,
        expected_checksum: detail.original.checksum };
      await expect(sdk.resources.add(created.session.id, { ...input, expected_checksum: "f".repeat(64) }))
        .rejects.toMatchObject({ status: 409 });
      await expect(new PaperlessConnectionsResource(new Client({ apiKey: "foreign", baseUrl })).searchDocuments(connectionId))
        .rejects.toMatchObject({ status: 403 });
      await expect(new PaperlessConnectionsResource(new Client({ apiKey: "unrelated", baseUrl })).searchDocuments(connectionId))
        .rejects.toMatchObject({ status: 403 });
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
      expect(createHash("sha256").update(await documents.bytes(tenantId, bound as never)).digest("hex")).toBe(hash);
    } finally {
      running = false;
      await worker;
      if (sandboxId) await sandboxClient.destroy(sandboxId).catch(() => undefined);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 120_000);
});

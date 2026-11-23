import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { LocalFsBlobStore } from "@open-managed-agents/blob-store/adapters/local-fs";
import { OpenMA } from "../../../packages/sdk/src/index";
import { ResourceAccessStore } from "../src/lib/resource-access-store";
import { NodeArtifactLibrary } from "../src/lib/node-artifact-library";
import { buildArtifactRoutes } from "../src/routes/artifacts";
import { validateBundleDeclaration, type ArtifactBundleDeclaration } from "../src/lib/node-artifact-bundles";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { AgentService } from "../../../packages/agents-store/src/service";
import { InMemoryAgentRepo } from "../../../packages/agents-store/src/test-fakes";
import { SessionService } from "../../../packages/sessions-store/src/service";
import { InMemorySessionRepo } from "../../../packages/sessions-store/src/test-fakes";
import { InMemoryKvStore } from "../../../packages/kv-store/src/index";
import { EnvironmentWorkService } from "../../../packages/execution-plane/src/environment-work-service";
import { Client } from "../../../packages/sdk/src/client";
import { SessionsResource } from "../../../packages/sdk/src/resources/sessions";
import { buildSessionRoutes } from "../../../packages/http-routes/src/sessions/index";
import { buildEnvironmentWorkerRoutes } from "../src/routes/environment-work";
import { ensureEnvironmentWorkSchema, SqlEnvironmentWorkRepo } from "../src/lib/sql-environment-work-repo";
import { ensureExternalSandboxMonitoringSchema, listIdleExternalSandboxesDueForDestroy, reportExternalSandbox, SandboxOutputProtection } from "../src/lib/sandbox-monitoring";
import { SandboxIdleReaper } from "../src/lib/sandbox-idle-reaper";
import { NodeSessionArtifactStore } from "../src/lib/node-session-artifacts";
import { NodeOutputCollections } from "../src/lib/node-output-collections";
import { NodeArtifactDelivery, type WorkspaceOutputEntry } from "../src/lib/node-artifact-delivery";
import { ensureSchema as ensureEventLogSchema } from "@open-managed-agents/event-log/sql";
import { createBetterSqlite3SqlClient } from "@open-managed-agents/sql-client";
import { nodeOutputsAdapter } from "../src/lib/node-outputs-adapter";
import { OpenShellSessionRunner } from "../../sandbox-worker/src/openshell-session-runner";
import type { ManagedSandboxProvider, SandboxExecutor } from "../../../packages/sandbox/src/types";
import type { EnvironmentConfig } from "../../../packages/api-types/src/types";

import { OpenSandboxSdkClient, OpenSandboxSessionRunner } from "../../sandbox-worker/src/opensandbox-session-runner";

const exec = promisify(execFile);

/** Real SDK HTTP requests and real worker HTTP transfer; only the external sandbox provider is local. */
describe("Session output collection across Node and sandbox-worker", () => {
  it("round-trips binary bytes, idempotent retries and changed revisions with scoped access", async () => {
    const sandboxKeyFile = process.env.OPENSANDBOX_TEST_API_KEY_FILE;
    const sandboxClient = sandboxKeyFile ? new OpenSandboxSdkClient({ url: "http://127.0.0.1:18080", apiKey: (await readFile(sandboxKeyFile, "utf8")).trim(), image: "python:3.12-slim", homeDir: "/sandbox", useServerProxy: false, requestTimeoutSeconds: 30 }) : undefined;
    const external = await sandboxClient?.create({ sessionId: `artifact-${Date.now()}`, environmentId: "env-1", generation: 1 });
    const sandboxId = external?.sandboxId ?? "sandbox-1";
    const providerName = external ? "opensandbox" : "openshell";
    const useDocker = process.env.OMA_TEST_DOCKER_OUTPUTS === "1";
    const root = await realpath(await mkdtemp(join(useDocker ? "/private/tmp" : tmpdir(), "oma-artifact-contract-")));
    const outputRoot = join(root, "outputs");
    const storageRoot = join(root, "node-outputs");
    await mkdir(outputRoot);
    if (useDocker) await chmod(outputRoot, 0o777);
    const expected = new Uint8Array([0, 255, 42, 10]);
    const writeOutput = async (path: string, bytes: Uint8Array) => external ? external.writeFile(`/sandbox/outputs/${path}`, bytes) : writeFile(join(outputRoot, path), bytes);
    if (external) await external.exec("mkdir -p /sandbox/outputs", {});
    await writeOutput("report.bin", expected);
    if (external) await external.exec("ln -s report.bin /sandbox/outputs/link.bin", {});
    else await symlink("report.bin", join(outputRoot, "link.bin"));
    const store = new NodeSessionArtifactStore(storageRoot, { maxBytes: 1024 });
    const dbPath = join(root, "node.sqlite");
    const sql = await createBetterSqlite3SqlClient(dbPath);
    const delivery = new NodeArtifactDelivery(sql);
    await delivery.ensureSchema();
    await ensureEventLogSchema(sql);
    await sql.exec("CREATE TABLE tenant (id TEXT PRIMARY KEY); INSERT INTO tenant VALUES ('tenant-1')");
    await new ResourceAccessStore(sql).ensureSchema();
    const library = new NodeArtifactLibrary(sql, new LocalFsBlobStore({ baseDir: join(root, "blobs") }), store);
    await library.ensureSchema();
    const kv = new InMemoryKvStore();
    const agents = new AgentService({ repo: new InMemoryAgentRepo(), skillCatalog: kv });
    const agent = await agents.create({ tenantId: "tenant-1", input: { name: "Collector", model: "test", system: "test" } });
    const sessions = new SessionService({ repo: new InMemorySessionRepo(), skillCatalog: kv });
    const environment = { id: "env-1", name: "test", config: { type: "isolated_sandbox" }, created_at: "2026-11-02T00:00:00Z" } as EnvironmentConfig;
    const created = await sessions.create({ tenantId: "tenant-1", agentId: agent.id, environmentId: "env-1", agentSnapshot: agent, environmentSnapshot: environment });
    await ensureExternalSandboxMonitoringSchema(sql);
    await ensureEnvironmentWorkSchema(sql, "sqlite");
    await sql.exec("CREATE TABLE sessions (id TEXT, tenant_id TEXT, environment_id TEXT, status TEXT)");
    const scope = { tenantId: "tenant-1", sessionId: created.session.id, environmentId: "env-1", sandboxId, generation: 1 };
    await sql.prepare("INSERT INTO sessions VALUES (?, ?, ?, 'idle')").bind(scope.sessionId, scope.tenantId, scope.environmentId).run();
    await reportExternalSandbox(sql, { ...scope, provider: providerName, image: "test", status: "running" });
    let clockOffset = 0;
    const now = () => Date.now() + clockOffset;
    const protection = new SandboxOutputProtection(sql, now);
    const crypto = { encrypt: async (value: string) => value, decrypt: async (value: string) => value };
    const work = new EnvironmentWorkService({ repo: new SqlEnvironmentWorkRepo(sql, crypto, crypto) });
    const idleScope = { ...scope, provider: providerName };
    const due = () => listIdleExternalSandboxesDueForDestroy(sql, { nowMs: now(), graceMs: 0 });
    const idleTimer = new SandboxIdleReaper({
      graceMs: 0, release: async () => {},
      destroy: async () => { await protection.enqueueIdleDestroy(work, idleScope, "idle-timer"); },
    });
    const tryIdleTimer = () => idleTimer.releaseAfterTurn({ ...scope, ownerToken: "finished-turn" });
    const expectProtected = async () => {
      expect(await due()).toEqual([]);
      await tryIdleTimer();
      expect(await work.poll({ ...scope, workerId: "worker-1", workTypes: ["sandbox.destroy"] })).toBeNull();
    };
    let server: Server | undefined;
    let active: { id: string } | undefined;
    let result: { ok: boolean; text?: string; error?: string } | undefined;
    const containerName = `oma-artifact-${process.pid}-${Date.now()}`;
    if (useDocker) {
      await exec("docker", ["run", "-d", "--rm", "--name", containerName, "--user", "0:0", "-v", `${outputRoot}:/sandbox/outputs`, "--entrypoint", "sleep", "ghcr.io/paperless-ngx/paperless-ngx:3.4.1", "300"]);
    }
    const executor = {
      execChecked: async (command: string) => useDocker
        ? (await exec("docker", ["exec", containerName, "sh", "-c", command], { maxBuffer: 256 * 1024 })).stdout
        : (await exec("sh", ["-c", command], { maxBuffer: 256 * 1024 })).stdout,
    } as SandboxExecutor;
    const provider = {
      name: "openshell",
      attach: async () => ({ handle: { provider: "openshell", sandbox_id: "sandbox-1", generation: 1 }, executor }),
    } as unknown as ManagedSandboxProvider;
    const runWork = async (tenantId: string, sessionId: string, environmentId: string, relativePath: string, maxBytes?: number, workspace?: boolean, fingerprint?: string, collectionId?: string, bundle?: ArtifactBundleDeclaration, maxFiles = 3): Promise<string> => {
      const bundlePlan = bundle ? JSON.stringify({ ...bundle, max_files: maxFiles }) : undefined;
      const queued = await work.enqueueSandboxCollectOutput({ tenantId, sessionId, environmentId, operationId: `op-${Date.now()}-${Math.random()}`, sandboxId, provider: providerName, generation: 1, relativePath, maxBytes: maxBytes ?? (bundle || relativePath === "existing.zip" ? 1024 : 4), workspace, fingerprint, collectionId, bundlePlan });
      if (collectionId) await expectProtected();
      const polled = await work.poll({ tenantId, environmentId, workerId: "worker-1", workTypes: ["sandbox.collect_output"] });
      expect(polled?.id).toBe(queued.id);
      const acknowledged = await work.acknowledge({ tenantId, environmentId, workId: queued.id, workerId: "worker-1" });
      await work.heartbeat({ tenantId, environmentId, workId: queued.id, workerId: "worker-1",
        leaseEpoch: acknowledged.lease_epoch, expectedLastHeartbeat: "NO_HEARTBEAT" });
      active = { id: queued.id };
      if (collectionId) await expectProtected();
      result = undefined;
      const runner = sandboxClient ? new OpenSandboxSessionRunner({ client: sandboxClient, controlPlaneUrl: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, environmentKey: "env-key", workerName: "worker-1", image: "python:3.12-slim", outputRoot: "/sandbox/outputs", maxOutputBytes: 1024 }) : new OpenShellSessionRunner({ provider, controlPlaneUrl: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, environmentKey: "env-key", workerName: "worker-1", image: useDocker ? "docker-test" : "local-test", outputRoot: useDocker ? "/sandbox/outputs" : outputRoot, maxOutputBytes: 1024 });
      const handle = await runner.open({ work: { ...polled!, lease_epoch: acknowledged.lease_epoch, state: "active" }, workerId: "worker-1", signal: new AbortController().signal });
      const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
      try { await handle.runInput(input!, new AbortController().signal); }
      catch (error) { throw new Error(result?.error ?? (error instanceof Error ? error.message : String(error))); }
      finally {
        await handle.close();
        await work.stop({ tenantId, environmentId, workId: queued.id, force: true });
      }
      return result?.text ?? "";
    };
    let inventoryGate: { started(): void; release: Promise<void> } | undefined;
    let onManualCollectionStarted: (() => void) | undefined;
    const collections = new NodeOutputCollections(storageRoot, {
      protection,
      bundles: {
        delivery,
        transfer: async ({ scope, declaration, maxBytes, maxFiles, collectionId }) => {
          const id = await runWork(scope.tenantId, scope.sessionId, scope.environmentId, declaration.name,
            maxBytes, true, undefined, collectionId, declaration, maxFiles);
          const artifact = (await store.list(scope.tenantId, scope.sessionId)).find((row) => row.id === id);
          if (!artifact) throw new Error("Worker reported no complete Bundle");
          return artifact;
        },
      },
      inventory: async (scope, _timeout, _signal, collectionId) => {
        const gate = inventoryGate;
        gate?.started();
        await gate?.release;
        const entries = JSON.parse(await runWork(scope.tenantId, scope.sessionId, scope.environmentId, "__oma_inventory__",
          undefined, undefined, undefined, collectionId));
        await reportExternalSandbox(sql, { ...idleScope, image: "test", status: "running" });
        await expectProtected();
        return entries;
      },
      collect: async (scope, relativePath, _timeout, _signal, maxBytes, collectionId) => {
        const id = await runWork(scope.tenantId, scope.sessionId, scope.environmentId, relativePath, maxBytes,
          undefined, undefined, collectionId);
        await expectProtected();
        const artifact = (await store.list(scope.tenantId, scope.sessionId)).find((row) => row.id === id);
        if (!artifact) throw new Error("Worker reported no complete artifact");
        return artifact;
      },
    }, { max_files: 3, max_file_bytes: 1024, max_total_bytes: 1024, timeout_ms: 10_000, retries: 0 });
    const app = new Hono();
    app.use("/v1/*", async (c, next) => {
      const key = c.req.header("x-api-key");
      c.set("tenant_id" as never, (key === "other" ? "tenant-2" : "tenant-1") as never);
      c.set("auth_actor" as never, { type: "api_key", id: key } as never);
      await next();
    });
    app.route("/v1/sessions", buildSessionRoutes({
      services: { sessions, agents, kv } as never,
      router: {} as never,
      outputs: nodeOutputsAdapter(storageRoot, store, collections, delivery),
      listArtifactDeliveries: (scope) => delivery.list(scope, { sandboxId, generation: 1 }),
      sessionOutputsCapability: async () => ({ mode: "collectable", path: outputRoot }),
      authorizeSession: async ({ actor }) => actor?.id === "operator",
      collectOutputDirectory: ({ tenantId, sessionId, environmentId }) => {
        const pending = collections.collect({ tenantId, sessionId, environmentId, sandboxId, generation: 1 }, "manual");
        onManualCollectionStarted?.();
        return pending;
      },
      collectOutput: async ({ tenantId, sessionId, environmentId, relativePath, workspace, responseSeq, attachToResponseSeq }) => {
        const collectScope = { tenantId, sessionId, environmentId, sandboxId, generation: 1 };
        return protection.run(collectScope, 10_000, (collectionId) => {
          const transfer = async (fingerprint?: string, bundle?: ArtifactBundleDeclaration) => {
            const id = await runWork(tenantId, sessionId, environmentId, relativePath, undefined, workspace, fingerprint, collectionId, bundle);
            const artifact = (await store.list(tenantId, sessionId)).find((row) => row.id === id);
            if (!artifact) throw new Error("Worker reported no complete artifact");
            return artifact;
          };
          return workspace ? delivery.collect(collectScope, { path: relativePath, responseSeq, attachToResponseSeq }, transfer) : transfer();
        });
      },
    }));
    app.route("/v1", buildArtifactRoutes({
      library,
      getReadableSession: (tenantId, sessionId) => sessions.get({ tenantId, sessionId }),
      accessContext: async (tenantId, actor) => actor?.id === "operator" ? {
        tenantId, role: "operator", principal: { type: "api_key", id: actor.id },
      } : null,
    }));
    let interruptTransfer = false;
    app.use("/v1/environments/:environmentId/work/:workId/artifact/chunk", (c, next) =>
      interruptTransfer ? c.json({ error: "test interrupted transfer" }, 503) : next());
    app.route("/v1/environments", buildEnvironmentWorkerRoutes({
      work,
      authenticate: async ({ environmentId, apiKey }) => environmentId === "env-1" && apiKey === "env-key" ? { tenantId: "tenant-1" } : null,
      reportSandbox: async () => {}, reportWorkFailure: async () => {},
      reportSandboxOperationResult: async (input) => { result = { ok: input.ok, text: input.resultText ?? undefined, error: input.errorText ?? undefined }; },
      artifactTransfer: {
        authorize: (input) => protection.authorizeTransfer(input),
        begin: (input) => store.begin(input, input.maxBytes), append: (input) => store.append(input, input.offset, input.bytes), complete: (input) => store.complete(input),
      },
    }));
    try {
      server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const sdk = new SessionsResource(new Client({ apiKey: "operator", baseUrl }));
      const first = await sdk.outputs.collect(created.session.id, { relative_path: "report.bin" });
      expect(first).toMatchObject({ size_bytes: 4, sha256: "f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e", collection_status: "complete" });
      expect(Date.parse(first.expires_at!) - Date.parse(first.collected_at!)).toBe(72 * 60 * 60 * 1000);
      expect(new Uint8Array(await (await sdk.outputs.downloadArtifact(created.session.id, first.id)).arrayBuffer())).toEqual(expected);
      expect((await sdk.outputs.collect(created.session.id, { relative_path: "report.bin" })).id).toBe(first.id);
      await writeOutput("report.bin", new Uint8Array([9, 8, 7]));
      const revision = await sdk.outputs.collect(created.session.id, { relative_path: "report.bin" });
      expect(revision.id).not.toBe(first.id);
      expect((await sdk.outputs.list(created.session.id)).artifacts).toHaveLength(2);
      await writeOutput("oversized.bin", new Uint8Array(1025));
      const directory = await sdk.outputs.collectDirectory(created.session.id);
      expect(directory).toMatchObject({ status: "partial", discovered_count: 3, collected_count: 1, sandbox_unavailable: false });
      expect(directory.files).toEqual(expect.arrayContaining([
        expect.objectContaining({ relative_path: "link.bin", status: "failed" }),
        expect.objectContaining({ relative_path: "oversized.bin", status: "skipped" }),
        expect.objectContaining({ relative_path: "report.bin", status: "complete" }),
      ]));
      expect((await sdk.outputs.list(created.session.id)).collection?.status).toBe("partial");
      await expect(sdk.outputs.collect(created.session.id, { relative_path: "oversized.bin" })).rejects.toMatchObject({ status: 413 });
      expect((await sdk.outputs.list(created.session.id)).artifacts).toHaveLength(2);
      for (const path of ["link.bin", "../report.bin"]) await expect(sdk.outputs.collect(created.session.id, { relative_path: path })).rejects.toMatchObject({ status: path.startsWith("..") ? 400 : 502 });
      await expect(new SessionsResource(new Client({ apiKey: "viewer", baseUrl })).outputs.collect(created.session.id, { relative_path: "report.bin" })).rejects.toMatchObject({ status: 403 });
      await expect(new SessionsResource(new Client({ apiKey: "viewer", baseUrl })).outputs.collectDirectory(created.session.id)).rejects.toMatchObject({ status: 403 });
      await expect(new SessionsResource(new Client({ apiKey: "other", baseUrl })).outputs.downloadArtifact(created.session.id, first.id)).rejects.toMatchObject({ status: 404 });
      // Re-scan a small file, then grow it before the worker begins its real HTTP transfer.
      await writeOutput("grown.bin", new Uint8Array([1]));
      const grown = new NodeOutputCollections(storageRoot, {
        inventory: async () => {
          await writeOutput("grown.bin", new Uint8Array([1, 2, 3]));
          return [{ relative_path: "grown.bin", size_bytes: 1 }];
        },
        collect: async (scope, path, _timeout, _signal, maxBytes) => {
          const id = await runWork(scope.tenantId, scope.sessionId, scope.environmentId, path, maxBytes);
          return (await store.list(scope.tenantId, scope.sessionId)).find((a) => a.id === id)!;
        },
      }, { max_total_bytes: 2, max_file_bytes: 4, retries: 0 });
      const growthReport = await grown.collect({ tenantId: "tenant-1", sessionId: created.session.id, environmentId: "env-1", sandboxId, generation: 1 }, "manual");
      expect(growthReport).toMatchObject({ status: "failed", collected_bytes: 0, collected_count: 0,
        files: [{ relative_path: "grown.bin", status: "failed", error: expect.stringContaining("limit") }] });
      expect((await sdk.outputs.list(created.session.id)).artifacts?.map((a) => a.relative_path)).not.toContain("grown.bin");
      expect(await sdk.outputs.downloadArtifact(created.session.id, first.id).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b))).toEqual(expected);
      const workspacePath = "session/outputs/workflow.docx";
      if (external) await external.writeFile(`/sandbox/${workspacePath}`, expected);
      else if (useDocker) {
        await exec("docker", ["exec", containerName, "sh", "-c", "mkdir -p /sandbox/session/outputs && printf '\\000\\377\\052\\012' >/sandbox/session/outputs/workflow.docx"]);
      } else {
        await mkdir(join(root, "session", "outputs"), { recursive: true });
        await writeFile(join(root, workspacePath), expected);
      }
      const workspaceArtifact = await sdk.outputs.collect(created.session.id, { relative_path: workspacePath, scope: "workspace" });
      expect(workspaceArtifact.relative_path).toBe(workspacePath);
      expect(new Uint8Array(await (await sdk.outputs.downloadArtifact(created.session.id, workspaceArtifact.id)).arrayBuffer())).toEqual(expected);
      await expect(sdk.outputs.collect(created.session.id, { relative_path: workspacePath, scope: "outputs", response_seq: 1 })).rejects.toMatchObject({ status: 400 });
      await delivery.declare(scope, 1, workspacePath);
      expect(await new NodeArtifactDelivery(sql).declaredPaths(scope, 1)).toEqual([workspacePath]);
      expect(await delivery.declaredPaths({ ...scope, generation: 2 }, 1)).toEqual([]);
      const inventory = JSON.parse(await runWork(scope.tenantId, scope.sessionId, scope.environmentId, "__oma_inventory__", undefined, true)) as WorkspaceOutputEntry[];
      const candidate = inventory.find((entry) => entry.relative_path === workspacePath)!;
      await delivery.record(scope, 2, workspacePath, false, candidate);
      await delivery.record({ ...scope, generation: 2 }, 3, workspacePath, false, candidate);
      await delivery.record(scope, 4, workspacePath, true, undefined, "Declared file not found");
      const exact = await sdk.outputs.collect(scope.sessionId, { relative_path: workspacePath, scope: "workspace", response_seq: 2 });
      expect(exact.id).toBe(workspaceArtifact.id);
      expect((await sdk.outputs.list(scope.sessionId)).deliveries).toContainEqual(expect.objectContaining({ response_seq: 2, artifact_id: exact.id }));
      for (const response_seq of [3, 4]) {
        await expect(sdk.outputs.collect(scope.sessionId, { relative_path: workspacePath, scope: "workspace", response_seq })).rejects.toMatchObject({ status: 409 });
      }
      const bundleDirectory = "outputs/site";
      if (external) await external.exec("mkdir -p /sandbox/outputs/site/assets", {});
      else await mkdir(join(outputRoot, "site", "assets"), { recursive: true });
      const html = Buffer.from('<script src="assets/app.js"></script>');
      const js = Buffer.from('console.log("Hello");');
      await writeOutput("site/index.html", html);
      await writeOutput("site/assets/app.js", js);
      const zipName = "site.zip";
      const manifest = { members: [
        { path: "assets/app.js", size_bytes: js.length }, { path: "index.html", size_bytes: html.length },
      ], entry_path: "index.html" };
      const declare = async (seq: number, declaration: ArtifactBundleDeclaration) => {
        const bundle = validateBundleDeclaration(declaration, 3);
        await delivery.declare(scope, seq, bundle.name, bundle);
        await delivery.record(scope, seq, bundle.name, true, undefined, undefined, bundle);
      };
      const startTurn = (seq: number) => sql.prepare(`INSERT INTO session_events
        (session_id, seq, type, data, ts, processed_at, session_thread_id)
        VALUES (?, ?, 'user.message', '{}', 1, 1, 'sthr_primary')`).bind(scope.sessionId, seq).run();
      await startTurn(4);
      await declare(5, { name: zipName, directory: bundleDirectory, entry_path: "index.html" });
      const collect = (relative_path: string, response_seq: number) => sdk.outputs.collect(scope.sessionId, {
        relative_path, scope: "workspace", response_seq,
      });
      interruptTransfer = true;
      try {
        await expect(collect(zipName, 5)).rejects.toMatchObject({ status: 502, message: expect.stringContaining("test interrupted transfer") });
        const outputs = await sdk.outputs.list(scope.sessionId);
        expect(outputs.artifacts?.some((artifact) => artifact.filename === zipName)).toBe(false);
        expect(outputs.deliveries?.find((row) => row.response_seq === 5)?.artifact_id).toBeUndefined();
      } finally { interruptTransfer = false; }
      // A background scan already holding the collection lease must not
      // satisfy the manual request, since the scan omits pending Bundles.
      let markAutomaticStarted!: () => void;
      let releaseAutomatic!: () => void;
      const automaticStarted = new Promise<void>((resolve) => { markAutomaticStarted = resolve; });
      const release = new Promise<void>((resolve) => { releaseAutomatic = resolve; });
      inventoryGate = { started: markAutomaticStarted, release };
      const automatic = collections.collect(scope, "turn-complete");
      await automaticStarted;
      const manualStarted = new Promise<void>((resolve) => { onManualCollectionStarted = resolve; });
      const manual = sdk.outputs.collectDirectory(scope.sessionId);
      await manualStarted;
      onManualCollectionStarted = undefined;
      inventoryGate = undefined;
      releaseAutomatic();
      const [background, batch] = await Promise.all([automatic, manual]);
      expect(background.reason).toBe("turn-complete");
      expect(background.files.some((file) => file.relative_path === zipName)).toBe(false);
      expect(batch.reason).toBe("manual");
      expect(batch.files).toContainEqual(expect.objectContaining({ relative_path: zipName, status: "complete" }));
      expect(batch.files.some((file) => file.relative_path.startsWith("site/"))).toBe(false);
      expect(batch.files).toContainEqual(expect.objectContaining({
        relative_path: "report.bin", status: "skipped", error: "file count limit exceeded",
      }));
      const bundleId = batch.files.find((file) => file.relative_path === zipName)?.artifact_id;
      const bundle = (await sdk.outputs.list(scope.sessionId)).artifacts?.find((artifact) => artifact.id === bundleId)!;
      expect((await collect(zipName, 5)).id).toBe(bundle.id);
      expect(bundle).toMatchObject({ kind: "bundle", filename: zipName, bundle: manifest });
      const response = await sdk.outputs.downloadArtifact(scope.sessionId, bundle.id);
      expect(response.headers.get("content-disposition")).toContain(zipName);
      expect(response.headers.get("content-type")).toBe("application/zip");
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(unzipSync(bytes)).toEqual({ "assets/app.js": new Uint8Array(js), "index.html": new Uint8Array(html) });
      expect((await sdk.outputs.list(scope.sessionId)).deliveries?.filter((row) => row.response_seq === 5))
        .toEqual([expect.objectContaining({ path: zipName, kind: "bundle", artifact_id: bundle.id })]);
      const repeatedBatch = await sdk.outputs.collectDirectory(scope.sessionId);
      expect(repeatedBatch.files.some((file) => file.relative_path === zipName || file.relative_path.startsWith("site/"))).toBe(false);
      await startTurn(6);
      const laterBatch = await sdk.outputs.collectDirectory(scope.sessionId);
      expect(laterBatch.files).toContainEqual(expect.objectContaining({ relative_path: "site/index.html" }));
      const operator = new OpenMA({ apiKey: "operator", baseUrl });
      const saved = await operator.artifacts.save(scope.sessionId, bundle.id);
      expect(saved).toMatchObject({ kind: "bundle", filename: zipName, bundle: manifest });
      expect((await operator.artifacts.list()).data).toEqual([saved]);
      expect(new Uint8Array(await (await operator.artifacts.download(saved.id)).arrayBuffer())).toEqual(bytes);

      await writeOutput("existing.zip", bytes);
      const { id: plainId } = await sdk.outputs.collect(scope.sessionId, { relative_path: "existing.zip" });
      expect(new Uint8Array(await (await sdk.outputs.downloadArtifact(scope.sessionId, plainId)).arrayBuffer())).toEqual(bytes);
      expect((await sdk.outputs.list(scope.sessionId)).artifacts?.find((artifact) => artifact.id === plainId)?.bundle).toBeUndefined();
      await expect(declare(6, { name: "unsafe.zip", members: ["../outside"] })).rejects.toThrow("Invalid or duplicate Bundle members");
      await declare(7, { name: "missing.zip", members: ["outputs/site/index.html", "missing.js"] });
      await expect(collect("missing.zip", 7)).rejects.toMatchObject({ status: 502 });
      await declare(8, { name: "linked.zip", members: ["outputs/link.bin"] });
      await expect(collect("linked.zip", 8)).rejects.toMatchObject({ status: 502 });
      await writeOutput("large-bundle-member.bin", new Uint8Array(1025));
      await declare(9, { name: "oversized.zip", members: ["outputs/large-bundle-member.bin"] });
      await expect(collect("oversized.zip", 9)).rejects.toMatchObject({ status: 413 });
      expect((await sdk.outputs.list(scope.sessionId)).artifacts?.filter((artifact) => artifact.kind === "bundle")).toEqual([bundle]);

      const deniedWorker = await fetch(`${baseUrl}/v1/environments/env-1/work/${active!.id}/artifact/complete`, { method: "POST", headers: { "x-api-key": "env-key", "anthropic-worker-id": "worker-1", "oma-worker-name": "worker-1", "oma-lease-epoch": "999" } });
      expect(deniedWorker.status).toBe(403);
      expect(await due()).toEqual([expect.objectContaining(scope)]);
      // Simulate a stopped Node process by leaving the collection unsettled.
      // An independently reopened database must honor its persisted deadline.
      const reopened = await createBetterSqlite3SqlClient(dbPath);
      const restarted = new SandboxOutputProtection(reopened, now);
      let releaseAbandoned!: () => void;
      let resolveWorkId!: (id: string) => void;
      const queuedWorkId = new Promise<string>((resolve) => { resolveWorkId = resolve; });
      const abandoned = protection.run(scope, 10_000, async (collectionId) => {
        const queued = await work.enqueueSandboxCollectOutput({
          ...idleScope, relativePath: "report.bin", collectionId, operationId: "abandoned",
        });
        resolveWorkId(queued.id);
        await new Promise<void>((resolve) => { releaseAbandoned = resolve; });
      });
      const abandonedId = await queuedWorkId;
      try {
        expect(await restarted.enqueueIdleDestroy(work, idleScope, "idle-reconcile")).toBe(false);
        const acknowledged = await work.acknowledge({ ...scope, workId: abandonedId, workerId: "worker-1" });
        await work.heartbeat({ ...scope, workId: abandonedId, workerId: "worker-1",
          leaseEpoch: acknowledged.lease_epoch, expectedLastHeartbeat: "NO_HEARTBEAT" });
        const staleWorkerRequest = () => fetch(`${baseUrl}/v1/environments/env-1/work/${abandonedId}/artifact/begin`, {
          method: "POST", headers: { "content-type": "application/json", "x-api-key": "env-key", "anthropic-worker-id": "worker-1",
            "oma-worker-name": "worker-1", "oma-lease-epoch": String(acknowledged.lease_epoch) },
          body: JSON.stringify({ size: 4, sha256: first.sha256 }),
        });
        expect((await staleWorkerRequest()).status).toBe(200);
        clockOffset = 10_001;
        expect(await due()).toEqual([expect.objectContaining(scope)]);
        expect((await staleWorkerRequest()).status).toBe(403);
      } finally {
        releaseAbandoned();
        await abandoned;
      }
      // Persist the claim even if the queue write fails. On restart the
      // reconciler resumes it and the SDK receives the ordinary no-live outcome.
      await expect(protection.enqueueIdleDestroy({
        enqueueSandboxDestroy: async () => { throw new Error("queue unavailable"); },
      }, idleScope, "idle-timer")).rejects.toThrow("queue unavailable");
      await expect(sdk.outputs.collect(scope.sessionId, { relative_path: "report.bin" })).rejects.toMatchObject({
        status: 409, message: expect.stringContaining("idle cleanup"),
      });
      await expect(sdk.outputs.collectDirectory(scope.sessionId)).resolves.toMatchObject({
        status: "failed", sandbox_unavailable: true, error: expect.stringContaining("idle cleanup"),
      });
      const candidates = await listIdleExternalSandboxesDueForDestroy(reopened, { nowMs: now(), graceMs: 0 });
      expect(candidates).toEqual([expect.objectContaining(scope)]);
      for (const candidate of candidates) await restarted.enqueueIdleDestroy(work, candidate, "idle-reconcile");
      await tryIdleTimer();
      const destroy = await work.poll({ ...scope, workerId: "worker-1", workTypes: ["sandbox.destroy"] });
      expect(destroy?.data).toMatchObject({ type: "sandbox.destroy", sandbox_id: sandboxId, generation: 1 });
      await work.acknowledge({ ...scope, workId: destroy!.id, workerId: "worker-1" });
      expect(await work.poll({ ...scope, workerId: "worker-2", workTypes: ["sandbox.destroy"] })).toBeNull();
      const previous = { ...idleScope, sandboxId: `${sandboxId}-previous`, generation: 2 };
      const replacement = { ...idleScope, sandboxId: `${sandboxId}-replacement`, generation: 3 };
      await reportExternalSandbox(sql, { ...previous, image: "test", status: "running" });
      await restarted.run(previous, 10_000, async () => {
        await reportExternalSandbox(sql, { ...replacement, image: "test", status: "running" });
        await expect(restarted.enqueueIdleDestroy(work, replacement, "idle-reconcile")).resolves.toBe(true);
      });
      expect((await work.poll({ ...scope, workerId: "worker-2", workTypes: ["sandbox.destroy"] }))?.data)
        .toMatchObject({ type: "sandbox.destroy", sandbox_id: replacement.sandboxId, generation: 3 });
    } finally {
      await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
      if (useDocker) await exec("docker", ["rm", "-f", containerName]).catch(() => undefined);
      if (external) { await external.close(); await sandboxClient!.destroy(sandboxId); }
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});

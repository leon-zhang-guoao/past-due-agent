import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { buildSessionRoutes } from "../../../packages/http-routes/src/sessions/index";
import type { SessionRoutesDeps } from "../../../packages/http-routes/src/sessions/index";
import type { RouteServices } from "../../../packages/http-routes/src/types";
import type { SessionRouter } from "../../../packages/session-runtime/src/router";
import type { SessionRow } from "../../../packages/sessions-store/src/types";
import { SessionService } from "../../../packages/sessions-store/src/service";
import { InMemorySessionRepo } from "../../../packages/sessions-store/src/test-fakes";
import { AgentService } from "../../../packages/agents-store/src/service";
import { InMemoryAgentRepo } from "../../../packages/agents-store/src/test-fakes";
import { InMemoryKvStore } from "../../../packages/kv-store/src/index";
import { buildTrajectory } from "../../../packages/eval-core/src/trajectory/build";
import { NodeSessionRouter } from "../src/lib/node-session-router";
import { InProcessEventStreamHub } from "../src/lib/event-stream-hub";
import { createModelRequestObserver } from "../../agent/src/harness/shared/model-request-observer";
import { ensureSessionExecutionInputSchema, SqlSessionExecutionInputQueue } from "../src/lib/node-session-execution-runner.js";
import { copySessionEventPrefix, removeSessionEventLog } from "../src/lib/node-session-branching.js";
import { SessionFileInputStore } from "../src/lib/session-file-input-store.js";
import { SessionFileQuotaService } from "../src/lib/session-file-quota-service.js";
import { createInMemoryFileService } from "@open-managed-agents/files-store/test-fakes";
import type { AgentConfig, EnvironmentConfig, SessionEvent } from "../../../packages/api-types/src/types";
import { generateEventId } from "@open-managed-agents/shared";
import type { SessionUserEvent } from "../../../packages/sdk/src/resources/sessions";
import { Client } from "../../../packages/sdk/src/client";
import { SessionsResource } from "../../../packages/sdk/src/resources/sessions";
import { PaperlessDocumentService } from "../src/lib/paperless-document.js";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeSessionArtifactStore } from "../src/lib/node-session-artifacts";
import { NodeSessionBranchBaselineStore } from "../src/lib/node-session-branch-baseline";
import { hasIterationBaselineMarker, materializeIterationBaseline } from "../src/lib/node-session-branch-mounter.js";
import { NodeArtifactLibrary } from "../src/lib/node-artifact-library";
import { LocalFsBlobStore } from "@open-managed-agents/blob-store/adapters/local-fs";
import { NodeResourceAccess } from "../src/lib/resource-access";
import { ResourceAccessStore } from "../src/lib/resource-access-store";
import { nodeOutputsAdapter } from "../src/lib/node-outputs-adapter";
import { PaperlessPublicationService, validatePublication } from "../src/lib/paperless-publication";
import { PaperlessConnectionStore } from "../src/lib/paperless-connection-store";
import { BetterSqlite3SqlClient } from "@open-managed-agents/sql-client/adapters/better-sqlite3";
import { ensureSchema, SqlEventLog } from "@open-managed-agents/event-log/sql";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { serve } from "@hono/node-server";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { EnvironmentWorkService } from "../../../packages/execution-plane/src/environment-work-service";
import { InMemoryEnvironmentWorkRepo } from "../../../packages/execution-plane/src/test-fakes";
import { buildEnvironmentWorkerRoutes } from "../src/routes/environment-work";
import { OpenSandboxSdkClient, OpenSandboxSessionRunner } from "../../sandbox-worker/src/opensandbox-session-runner";
import { createAuthMiddleware } from "@open-managed-agents/auth";
import { zipSync } from "fflate";
import { writeBranchBaselineOnce } from "../../../packages/cli/src/bridge/lib/session-cwd.js";

async function fixture(extra: Partial<SessionRoutesDeps> = {}, realAuth = false,
  eventReader?: (sessionId: string, options?: Parameters<SessionRouter["getEvents"]>[1]) => ReturnType<SessionRouter["getEvents"]>,
  trajectoryEvents: SessionEvent[] = [],
  routerFactory?: (sessionId: string) => SessionRouter) {
  const kv = new InMemoryKvStore();
  const agents = new AgentService({ repo: new InMemoryAgentRepo(), skillCatalog: kv });
  const agent = await agents.create({ tenantId: "tenant", input: { name: "SDK Agent", model: "test", system: "test" } });
  const environment = { id: "env", name: "test", config: { type: "cloud" }, created_at: "2026-10-01T00:00:00Z" } as EnvironmentConfig;
  const sessions = new SessionService({ repo: new InMemorySessionRepo(), skillCatalog: kv });
  const created = await sessions.create({ tenantId: "tenant", agentId: agent.id, environmentId: "env", title: "SDK target", agentSnapshot: agent, environmentSnapshot: environment });
  const streamEvents = vi.fn<SessionRouter["streamEvents"]>(async (_id, options) => ({
    close() {},
    async *[Symbol.asyncIterator]() {
      // Deterministic execution adapter applies the real SSE route's parsed options.
      const events = [
        { type: "agent.message", seq: 1, content: [{ type: "text", text: "old" }] },
        { type: "agent.message", seq: 2, content: [{ type: "text", text: "new" }] },
        { type: "agent.message_chunk", seq: 3, delta: "chunk" },
      ];
      if (options?.replay || options?.lastEventId !== undefined) {
        for (const event of events) {
          if (event.seq <= (options.lastEventId ?? 0)) continue;
          if (event.type === "agent.message_chunk" && !options.include?.includes("chunks")) continue;
          yield { data: JSON.stringify(event) };
        }
      }
    },
  }));
  const appendEvent = vi.fn<SessionRouter["appendEvent"]>(async () => ({ status: 202, body: "{}" }));
  const branchEvents = [
    { type: "user.message", seq: 1, content: [{ type: "text", text: "start" }] },
    { type: "agent.tool_use", seq: 2, id: "tool-1", name: "bash", input: {} },
    { type: "agent.tool_result", seq: 3, tool_use_id: "tool-1", output: "done" },
    { type: "agent.message", seq: 4, content: [{ type: "text", text: "response" }] },
    { type: "session.status_idle", seq: 5 },
    { type: "user.message", seq: 6, content: [{ type: "text", text: "later" }] },
  ];
  const getEvents = vi.fn<SessionRouter["getEvents"]>(async (_id, options) => {
    if (eventReader) return eventReader(_id, options);
    const events = branchEvents.filter((event) => event.seq <= (options?.limit ?? 100));
    return { data: events as never, has_more: false };
  });
  const getPending = vi.fn<SessionRouter["getPending"]>((...args) => NodeSessionRouter.prototype.getPending.call({} as NodeSessionRouter, ...args));
  const defaultRouter = {
    streamEvents, appendEvent, getPending, getEvents,
    init: async () => {},
    getFullStatus: async () => null,
    getTrajectory: (session, helpers) => buildTrajectory(session, {
      fetchAllEvents: async () => trajectoryEvents, fetchFullStatus: async () => null,
      fetchEnvironmentConfig: helpers.fetchEnvironmentConfig,
    }),
  } as SessionRouter;
  const router = routerFactory?.(created.session.id) ?? defaultRouter;
  const services = { sessions, agents, kv } as RouteServices;
  const app = new Hono();
  if (realAuth) app.use("*", createAuthMiddleware({ disabled: false,
    resolveApiKey: async (key) => key === "fixture" ? { tenantId: "tenant", apiKeyId: "key-allowed", apiKeyName: "Fixture" } : null,
    resolveSession: async () => null, defaultTenantForUser: async () => null,
    hasMembership: async () => false, ensureTenantForUser: async () => "tenant",
  }));
  else app.use("*", async (c, next) => { c.set("tenant_id" as never, "tenant" as never); c.set("auth_actor" as never, { type: "user", id: "allowed" } as never); await next(); });
  app.route("/v1/sessions", buildSessionRoutes({ services, router, loadEnvironment: async () => environment, ...extra }));
  const client = new Client({ apiKey: "test", baseUrl: "http://oma.test", fetch: (input, init) => app.request(input as string, init) });
  return { sdk: new SessionsResource(client), sessions, agents, agent, environment, id: created.session.id, streamEvents, appendEvent, getPending, app };
}

function sqliteQuotaClient(db: DatabaseSync): BetterSqlite3SqlClient {
  return new BetterSqlite3SqlClient({
    prepare: (query) => {
      const statement = db.prepare(query);
      return {
        run: (...args: unknown[]) => { const result = statement.run(...args as SQLInputValue[]); return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid }; },
        get: (...args: unknown[]) => statement.get(...args as SQLInputValue[]),
        all: (...args: unknown[]) => statement.all(...args as SQLInputValue[]),
      };
    },
    exec: (query) => db.exec(query),
    transaction: <T extends (...args: unknown[]) => unknown>(fn: T) => {
      const run = ((...args: unknown[]) => fn(...args)) as T;
      return Object.assign(run, { deferred: run, immediate: run, exclusive: run });
    },
  });
}

describe("SDK Session contract against Node-mounted Hono routes", () => {
  it("stages branch bundle files once and preserves workspace edits on runtime recovery", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-branch-runtime-"));
    try {
      const baseline = [{ path: "project/main.py", content: Buffer.from("original").toString("base64"), encoding: "base64" as const }];
      await writeBranchBaselineOnce(root, baseline);
      await writeFile(join(root, "project/main.py"), "agent edits");
      await writeBranchBaselineOnce(root, baseline);
      expect(await readFile(join(root, "project/main.py"), "utf8")).toBe("agent edits");
      const invalidRoot = join(root, "invalid");
      await expect(writeBranchBaselineOnce(invalidRoot, [{ path: "../escape", content: "eA==", encoding: "base64" }])).rejects.toThrow("unsafe workspace path");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("creates a pinned Session Branch from exactly the selected completed response", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const sql = sqliteQuotaClient(db);
      await ensureSchema(sql);
      await ensureSessionExecutionInputSchema(sql);
      const events = [
        { type: "user.message", content: [{ type: "text", text: "start" }] },
        { type: "agent.tool_use", id: "tool-1", name: "bash", input: {} },
        { type: "agent.tool_result", tool_use_id: "tool-1", output: "done" },
        { type: "agent.message", content: [{ type: "text", text: "response" }] },
        { type: "session.status_idle" },
        { type: "user.message", content: [{ type: "text", text: "later" }] },
      ] as SessionEvent[];
      const f = await fixture({
        copyBranchEventPrefix: (input) => copySessionEventPrefix(sql, input),
        removeBranchEvents: ({ branchSessionId }) => removeSessionEventLog(sql, branchSessionId),
      }, false, async (sessionId, options) => {
        const log = new SqlEventLog(sql, sessionId, () => {});
        const data = await log.getEventsAsync(options?.afterSeq);
        const limited = data.slice(0, options?.limit ?? 100);
        return { data: limited as never, has_more: data.length > limited.length };
      });
      // Populate the source event log after fixture allocates its Session id.
      const scopedLog = new SqlEventLog(sql, f.id, () => {});
      for (const event of events) await scopedLog.appendAsync(event);
      const sourceBefore = await scopedLog.getEventsAsync();
      const branched = await f.sdk.createBranch(f.id, 4);
      expect(branched.branch).toEqual({ source_session_id: f.id, source_response_seq: 4 });
      expect(branched.agent_id).toBe(f.agent.id);
      expect(branched.environment_id).toBe("env");
      const branchRow = await f.sessions.get({ tenantId: "tenant", sessionId: branched.id });
      expect(branchRow?.agent_snapshot).toEqual(f.agent);
      expect(branchRow?.environment_snapshot).toEqual(f.environment);
      expect(branched.metadata?.branch).toEqual({ source_session_id: f.id, source_response_seq: 4 });
      expect(branched.metadata?.internal).toBeUndefined();
      expect(await f.sdk.branches(f.id, 4)).toEqual({ data: [expect.objectContaining({
        id: branched.id, source_response_seq: 4, title: "Branch of SDK target",
      })] });
      const branchEvents = await new SqlEventLog(sql, branched.id, () => {}).getEventsAsync();
      expect(branchEvents.map(({ type, seq }) => [type, seq])).toEqual([
        ["user.message", 1], ["agent.tool_use", 2], ["agent.tool_result", 3], ["agent.message", 4],
      ]);
      expect(await sql.prepare(
        "SELECT inherited_through_seq FROM session_branch_execution_boundaries WHERE session_id = ?",
      ).bind(branched.id).first()).toEqual({ inherited_through_seq: 4 });
      const queue = new SqlSessionExecutionInputQueue(sql);
      const inheritedInput = await queue.claimNext({ sessionId: branched.id, workId: "branch-recovery", workerId: "worker-test", leaseEpoch: 1 });
      expect(inheritedInput).toBeNull();

      await new SqlEventLog(sql, branched.id, () => {}).appendAsync({
        type: "user.message", content: [{ type: "text", text: "continue from this branch" }],
      } as SessionEvent);
      const newInput = await queue.claimNext({ sessionId: branched.id, workId: "branch-next-turn", workerId: "worker-test", leaseEpoch: 1 });
      expect(newInput).toMatchObject({ type: "user.message", payload: { seq: 5 } });

      await new SqlEventLog(sql, "ordinary-session", () => {}).appendAsync({
        type: "user.message", content: [{ type: "text", text: "ordinary session" }],
      } as SessionEvent);
      const ordinaryInput = await queue.claimNext({ sessionId: "ordinary-session", workId: "ordinary-turn", workerId: "worker-test", leaseEpoch: 1 });
      expect(ordinaryInput).toMatchObject({ type: "user.message", payload: { seq: 1 } });

      await removeSessionEventLog(sql, branched.id);
      expect(await sql.prepare(
        "SELECT session_id FROM session_branch_execution_boundaries WHERE session_id = ?",
      ).bind(branched.id).first()).toBeNull();

      expect(await scopedLog.getEventsAsync()).toEqual(sourceBefore);
      expect((await f.sessions.get({ tenantId: "tenant", sessionId: f.id }))?.metadata).toBeNull();
    } finally {
      db.close();
    }
  });

  it("finds the idle completion barrier across event pages longer than 1000 records", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const sql = sqliteQuotaClient(db);
      await ensureSchema(sql);
      await ensureSessionExecutionInputSchema(sql);
      const f = await fixture({
        copyBranchEventPrefix: (input) => copySessionEventPrefix(sql, input),
        removeBranchEvents: ({ branchSessionId }) => removeSessionEventLog(sql, branchSessionId),
      }, false, async (sessionId, options) => {
        const data = await new SqlEventLog(sql, sessionId, () => {}).getEventsAsync(options?.afterSeq);
        const limited = data.slice(0, options?.limit ?? 100);
        return { data: limited as never, has_more: data.length > limited.length };
      });
      const source = new SqlEventLog(sql, f.id, () => {});
      for (const event of [
        { type: "user.message", content: [{ type: "text", text: "start" }] },
        { type: "agent.message", content: [{ type: "text", text: "done" }] },
        ...Array.from({ length: 1_005 }, (_, i) => ({ type: "agent.thinking", content: `detail ${i}` })),
        { type: "session.status_idle" },
      ] as SessionEvent[]) await source.appendAsync(event);

      const branch = await f.sdk.createBranch(f.id, 2);
      expect(branch.branch.source_response_seq).toBe(2);
      await f.sdk.sendEvents(branch.id, [{ type: "user.message", content: [{ type: "text", text: "continue this branch" }] }]);
      expect((await source.getEventsAsync()).length).toBe(1_008);
    } finally {
      db.close();
    }
  });

  it("snapshots explicitly selected source outputs into the branch baseline", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-branch-baseline-"));
    let baseline: NodeSessionBranchBaselineStore | undefined;
    const f = await fixture({
      copyBranchEventPrefix: async () => {},
      removeBranchEvents: async () => {},
      snapshotBranchOutputs: (input) => baseline!.snapshot(input),
      snapshotSavedBranchArtifact: (input) => baseline!.snapshotSaved({ tenantId: input.tenantId, branchSessionId: input.branchSessionId,
        artifactId: input.artifactId, filename: input.artifactId.endsWith("e") ? "project/main.py" : input.artifactId.endsWith("f") ? "saved-two.txt" : "notes.txt", bytes: new TextEncoder().encode("saved note") }),
      readBranchBaseline: ({ tenantId, sessionId }) => baseline!.read(tenantId, sessionId),
      removeBranchBaseline: ({ tenantId, sessionId }) => baseline!.remove(tenantId, sessionId),
    });
    try {
      const store = new NodeSessionArtifactStore(root, { ttlMs: 60_000 });
      const payload = zipSync({ "project/main.py": new TextEncoder().encode("print('ok')"), "project/data/input.csv": new TextEncoder().encode("x\n1") });
      const scope = { tenantId: "tenant", sessionId: f.id, environmentId: "env", workId: "collect-1", generation: 1, sandboxId: "sandbox-1" };
      const sha256 = createHash("sha256").update(payload).digest("hex");
      await store.begin({ ...scope, relativePath: "project.zip", size: payload.length, sha256 });
      await store.append(scope, 0, payload);
      const artifact = await store.complete(scope);
      baseline = new NodeSessionBranchBaselineStore(root, store);
      const api = await f.sdk.createBranch(f.id, 4, { artifactIds: [artifact.id] });
      expect(api.branch.artifact_ids).toEqual([artifact.id]);
      expect(api.metadata?.branch).toEqual({ source_session_id: f.id, source_response_seq: 4, artifact_ids: [artifact.id] });
      const branchBaseline = await baseline.read("tenant", api.id);
      expect(branchBaseline.map(({ path }) => path)).toEqual(["project/data/input.csv", "project/main.py"]);
      expect(Buffer.from(branchBaseline[1]!.content, "base64").toString()).toBe("print('ok')");
      await store.sweepExpired(Date.now() + 10_000);
      expect(await baseline.read("tenant", api.id)).toEqual(branchBaseline);

      const singleBytes = new TextEncoder().encode("selected single file");
      const singleScope = { tenantId: "tenant", sessionId: f.id, environmentId: "env", workId: "collect-single", generation: 1, sandboxId: "sandbox-1" };
      await store.begin({ ...singleScope, relativePath: "notes.md", size: singleBytes.length,
        sha256: createHash("sha256").update(singleBytes).digest("hex") });
      await store.append(singleScope, 0, singleBytes);
      const singleArtifact = await store.complete(singleScope);

      const totalLimitedStore = new NodeSessionBranchBaselineStore(root, store, { maxTotalBytes: 30 });
      await expect(totalLimitedStore.snapshot({ tenantId: "tenant", sourceSessionId: f.id, branchSessionId: "over-limit", artifactIds: [artifact.id, singleArtifact.id] }))
        .rejects.toThrow("exceed configured extraction limits");
      expect(await totalLimitedStore.read("tenant", "over-limit")).toEqual([]);

      const savedIds = [`art_${"d".repeat(64)}`, `art_${"f".repeat(64)}`];
      const combined = await f.sdk.createBranch(f.id, 4, { artifactIds: [artifact.id, singleArtifact.id], savedArtifactIds: savedIds });
      expect(combined.branch.artifact_ids).toEqual([artifact.id, singleArtifact.id, ...savedIds]);
      expect(combined.branch.saved_artifact_ids).toEqual(savedIds);
      expect((await baseline.read("tenant", combined.id)).map(({ path }) => path).sort()).toEqual([
        "notes.md", "notes.txt", "project/data/input.csv", "project/main.py", "saved-two.txt",
      ]);
      const sessionCount = (await f.sessions.listPage({ tenantId: "tenant", limit: 100 })).items.length;
      await expect(f.sdk.createBranch(f.id, 4, { artifactIds: [artifact.id], savedArtifactIds: [`art_${"e".repeat(64)}`] }))
        .rejects.toMatchObject({ status: 422 });
      await expect(f.sdk.createBranch(f.id, 4, { artifactIds: Array.from({ length: 9 }, (_, index) => `artifact-${String(index).padStart(64, "a")}`), savedArtifactIds: [`art_${"f".repeat(64)}`, `art_${"d".repeat(64)}`] }))
        .rejects.toMatchObject({ status: 400 });
      expect((await f.sessions.listPage({ tenantId: "tenant", limit: 100 })).items).toHaveLength(sessionCount);
      expect((await f.sessions.listPage({ tenantId: "tenant", limit: 100 })).items).toHaveLength(sessionCount);

      const singleBranch = await f.sdk.createBranch(f.id, 4, { artifactIds: [singleArtifact.id] });
      const singleBaseline = await baseline.read("tenant", singleBranch.id);
      expect(singleBaseline.map(({ path }) => path)).toEqual(["notes.md"]);
      expect(Buffer.from(singleBaseline[0]!.content, "base64").toString()).toBe("selected single file");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("queues one explicitly selected output for the next clean same-Session iteration without changing history", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-iteration-baseline-"));
    const db = new DatabaseSync(":memory:");
    try {
      const sql = sqliteQuotaClient(db);
      await ensureSchema(sql);
      const artifacts = new NodeSessionArtifactStore(root, { ttlMs: 60_000 });
      const baselineStore = new NodeSessionBranchBaselineStore(root, artifacts);
      const f = await fixture({
        iterationSandboxAbsent: async () => true,
        snapshotIterationOutput: (input) => baselineStore.snapshotIterationOutput(input),
        readIterationBaseline: ({ tenantId, sessionId }) => baselineStore.readIteration(tenantId, sessionId),
        removeIterationBaseline: ({ tenantId, sessionId }) => baselineStore.removeIteration(tenantId, sessionId),
      });
      const log = new SqlEventLog(sql, f.id, () => {});
      await log.appendAsync({ type: "user.message", content: [{ type: "text", text: "make a project" }] } as SessionEvent);
      await log.appendAsync({ type: "agent.message", content: [{ type: "text", text: "first version" }] } as SessionEvent);
      const before = await log.getEventsAsync();
      const zip = zipSync({ "project/main.py": new TextEncoder().encode("print('v1')"), "project/data.csv": new TextEncoder().encode("x\\n1") });
      const scope = { tenantId: "tenant", sessionId: f.id, environmentId: "env", workId: "iteration-output", generation: 1, sandboxId: "sandbox-1" };
      await artifacts.begin({ ...scope, relativePath: "project.zip", size: zip.length, sha256: createHash("sha256").update(zip).digest("hex") });
      await artifacts.append(scope, 0, zip);
      const output = await artifacts.complete(scope);

      const selected = await f.sdk.setIterationBaseline(f.id, { artifactId: output.id });
      expect(selected.session_id).toBe(f.id);
      expect(selected.baseline).toMatchObject({ artifact_id: output.id, baseline_id: expect.any(String) });
      const stored = await baselineStore.readIteration("tenant", f.id);
      expect(stored?.baseline_id).toBe(selected.baseline.baseline_id);
      expect(stored?.files.map(({ path }) => path)).toEqual(["project/data.csv", "project/main.py"]);
      expect(await log.getEventsAsync()).toEqual(before);

      const single = new TextEncoder().encode("standalone next version");
      const singleScope = { ...scope, workId: "iteration-single", relativePath: "notes.md", size: single.length,
        sha256: createHash("sha256").update(single).digest("hex") };
      await artifacts.begin(singleScope);
      await artifacts.append(singleScope, 0, single);
      const singleOutput = await artifacts.complete(singleScope);
      const next = await f.sdk.setIterationBaseline(f.id, { artifactId: singleOutput.id });
      expect(next.baseline.baseline_id).not.toBe(selected.baseline.baseline_id);
      expect((await baselineStore.readIteration("tenant", f.id))?.files).toEqual([
        { path: "notes.md", content: Buffer.from(single).toString("base64"), encoding: "base64" },
      ]);

      await expect(f.sdk.setIterationBaseline(f.id, { artifactId: `artifact-${"f".repeat(64)}` })).rejects.toMatchObject({ status: 422 });
      expect((await baselineStore.readIteration("tenant", f.id))?.baseline_id).toBe(next.baseline.baseline_id);
      await f.sessions.updateStatus({ tenantId: "tenant", sessionId: f.id, status: "running" });
      await expect(f.sdk.setIterationBaseline(f.id, { artifactId: output.id })).rejects.toMatchObject({ status: 409 });
    } finally {
      await rm(root, { recursive: true, force: true });
      db.close();
    }
  });

  it("rejects iteration selection while a sandbox is live and rejects unauthorized Saved Artifacts", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-iteration-baseline-auth-"));
    const artifacts = new NodeSessionArtifactStore(root);
    const baselineStore = new NodeSessionBranchBaselineStore(root, artifacts);
    const f = await fixture({
      iterationSandboxAbsent: async () => false,
      snapshotIterationOutput: (input) => baselineStore.snapshotIterationOutput(input),
      snapshotSavedIterationArtifact: async () => { throw new Error("Selected Saved Artifact is unavailable or you are not authorized to use it"); },
      readIterationBaseline: ({ tenantId, sessionId }) => baselineStore.readIteration(tenantId, sessionId),
      removeIterationBaseline: ({ tenantId, sessionId }) => baselineStore.removeIteration(tenantId, sessionId),
    });
    try {
      await expect(f.sdk.setIterationBaseline(f.id, { artifactId: `artifact-${"a".repeat(64)}` })).rejects.toMatchObject({ status: 409 });
      // A second fixture models the sandbox-free state, exercising the Saved Artifact use gate.
      const noSandbox = await fixture({
        iterationSandboxAbsent: async () => true,
        snapshotIterationOutput: (input) => baselineStore.snapshotIterationOutput(input),
        snapshotSavedIterationArtifact: async () => { throw new Error("Selected Saved Artifact is unavailable or you are not authorized to use it"); },
        readIterationBaseline: ({ tenantId, sessionId }) => baselineStore.readIteration(tenantId, sessionId),
        removeIterationBaseline: ({ tenantId, sessionId }) => baselineStore.removeIteration(tenantId, sessionId),
      });
      await expect(noSandbox.sdk.setIterationBaseline(noSandbox.id, { savedArtifactId: `art_${"c".repeat(64)}` })).rejects.toMatchObject({ status: 422 });
      expect(await baselineStore.readIteration("tenant", noSandbox.id)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps ordinary Session message submission unchanged when no baseline is selected", async () => {
    const f = await fixture();
    await f.sdk.sendEvents(f.id, [{ type: "user.message", content: [{ type: "text", text: "continue normally" }] }]);
    expect(f.appendEvent).toHaveBeenCalledOnce();
    expect(f.appendEvent.mock.calls[0]?.[1]).toMatchObject({ type: "user.message" });
  });

  it("applies an iteration baseline once per selected iteration and preserves edits on warm recovery", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-iteration-runtime-"));
    try {
      const workspace = join(root, "generation-7");
      await mkdir(workspace, { recursive: true });
      const sandbox = {
        getHomeDir: () => workspace,
        exec: async (command: string) => execFileSync("sh", ["-lc", command], { encoding: "utf8" }),
        writeFileBytes: async (path: string, bytes: Uint8Array) => {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, bytes);
        },
      } as never;
      const baseline = [{ path: "project/main.py", content: Buffer.from("selected version").toString("base64"), encoding: "base64" as const }];
      await materializeIterationBaseline(sandbox, "11111111-1111-4111-8111-111111111111", baseline);
      await writeFile(join(workspace, "project/main.py"), "agent edits");
      expect(await hasIterationBaselineMarker(sandbox, "11111111-1111-4111-8111-111111111111")).toBe(true);
      await materializeIterationBaseline(sandbox, "11111111-1111-4111-8111-111111111111", baseline);
      expect(await readFile(join(workspace, "project/main.py"), "utf8")).toBe("agent edits");

      // The runtime clears the durable pending baseline after the successful
      // write. A process recovery reuses this generation and therefore sees no
      // pending input to replay; the workspace remains the source of truth.
      const artifacts = new NodeSessionArtifactStore(root);
      const store = new NodeSessionBranchBaselineStore(root, artifacts);
      await store.snapshotSavedIteration({ tenantId: "tenant", sessionId: "session", artifactId: "saved", filename: "main.py", bytes: new TextEncoder().encode("selected version") });
      const pending = await store.readIteration("tenant", "session");
      expect(pending).not.toBeNull();
      await materializeIterationBaseline(sandbox, pending!.baseline_id, pending!.files);
      await writeFile(join(workspace, "project/main.py"), "continued work");
      await store.removeIteration("tenant", "session");
      expect(await store.readIteration("tenant", "session")).toBeNull();
      expect(await readFile(join(workspace, "project/main.py"), "utf8")).toBe("continued work");
      // A later clean generation gets no implicit replay after consumption.
      expect(await store.readIteration("tenant", "session")).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("creates a branch from an explicitly selected Saved Artifact and copies its single-file bytes", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-saved-branch-baseline-"));
    const db = new DatabaseSync(":memory:");
    const sql = sqliteQuotaClient(db);
    db.exec("CREATE TABLE tenant (id TEXT PRIMARY KEY); INSERT INTO tenant VALUES ('tenant'); CREATE TABLE membership (tenant_id TEXT, user_id TEXT, role TEXT); INSERT INTO membership VALUES ('tenant', 'allowed', 'member');");
    const kv = new InMemoryKvStore();
    const accessStore = new ResourceAccessStore(sql, kv);
    await accessStore.ensureSchema();
    await accessStore.setMode("tenant", "enforce");
    const resourceAccess = new NodeResourceAccess(accessStore, sql, kv);
    const outputs = new NodeSessionArtifactStore(root);
    const library = new NodeArtifactLibrary(sql, new LocalFsBlobStore({ baseDir: join(root, "blobs") }), outputs);
    await library.ensureSchema();
    let baseline: NodeSessionBranchBaselineStore | undefined;
    const bytes = new TextEncoder().encode("saved project source");
    let savedArtifactId = "";
    const f = await fixture({
      copyBranchEventPrefix: async () => {}, removeBranchEvents: async () => {},
      snapshotSavedBranchArtifact: async ({ tenantId, actor, branchSessionId, artifactId }) => {
        const scope = await resourceAccess.context(tenantId, actor);
        const saved = scope && await library.readForUse(scope, artifactId);
        if (!saved) throw new Error("Selected Saved Artifact is unavailable or you are not authorized to use it");
        const selectedBytes = new Uint8Array(await new Response(saved.blob.body).arrayBuffer());
        return baseline!.snapshotSaved({ tenantId, branchSessionId, artifactId, filename: saved.artifact.filename, bytes: selectedBytes });
      },
      iterationSandboxAbsent: async () => true,
      snapshotSavedIterationArtifact: async ({ tenantId, actor, sessionId, artifactId }) => {
        const scope = await resourceAccess.context(tenantId, actor);
        const selected = scope && await library.readForUse(scope, artifactId);
        if (!selected) throw new Error("Selected Saved Artifact is unavailable or you are not authorized to use it");
        const selectedBytes = new Uint8Array(await new Response(selected.blob.body).arrayBuffer());
        return baseline!.snapshotSavedIteration({ tenantId, sessionId, artifactId, filename: selected.artifact.filename, bytes: selectedBytes });
      },
      readIterationBaseline: ({ tenantId, sessionId }) => baseline!.readIteration(tenantId, sessionId),
      removeIterationBaseline: ({ tenantId, sessionId }) => baseline!.removeIteration(tenantId, sessionId),
      readBranchBaseline: ({ tenantId, sessionId }) => baseline!.read(tenantId, sessionId),
      removeBranchBaseline: ({ tenantId, sessionId }) => baseline!.remove(tenantId, sessionId),
    });
    try {
      baseline = new NodeSessionBranchBaselineStore(root, outputs);
      const sourceScope = { tenantId: "tenant", sessionId: f.id, environmentId: "env", workId: "saved-source", generation: 1, sandboxId: "sandbox-1" };
      await outputs.begin({ ...sourceScope, relativePath: "main.py", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
      await outputs.append(sourceScope, 0, bytes);
      const sourceOutput = await outputs.complete(sourceScope);
      const artifactAccess = await resourceAccess.context("tenant", { type: "user", id: "allowed" });
      expect(artifactAccess).toBeTruthy();
      const saved = await library.save(artifactAccess!, { id: f.id, tenant_id: "tenant", title: "Source Session" } as SessionRow, sourceOutput.id);
      expect(saved).toBeTruthy();
      savedArtifactId = saved!.id;
      const branch = await f.sdk.createBranch(f.id, 4, { savedArtifactId });
      expect(branch.branch).toMatchObject({ source_session_id: f.id, source_response_seq: 4, saved_artifact_id: savedArtifactId });
      expect(branch.metadata?.branch).toMatchObject({ artifact_ids: [savedArtifactId] });
      const files = await baseline.read("tenant", branch.id);
      expect(files).toEqual([{ path: "main.py", content: Buffer.from(bytes).toString("base64"), encoding: "base64" }]);
      const iteration = await f.sdk.setIterationBaseline(f.id, { savedArtifactId });
      expect(iteration.baseline).toMatchObject({ artifact_id: savedArtifactId, saved_artifact_id: savedArtifactId });
      expect((await baseline.readIteration("tenant", f.id))?.files).toEqual(files);
      await expect(f.sdk.createBranch(f.id, 4, { savedArtifactId: `art_${"f".repeat(64)}` })).rejects.toMatchObject({ status: 422 });
      await expect(f.sdk.setIterationBaseline(f.id, { savedArtifactId: `art_${"f".repeat(64)}` })).rejects.toMatchObject({
        status: 422,
        body: { baseline_retained: true },
        message: expect.stringContaining("The previous iteration baseline remains selected"),
      });
      expect((await baseline.readIteration("tenant", f.id))?.baseline_id).toBe(iteration.baseline.baseline_id);
      const sessions = (await f.sessions.listPage({ tenantId: "tenant", limit: 20 })).items;
      expect(sessions).toHaveLength(2);
      expect(sessions.map((session) => session.id)).toEqual(expect.arrayContaining([f.id, branch.id]));
    } finally {
      await rm(root, { recursive: true, force: true });
      db.close();
    }
  });

  it("rejects corrupt and unsafe selected ZIP outputs without retaining a partial branch", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-branch-invalid-"));
    let baseline: NodeSessionBranchBaselineStore | undefined;
    const f = await fixture({
      copyBranchEventPrefix: async () => {}, removeBranchEvents: async () => {},
      snapshotBranchOutputs: (input) => baseline!.snapshot(input),
      iterationSandboxAbsent: async () => true,
      snapshotIterationOutput: (input) => baseline!.snapshotIterationOutput(input),
      readIterationBaseline: ({ tenantId, sessionId }) => baseline!.readIteration(tenantId, sessionId),
      removeIterationBaseline: ({ tenantId, sessionId }) => baseline!.removeIteration(tenantId, sessionId),
      readBranchBaseline: ({ tenantId, sessionId }) => baseline!.read(tenantId, sessionId),
      removeBranchBaseline: ({ tenantId, sessionId }) => baseline!.remove(tenantId, sessionId),
    });
    try {
      const store = new NodeSessionArtifactStore(root);
      baseline = new NodeSessionBranchBaselineStore(root, store);
      const symlink = zipSync({ "project/link": [new TextEncoder().encode("../target"), { attrs: (0o120777 << 16) >>> 0 }] });
      for (const [index, bytes] of [new TextEncoder().encode("not a ZIP"), zipSync({ "../escape.txt": new Uint8Array([1]) }), symlink].entries()) {
        const scope = { tenantId: "tenant", sessionId: f.id, environmentId: "env", workId: `invalid-${index}`, generation: 1, sandboxId: "sandbox-1" };
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        await store.begin({ ...scope, relativePath: "invalid.zip", size: bytes.length, sha256 });
        await store.append(scope, 0, bytes);
        const artifact = await store.complete(scope);
        await expect(f.sdk.createBranch(f.id, 4, { artifactIds: [artifact.id] })).rejects.toMatchObject({ status: 422 });
        await expect(f.sdk.setIterationBaseline(f.id, { artifactId: artifact.id })).rejects.toMatchObject({ status: 422 });
        expect(await baseline.readIteration("tenant", f.id)).toBeNull();
        const sessions = await f.sessions.listPage({ tenantId: "tenant", limit: 20 });
        expect(sessions.items.map((session) => session.id)).toEqual([f.id]);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a direct message attachment that exceeds the Session quota", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const sql = sqliteQuotaClient(db);
      db.exec("CREATE TABLE session_events (session_id TEXT, type TEXT, data TEXT)");
      const inputs = new SessionFileInputStore(sql);
      await inputs.ensureSchema();
      const { service: files } = createInMemoryFileService();
      let validateMessage: NonNullable<SessionRoutesDeps["validateSessionMessageFiles"]> | undefined;
      const routeValidation: NonNullable<SessionRoutesDeps["validateSessionMessageFiles"]> = (input) => validateMessage!(input);
      const { sdk, id, sessions: sessionsService, appendEvent } = await fixture({ validateSessionMessageFiles: routeValidation });
      const quota = new SessionFileQuotaService({ files, sessions: sessionsService, inputs, sql });
      validateMessage = (input) => quota.validateMessage(input);

      for (let index = 0; index < 25; index++) {
        const fileId = `bound-input-${index}`;
        await files.create({ id: fileId, tenantId: "tenant", filename: `${fileId}.txt`, mediaType: "text/plain", sizeBytes: 1, r2Key: fileId });
        await inputs.record({ tenantId: "tenant", sessionId: id, fileId, sizeBytes: 1 });
      }
      await files.create({ id: "workspace-file-26", tenantId: "tenant", filename: "workspace.txt", mediaType: "text/plain", sizeBytes: 1, r2Key: "workspace-file-26" });

      await expect(sdk.sendEvents(id, [{
        type: "user.message",
        id: "message-with-direct-file",
        content: [{ type: "document", source: { type: "file", file_id: "workspace-file-26" } }],
      } as SessionUserEvent])).rejects.toMatchObject({ status: 400 });
      expect(appendEvent).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it("rejects publication before the service when Session write authority is absent", async () => {
    const publish = vi.fn();
    const { sdk, id } = await fixture({
      authorizeSession: async () => false,
      paperlessPublications: { publish, list: async () => [], retrieve: async () => null },
    });
    await expect(sdk.outputs.publish(id, { artifact_id: `artifact-${"a".repeat(64)}`,
      connection_id: "paperless_12345678-1234-4234-8234-123456789abc", mode: "create" })).rejects.toMatchObject({ status: 403 });
    expect(publish).not.toHaveBeenCalled();
  });
  it.skipIf(process.env.OMA_TEST_REAL_PAPERLESS !== "1")("collects from official OpenSandbox, publishes to local Paperless 3.4.1, and verifies original bytes", async () => {
    const origin = process.env.PAPERLESS_TEST_ORIGIN ?? "http://127.0.0.1:18000";
    const token = (await readFile(process.env.PAPERLESS_TEST_TOKEN_FILE ?? "/private/tmp/oma-paperless-it/token", "utf8")).trim();
    const sandboxApiKey = (await readFile(process.env.OPENSANDBOX_TEST_KEY_FILE ?? "/private/tmp/oma-opensandbox-it/api_key", "utf8")).trim();
    const sandboxClient = new OpenSandboxSdkClient({ url: process.env.OPENSANDBOX_TEST_ORIGIN ?? "http://127.0.0.1:18080",
      apiKey: sandboxApiKey, image: "python:3.12-slim", homeDir: "/sandbox", useServerProxy: false, requestTimeoutSeconds: 120 });
    const root = await mkdtemp(join(tmpdir(), "oma-paperless-live-"));
    const db = new DatabaseSync(":memory:");
    let server: Server | undefined;
    let sessionServer: Server | undefined;
    let sandboxId: string | undefined;
    try {
      const sql = new BetterSqlite3SqlClient({
        prepare: (query) => { const statement = db.prepare(query); return {
          run: (...args: unknown[]) => { const result = statement.run(...args as SQLInputValue[]); return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid }; },
          get: (...args: unknown[]) => statement.get(...args as SQLInputValue[]),
          all: (...args: unknown[]) => statement.all(...args as SQLInputValue[]),
        }; },
        exec: (query) => db.exec(query),
        transaction: <T extends (...args: unknown[]) => unknown>(fn: T) => {
          const run = ((...args: unknown[]) => fn(...args)) as T;
          return Object.assign(run, { deferred: run, immediate: run, exclusive: run });
        },
      });
      const base = await fetch(`${origin}/api/documents/2/download/?original=true`, { headers: { authorization: `Token ${token}` } });
      expect(base.ok).toBe(true);
      const bytes = Buffer.concat([Buffer.from(await base.arrayBuffer()), Buffer.from(`\n% oma publication ${crypto.randomUUID()}\n`)]);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const artifacts = new NodeSessionArtifactStore(root);
      const connections = new PaperlessConnectionStore(sql);
      await connections.ensureSchema();
      const connection = await connections.create("tenant", { name: "Local Paperless", url: origin, approved_scope: "live test",
        vault_id: "vault-a", credential_id: "credential-a", enabled: true, allowed_principals: [{ type: "api_key", id: "key-allowed" }] });
      await connections.setHealth("tenant", connection, { state: "reachable", api_version: 10, server_version: "3.4.1",
        documents: true, tasks: true, publication: "granted", checked_at: Date.now(), message: null });
      let uploadCount = 0;
      const loseResponse = process.env.OMA_TEST_LOST_PAPERLESS_RESPONSE === "1";
      const service = new PaperlessPublicationService({ sql, artifacts, connections,
        credentials: { get: async () => ({ auth: { type: "static_bearer", token, mcp_server_url: origin } }) } as never,
        vaults: { list: async () => [{ id: "vault-a" }] } as never,
        allowedOrigins: [origin],
        fetcher: async (url, init) => {
          const response = await fetch(url, init);
          if (String(url).includes("/post_document/")) {
            uploadCount++;
            if (loseResponse) { await response.text(); throw new Error("Injected response loss after real acceptance"); }
          }
          return response;
        },
      });
      await service.ensureSchema();
      await service.ensureSchema();
      const work = new EnvironmentWorkService({ repo: new InMemoryEnvironmentWorkRepo() });
      let active: { id: string; leaseEpoch: number; sessionId: string; relativePath: string } | undefined;
      let result: { ok: boolean; text?: string; error?: string } | undefined;
      const controlApp = new Hono();
      controlApp.route("/v1/environments", buildEnvironmentWorkerRoutes({
        work,
        authenticate: async ({ environmentId, apiKey }) => environmentId === "env" && apiKey === "env-key" ? { tenantId: "tenant" } : null,
        reportSandbox: async () => {}, reportWorkFailure: async () => {},
        reportSandboxOperationResult: async (input) => { result = { ok: input.ok, text: input.resultText ?? undefined, error: input.errorText ?? undefined }; },
        artifactTransfer: {
          authorize: async ({ tenantId, environmentId, workId, workerId, leaseEpoch }) => tenantId === "tenant" && environmentId === "env" && workerId === "worker-1" && active?.id === workId && active.leaseEpoch === leaseEpoch
            ? { sessionId: active.sessionId, sandboxId: sandboxId!, generation: 1, relativePath: active.relativePath } : null,
          begin: (input) => artifacts.begin(input), append: (input) => artifacts.append(input, input.offset, input.bytes), complete: (input) => artifacts.complete(input),
        },
      }));
      server = serve({ fetch: controlApp.fetch, port: 0, hostname: "127.0.0.1" });
      if (!server.listening) await new Promise<void>((resolve) => server!.once("listening", resolve));
      const controlUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const { id, app } = await fixture({
        authorizeSession: async ({ actor }) => actor?.type === "api_key" && actor.id === "key-allowed",
        outputs: nodeOutputsAdapter(root, artifacts),
        collectOutput: async ({ tenantId, sessionId, environmentId, relativePath }) => {
          const queued = await work.enqueueSandboxCollectOutput({ tenantId, sessionId, environmentId, operationId: `op-${Date.now()}`,
            sandboxId: sandboxId!, provider: "opensandbox", generation: 1, relativePath });
          const polled = await work.poll({ tenantId, environmentId, workerId: "worker-1", workTypes: ["sandbox.collect_output"] });
          expect(polled?.id).toBe(queued.id);
          const acknowledged = await work.acknowledge({ tenantId, environmentId, workId: queued.id, workerId: "worker-1" });
          active = { id: queued.id, leaseEpoch: acknowledged.lease_epoch, sessionId, relativePath };
          result = undefined;
          const runner = new OpenSandboxSessionRunner({ client: sandboxClient, controlPlaneUrl: controlUrl,
            environmentKey: "env-key", workerName: "worker-1", image: "python:3.12-slim", outputRoot: "/sandbox/outputs" });
          const handle = await runner.open({ work: { ...polled!, lease_epoch: acknowledged.lease_epoch, state: "active" },
            workerId: "worker-1", signal: new AbortController().signal });
          const next = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
          try { await handle.runInput(next!, new AbortController().signal); }
          catch (error) { throw new Error(result?.error ?? (error instanceof Error ? error.message : String(error))); }
          const artifact = (await artifacts.list(tenantId, sessionId)).find((row) => row.id === result?.text);
          if (!artifact) throw new Error("Worker reported no complete artifact");
          return artifact;
        },
        paperlessPublications: {
        publish: ({ tenantId, sessionId, actor, body }) => {
          const input = validatePublication(body);
          if (typeof input === "string") throw new Error(input);
          return service.publish(tenantId, sessionId, actor, input);
        },
        list: ({ tenantId, sessionId, actor }) => service.list(tenantId, sessionId, actor),
        retrieve: ({ tenantId, sessionId, actor, id: publicationId }) => service.retrieve(tenantId, sessionId, actor, publicationId),
      },
      }, true);
      sessionServer = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
      if (!sessionServer.listening) await new Promise<void>((resolve) => sessionServer!.once("listening", resolve));
      const sdk = new SessionsResource(new Client({ apiKey: "fixture", baseUrl: `http://127.0.0.1:${(sessionServer.address() as AddressInfo).port}` }));
      await expect(new SessionsResource(new Client({ apiKey: "invalid", baseUrl: `http://127.0.0.1:${(sessionServer.address() as AddressInfo).port}` }))
        .outputs.list(id)).rejects.toMatchObject({ status: 401 });
      const sandbox = await sandboxClient.create({ sessionId: id, environmentId: "env", generation: 1 });
      sandboxId = sandbox.sandboxId;
      try { await sandbox.writeFile("/sandbox/outputs/live-report.pdf", bytes); }
      finally { await sandbox.close(); }
      const artifact = await sdk.outputs.collect(id, { relative_path: "live-report.pdf" });
      expect(artifact.sha256).toBe(sha256);
      expect((await sdk.outputs.list(id)).artifacts).toContainEqual(artifact);
      expect(Buffer.from(await (await sdk.outputs.downloadArtifact(id, artifact.id)).arrayBuffer())).toEqual(bytes);
      const published = await sdk.outputs.publish(id, { artifact_id: artifact.id, connection_id: connection.id, mode: "create", title: "OMA publication live check" });
      expect(published.status).toBe(loseResponse ? "reconciling" : "pending");
      if (loseResponse) expect(published.task_id).toBeNull();
      else expect(published.task_id).toMatch(/^[a-f0-9-]{36}$/i);
      let terminal = published;
      for (let attempt = 0; attempt < 45; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        terminal = await sdk.outputs.retrievePublication(id, published.id);
        if (!["pending", "reconciling"].includes(terminal.status)) break;
      }
      expect(terminal).toMatchObject({ status: "succeeded" });
      expect(uploadCount).toBe(1);
      expect(terminal.document_id).toBeGreaterThan(0);
      const original = await fetch(`${origin}/api/documents/${terminal.document_id}/download/?original=true`, { headers: { authorization: `Token ${token}` } });
      expect(original.ok).toBe(true);
      expect(createHash("sha256").update(Buffer.from(await original.arrayBuffer())).digest("hex")).toBe(sha256);
      expect((await sdk.outputs.listPublications(id)).data).toContainEqual(terminal);
    } finally {
      if (sandboxId) await sandboxClient.destroy(sandboxId).catch(() => undefined);
      await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
      await new Promise<void>((resolve) => sessionServer?.close(() => resolve()) ?? resolve());
      db.close(); await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
  it("publishes a complete external-worker artifact through SDK, Node route and Paperless task contract", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-paperless-publish-"));
    const db = new DatabaseSync(":memory:");
    try {
      const sql = new BetterSqlite3SqlClient({
        prepare: (query) => { const statement = db.prepare(query); return {
          run: (...args: unknown[]) => { const result = statement.run(...args as SQLInputValue[]); return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid }; },
          get: (...args: unknown[]) => statement.get(...args as SQLInputValue[]),
          all: (...args: unknown[]) => statement.all(...args as SQLInputValue[]),
        }; },
        exec: (query) => db.exec(query),
        transaction: <T extends (...args: unknown[]) => unknown>(fn: T) => {
          const run = ((...args: unknown[]) => fn(...args)) as T;
          return Object.assign(run, { deferred: run, immediate: run, exclusive: run });
        },
      });
      const artifacts = new NodeSessionArtifactStore(root);
      const connections = new PaperlessConnectionStore(sql);
      await connections.ensureSchema();
      const connection = await connections.create("tenant", { name: "Paperless", url: "https://paperless.example.test",
        approved_scope: "test", vault_id: "vault-a", credential_id: "credential-a", enabled: true,
        allowed_principals: [{ type: "user", id: "allowed" }] });
      await connections.setHealth("tenant", connection, { state: "reachable", api_version: 10, server_version: "3.4.1",
        documents: true, tasks: true, publication: "granted", checked_at: Date.now(), message: null });
      const original = new Uint8Array([37, 80, 68, 70, 0, 255, 10]);
      const sha256 = createHash("sha256").update(original).digest("hex");
      const taskId = "12345678-1234-4234-8234-123456789abc";
      let uploadCount = 0;
      let uploadStatus = 200;
      let taskStatus = "pending";
      let taskVisible = true;
      let downloaded = original;
      let credentialAvailable = true;
      let uploadedFilename = "";
      let expectedTitle = "Report";
      let reconcileVisible = false;
      let reconcileAmbiguous = false;
      let reconcileFilename: string | undefined;
      const outbound: Array<{ url: string; authorization: string | null }> = [];
      const service = new PaperlessPublicationService({ sql, artifacts, connections,
        credentials: { get: async () => credentialAvailable ? { auth: { type: "static_bearer", token: "test-token", mcp_server_url: "https://paperless.example.test" } } : null } as never,
        vaults: { list: async () => [{ id: "vault-a" }] } as never,
        allowedOrigins: ["https://paperless.example.test"],
        fetcher: async (input, init) => {
          const url = String(input);
          outbound.push({ url, authorization: new Headers(init?.headers).get("authorization") });
          if (url.includes("post_document")) {
            uploadCount++;
            const form = init?.body as FormData;
            uploadedFilename = (form.get("document") as File).name;
            expect(new Uint8Array(await (form.get("document") as Blob).arrayBuffer())).toEqual(original);
            expect(form.get("title")).toBe(expectedTitle);
            expect((form.get("document") as File).name).toMatch(/^oma-[a-f0-9-]{36}-report\.pdf$/);
            expect(form.getAll("tags")).toEqual(["2", "3"]);
            expect(form.get("document_type")).toBe("4");
            expect(form.get("custom_fields")).toBe('{"5":"invoice"}');
            return new Response(JSON.stringify(taskId), { status: uploadStatus });
          }
          if (url.includes("/api/tasks/") && !url.includes("task_id=")) return new Response(JSON.stringify({ next: null, results: reconcileVisible ? Array.from({ length: reconcileAmbiguous ? 2 : 1 }, () => ({ task_id: taskId, status: taskStatus, input_data: { filename: reconcileFilename ?? uploadedFilename }, result_data: taskStatus === "success" ? { document_id: 42 } : null })) : [] }), { headers: { "x-api-version": "10" } });
          if (url.includes("/api/tasks/")) return new Response(JSON.stringify({ results: taskVisible ? [{ task_id: taskId, status: taskStatus,
            result_data: taskStatus === "success" ? { document_id: 42 } : null }] : [] }), { headers: { "x-api-version": "10" } });
          if (url.includes("/download/")) return new Response(downloaded);
          throw new Error(`Unexpected Paperless request: ${url}`);
        },
      });
      await service.ensureSchema();
      await service.ensureSchema();
      const { sdk, id } = await fixture({ paperlessPublications: {
        publish: ({ tenantId, sessionId, actor, body }) => {
          const input = validatePublication(body);
          if (typeof input === "string") throw new Error(input);
          return service.publish(tenantId, sessionId, actor, input);
        },
        list: ({ tenantId, sessionId, actor }) => service.list(tenantId, sessionId, actor),
        retrieve: ({ tenantId, sessionId, actor, id: publicationId }) => service.retrieve(tenantId, sessionId, actor, publicationId),
      } });
      const scope = { tenantId: "tenant", sessionId: id, environmentId: "env", sandboxId: "sandbox-a", generation: 1, workId: "upload-a" };
      await artifacts.begin({ ...scope, relativePath: "report.pdf", size: original.length, sha256 });
      await artifacts.append(scope, 0, original);
      const artifact = await artifacts.complete(scope);
      const input = { artifact_id: artifact.id, connection_id: connection.id, mode: "create" as const,
        title: "Report", tags: [2, 3], document_type: 4, custom_fields: { "5": "invoice" } };
      const publication = await sdk.outputs.publish(id, input);
      expect(publication).toMatchObject({ artifact_id: artifact.id, status: "pending", task_id: taskId, document_id: null });
      expect(uploadCount).toBe(1);
      expect(await sdk.outputs.publish(id, input)).toEqual(publication);
      expect(uploadCount).toBe(1);
      await expect(sdk.outputs.publish(id, { ...input, title: "Different" })).rejects.toMatchObject({ status: 409 });
      expect((await sdk.outputs.listPublications(id)).data).toHaveLength(1);
      expect((await sdk.outputs.retrievePublication(id, publication.id)).status).toBe("pending");
      taskVisible = false;
      expect((await sdk.outputs.retrievePublication(id, publication.id)).status).toBe("reconciling");
      taskVisible = true;
      taskStatus = "success";
      expect(await sdk.outputs.retrievePublication(id, publication.id)).toMatchObject({ status: "succeeded", document_id: 42,
        document_url: "https://paperless.example.test/documents/42/details" });
      expect(outbound.every((request) => request.authorization === "Token test-token")).toBe(true);
      await expect(sdk.outputs.publish(id, { ...input, mode: "version" as never })).rejects.toMatchObject({ status: 400 });
      await expect(sdk.outputs.publish(id, { ...input, artifact_id: `artifact-${"a".repeat(64)}` })).rejects.toMatchObject({ status: 409 });
      await expect(sdk.outputs.publish("other-session", input)).rejects.toMatchObject({ status: 404 });

      const secondScope = { ...scope, workId: "upload-b", generation: 2 };
      await artifacts.begin({ ...secondScope, relativePath: "report.pdf", size: original.length, sha256 });
      await artifacts.append(secondScope, 0, original);
      const second = await artifacts.complete(secondScope);
      uploadStatus = 503;
      const uncertain = await sdk.outputs.publish(id, { ...input, artifact_id: second.id });
      expect(uncertain).toMatchObject({ status: "reconciling", task_id: null });
      expect(uploadCount).toBe(2);
      await sdk.outputs.publish(id, { ...input, artifact_id: second.id, retry: true });
      expect(uploadCount).toBe(2);
      expect(await sdk.outputs.retrievePublication(id, uncertain.id)).toMatchObject({ status: "reconciling", error: expect.stringContaining("unresolved") });
      reconcileVisible = true;
      reconcileFilename = "unrelated.pdf";
      expect((await sdk.outputs.retrievePublication(id, uncertain.id)).status).toBe("reconciling");
      reconcileFilename = undefined;
      reconcileAmbiguous = true;
      expect((await sdk.outputs.retrievePublication(id, uncertain.id)).status).toBe("reconciling");
      reconcileAmbiguous = false;
      // Retention may reclaim staging after Paperless accepted the upload.
      await artifacts.sweepExpired(Date.parse(second.expires_at) + 1);
      expect(await artifacts.read("tenant", id, second.id)).toBeNull();
      expect(await sdk.outputs.retrievePublication(id, uncertain.id)).toMatchObject({ status: "succeeded", document_id: 42 });
      await expect(sdk.outputs.publish(id, { ...input, artifact_id: second.id, retry: true })).rejects.toMatchObject({ status: 409 });
      expect(uploadCount).toBe(2);
      const recoveryScope = { ...scope, workId: "upload-recovery", generation: 5 };
      await artifacts.begin({ ...recoveryScope, relativePath: "report.pdf", size: original.length, sha256 });
      await artifacts.append(recoveryScope, 0, original);
      const recoveryArtifact = await artifacts.complete(recoveryScope);
      const recovery = await sdk.outputs.publish(id, { ...input, artifact_id: recoveryArtifact.id });
      const failedAttemptFilename = uploadedFilename;
      taskStatus = "failure";
      expect((await sdk.outputs.retrievePublication(id, recovery.id)).status).toBe("failed");
      uploadStatus = 200;
      expect((await sdk.outputs.publish(id, { ...input, artifact_id: recoveryArtifact.id, retry: true })).status).toBe("pending");
      expect(uploadedFilename).not.toBe(failedAttemptFilename);
      // A pre-expansion record has no trustworthy marker: never guess a task from its filename.
      db.prepare("UPDATE paperless_publications SET upload_filename=NULL, task_id=NULL, status='reconciling' WHERE id=?").run(uncertain.id);
      expect(await sdk.outputs.retrievePublication(id, uncertain.id)).toMatchObject({ status: "reconciling", error: expect.stringContaining("legacy") });
      const beforeLegacyRetry = uploadCount;
      await expect(sdk.outputs.publish(id, { ...input, artifact_id: second.id, retry: true })).rejects.toMatchObject({ status: 409 });
      expect(uploadCount).toBe(beforeLegacyRetry);
      const thirdScope = { ...scope, workId: "upload-c", generation: 3 };
      await artifacts.begin({ ...thirdScope, relativePath: "report.pdf", size: original.length, sha256 });
      await artifacts.append(thirdScope, 0, original);
      const third = await artifacts.complete(thirdScope);
      const failed = await sdk.outputs.publish(id, { ...input, artifact_id: third.id });
      taskStatus = "failure";
      expect((await sdk.outputs.retrievePublication(id, failed.id)).status).toBe("failed");
      uploadStatus = 415;
      expect((await sdk.outputs.publish(id, { ...input, artifact_id: third.id, retry: true })).status).toBe("failed");
      const fourthScope = { ...scope, workId: "upload-d", generation: 4 };
      await artifacts.begin({ ...fourthScope, relativePath: "report.pdf", size: original.length, sha256 });
      await artifacts.append(fourthScope, 0, original);
      const fourth = await artifacts.complete(fourthScope);
      uploadStatus = 200;
      taskStatus = "success";
      expectedTitle = "report";
      const mismatch = await sdk.outputs.publish(id, { ...input, artifact_id: fourth.id, title: undefined });
      downloaded = new Uint8Array([1]);
      expect(await sdk.outputs.retrievePublication(id, mismatch.id)).toMatchObject({ status: "integrity_failed", document_id: 42 });
      credentialAvailable = false;
      await expect(sdk.outputs.retrievePublication(id, uncertain.id)).rejects.toMatchObject({ status: 403 });
      await expect(sdk.outputs.publish(id, input)).rejects.toMatchObject({ status: 403 });
    } finally { db.close(); await rm(root, { recursive: true, force: true }); }
  });
  it("creates and lists a pinned Paperless resource through the typed SDK and real route", async () => {
    const bytes = new Uint8Array([0, 255, 42, 10]);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const documents = new PaperlessDocumentService({
      connections: { get: async (_tenant: string, id: string) => id === "connection-a" ? {
        url: "https://paperless.example.test", enabled: true, health: { documents: true, api_version: 10 },
        vault_id: "vault-a", credential_id: "credential-a", allowed_principals: [{ type: "user", id: "allowed" }],
      } : null } as never,
      credentials: { get: async () => ({ auth: { type: "static_bearer", token: "secret" } }) } as never,
      vaults: { list: async () => [{ id: "vault-a" }] } as never,
      allowedOrigins: ["https://paperless.example.test"],
      fetcher: async (url) => new Response(JSON.stringify(String(url).includes("metadata/") ? {
        original_checksum: checksum, original_size: 4, original_filename: "input.docx",
        original_mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      } : { id: 7, versions: [{ id: 12, checksum }] }), { headers: { "x-api-version": "10" } }),
    });
    const { sdk, agent } = await fixture({ resolvePaperlessDocument: async ({ tenantId, actor, resource }) =>
      documents.resolve(tenantId, actor, resource) as never });
    const input = { type: "paperless_document" as const, connection_id: "connection-a", document_id: 7, version_id: 12, variant: "original" as const };
    const session = await sdk.create({ agent: agent.id, environment_id: "env", resources: [input] });
    const bound = (await sdk.resources.list(session.id)).data[0]!;
    expect(bound).toMatchObject({ ...input, checksum, filename: "input.docx", size_bytes: 4, bound_principal: { type: "user", id: "allowed" } });
    expect(bound.mount_path).toContain("/sandbox/session/resources/paperless/");
    expect(JSON.stringify(bound)).not.toContain("secret");
    await expect(sdk.resources.add(session.id, { ...input, expected_checksum: "f".repeat(64) }))
      .rejects.toMatchObject({ status: 409 });
    await expect(sdk.create({ agent: agent.id, environment_id: "env", resources: [{ ...input, expected_checksum: "f".repeat(64) }] }))
      .rejects.toMatchObject({ status: 409 });
    await expect(sdk.resources.add(session.id, { ...input, version_id: 13 })).rejects.toMatchObject({ status: 422 });
    await expect(sdk.resources.update(session.id, bound.id, { ...bound, version_id: 13 })).rejects.toMatchObject({ status: 422 });
    await expect(sdk.create({ agent: agent.id, environment_id: "env", resources: [{ ...input, connection_id: "foreign" }] })).rejects.toMatchObject({ status: 422 });
  });

  it("collects a binary output through the typed Session API", async () => {
    const bytes = new Uint8Array([0, 255, 42, 10]);
    const artifact = {
      id: `artifact-${"a".repeat(64)}`,
      filename: "out.bin",
      relative_path: "out.bin",
      size_bytes: bytes.length,
      sha256: "f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e",
      sandbox_generation: 1,
      collection_status: "complete" as const,
    };
    const { sdk, id } = await fixture({
      collectOutput: async () => artifact,
      outputs: {
        list: async () => [],
        read: async () => null,
        deleteAll: async () => {},
        listArtifacts: async () => [artifact],
        readArtifact: async () => ({ body: bytes.buffer, size: bytes.length, contentType: "application/octet-stream" }),
      },
    });
    expect(await sdk.outputs.collect(id, { relative_path: "out.bin" })).toEqual(artifact);
    expect((await sdk.outputs.list(id)).artifacts).toEqual([artifact]);
    const response = await sdk.outputs.downloadArtifact(id, artifact.id);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    await expect(sdk.outputs.collect(id, { relative_path: "../secret" })).rejects.toMatchObject({ status: 400 });
  });

  it("publishes only checksum-verified binary artifacts and distinguishes revisions", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-artifact-api-"));
    try {
      const store = new NodeSessionArtifactStore(root, { maxBytes: 4 });
      let bytes = new Uint8Array([0, 255, 42, 10]);
      let sha256 = "f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e";
      let workIndex = 0;
      const { sdk, id } = await fixture({
        outputs: nodeOutputsAdapter(root, store),
        collectOutput: async ({ tenantId, sessionId, environmentId, relativePath }) => {
          const scope = { tenantId, sessionId, environmentId, sandboxId: "sandbox-1", generation: 1, workId: `work-${++workIndex}` };
          await store.begin({ ...scope, relativePath, size: bytes.length, sha256 });
          await store.append(scope, 0, bytes);
          return store.complete(scope);
        },
      });
      const first = await sdk.outputs.collect(id, { relative_path: "report.bin" });
      expect(first).toMatchObject({ size_bytes: 4, sha256, sandbox_generation: 1, collection_status: "complete" });
      expect(new Uint8Array(await (await sdk.outputs.downloadArtifact(id, first.id)).arrayBuffer())).toEqual(bytes);
      expect((await sdk.outputs.collect(id, { relative_path: "report.bin" })).id).toBe(first.id);
      bytes = new Uint8Array([9, 8, 7]);
      sha256 = "06df4f7e1394f1c57cc6583fba4d8060a5a66f4f4771c14aeff6b9af8a28c9b3";
      const second = await sdk.outputs.collect(id, { relative_path: "report.bin" });
      expect(second.id).not.toBe(first.id);
      expect((await sdk.outputs.list(id)).artifacts?.map((row) => row.id).sort()).toEqual([first.id, second.id].sort());
      await expect(sdk.outputs.downloadArtifact("another-session", first.id)).rejects.toMatchObject({ status: 404 });
      await expect(sdk.outputs.collect(id, { relative_path: "../secret" })).rejects.toMatchObject({ status: 400 });
      bytes = new Uint8Array([1, 2, 3, 4]);
      await expect(sdk.outputs.collect(id, { relative_path: "corrupt.bin" })).rejects.toMatchObject({ status: 502 });
      expect((await sdk.outputs.list(id)).artifacts).toHaveLength(2);
      const incomplete = { tenantId: "tenant", sessionId: id, environmentId: "env", sandboxId: "sandbox-1", generation: 1, workId: "interrupted" };
      await store.begin({ ...incomplete, relativePath: "incomplete.bin", size: 4, sha256: "f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e" });
      await store.append(incomplete, 0, new Uint8Array([0, 255]));
      await expect(store.complete(incomplete)).rejects.toThrow("incomplete");
      expect((await sdk.outputs.list(id)).artifacts).toHaveLength(2);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("preserves existing root tail resume behavior", async () => {
    const { sdk, id } = await fixture();
    const events = [];
    for await (const event of sdk.tail(id, { after_seq: 1, replay: false, include: ["chunks"] })) events.push(event);
    expect(events.map(event => event.type)).toEqual(["agent.message", "agent.message_chunk"]);
  });

  it("replays thread history after Last-Event-ID and admits requested chunks", async () => {
    const { sdk, id, streamEvents } = await fixture();
    const events = [];
    for await (const event of sdk.threads.tail(id, "sthr_primary", { after_seq: 1, replay: false, include: ["chunks"] })) events.push(event);
    expect(streamEvents).toHaveBeenCalledWith(id, { threadId: "sthr_primary", lastEventId: 1, replay: false, include: ["chunks"] });
    expect(events.map(event => event.type)).toEqual(["agent.message", "agent.message_chunk"]);
  });
});

describe("SDK Session lifecycle contracts", () => {
  it("preserves both tail defaults and permits strict live-only streaming", async () => {
    const { sdk, id, streamEvents } = await fixture();
    for (const thread of [false, true]) {
      const defaults = [];
      const tail = thread ? sdk.threads.tail(id, "sthr_primary") : sdk.tail(id);
      for await (const event of tail) defaults.push(event);
      expect(defaults.map(event => event.type)).toEqual(["agent.message", "agent.message", "agent.message_chunk"]);
      const strict = thread ? sdk.threads.tail(id, "sthr_primary", { replay: false, include: [] }) : sdk.tail(id, { replay: false, include: [] });
      expect(await Array.fromAsync(strict)).toEqual([]);
      expect(streamEvents.mock.lastCall?.[1]).toMatchObject({ replay: false, include: [], lastEventId: undefined });
    }
  });

  it("submits typed confirmations, custom results, outcomes and existing message/interrupt events", async () => {
    const { sdk, id, appendEvent } = await fixture();
    const events: SessionUserEvent[] = [
      { type: "user.tool_confirmation", tool_use_id: "tool-1", result: "allow" },
      { type: "user.custom_tool_result", custom_tool_use_id: "custom-1", content: [{ type: "text", text: "result" }], is_error: false },
      { type: "user.define_outcome", description: "Works", rubric: { type: "file", file_id: "file-1" }, max_iterations: 3 },
    ];
    await sdk.sendEvents(id, events);
    await sdk.message(id, "hello");
    await sdk.interrupt(id);
    expect(appendEvent.mock.calls.map(call => call[1])).toEqual([...events, { type: "user.message", content: [{ type: "text", text: "hello" }] }, { type: "user.interrupt" }]);
    await expect(sdk.sendEvents(id, [])).rejects.toMatchObject({ status: 400 });
    await expect(sdk.sendEvents(id, [{ type: "agent.message", content: [] } as unknown as SessionUserEvent])).rejects.toMatchObject({ status: 400 });
    await sdk.archive(id);
    await expect(sdk.sendEvents(id, events)).rejects.toMatchObject({ status: 409 });
    await expect(sdk.sendEvents("absent", events)).rejects.toMatchObject({ status: 404 });
  });

  it("uses creation Idempotency-Key, checks conflicts and preserves real snapshot validation", async () => {
    type Record = { request_fingerprint: string; resource_id: string | null; response_status: number | null; response: unknown | null };
    const records = new Map<string, Record>();
    const idempotency: NonNullable<SessionRoutesDeps["createIdempotency"]> = {
      async begin(input) {
        if (records.has(input.key)) return "exists";
        records.set(input.key, { request_fingerprint: input.fingerprint, resource_id: null, response_status: null, response: null });
        return "created";
      },
      async get(input) { return records.get(input.key) ?? null; },
      async complete(input) { Object.assign(records.get(input.key)!, { resource_id: input.resourceId, response_status: input.responseStatus, response: input.response }); },
    };
    const { sdk, agent, agents, sessions } = await fixture({ createIdempotency: idempotency });
    const input = { agent: { id: agent.id, version: 1 }, environment_id: "env", title: "idempotent" };
    const first = await sdk.create(input, { idempotencyKey: "same" });
    expect((await sdk.create(input, { idempotencyKey: "same" })).id).toBe(first.id);
    expect((await sessions.list({ tenantId: "tenant" })).length).toBe(2);
    await expect(sdk.create({ ...input, title: "different" }, { idempotencyKey: "same" })).rejects.toMatchObject({ status: 409 });
    await expect(sdk.create({ ...input, agent: { id: agent.id, version: 99 } })).rejects.toMatchObject({ status: 404 });
    // Existing historical Agent configurations with floating skill bindings remain rejected.
    const legacy = await agents.create({ tenantId: "tenant", input: { name: "legacy", model: "test", system: "test" } });
    const originalGet = agents.get.bind(agents);
    vi.spyOn(agents, "get").mockImplementation(async opts => {
      const row = await originalGet(opts);
      return row?.id === legacy.id ? { ...row, skills: [{ skill_id: "skill", type: "prompt", version: "latest" }] } : row;
    });
    await expect(sdk.create({ agent: legacy.id, environment_id: "env" })).rejects.toMatchObject({ status: 422 });
  });

  it("applies real multi-Agent/search/date/archive filters and page pagination", async () => {
    const { sdk, id, sessions, agent } = await fixture({ anthropicSdkCompat: true });
    const second = await sessions.create({ tenantId: "tenant", agentId: "other", environmentId: "env", title: "SDK second", agentSnapshot: agent });
    expect((await sdk.list({ agent_ids: [agent.id], agent_id: "not-this", q: "SDK", created_after: "2020-01-01", created_before: "2100-01-01" })).data.map(row => row.id)).toEqual([id]);
    const page = await sdk.list({ limit: 1 });
    expect(page.data).toHaveLength(1);
    expect(page.next_page).toBeTruthy();
    const next = await sdk.list({ limit: 1, page: page.next_page! });
    expect(next.data).toHaveLength(1);
    expect(next.data[0].id).not.toBe(page.data[0].id);
    await sdk.archive(second.session.id);
    expect((await sdk.list({ agent_ids: ["other"] })).data).toEqual([]);
    expect((await sdk.list({ agent_ids: ["other"], include_archived: true })).data.map(row => row.id)).toEqual([second.session.id]);
    await expect(sdk.list({ created_after: "invalid" })).rejects.toMatchObject({ status: 400 });
    await expect(sdk.list({ agent_ids: Array.from({ length: 51 }, (_, i) => `a-${i}`) })).rejects.toMatchObject({ status: 400 });
    await expect(sdk.list({ include_ask_oma: true })).rejects.toMatchObject({ status: 403 });
    await expect(sdk.list({ page: "page", cursor: "cursor" })).rejects.toMatchObject({ status: 400 });
  });

  it("reads Node's pending queue limitation and actual trajectory envelope", async () => {
    const { sdk, id, getPending, agent } = await fixture();
    expect(await sdk.pending(id, { session_thread_id: "sthr_primary", include_cancelled: true })).toEqual({ data: [], has_more: false });
    expect(getPending.mock.lastCall).toEqual([id, { rawSearch: "?session_thread_id=sthr_primary&include_cancelled=true" }]);
    const trajectory = await sdk.trajectory(id);
    expect(trajectory).toMatchObject({ schema_version: "oma.trajectory.v1", session_id: id, agent_config: { id: agent.id }, events: [], summary: { num_events: 0 } });
    await expect(sdk.pending("absent")).rejects.toMatchObject({ status: 404 });
    await expect(sdk.trajectory("absent")).rejects.toMatchObject({ status: 404 });
  });

  it("returns additive model provider diagnostics through the actual Node REST route and SDK", async () => {
    const events = [
      { type: "span.model_request_start", id: "mr-1", model: "test-model" },
      { type: "span.model_request_end", id: "end-1", model: "test-model", model_request_start_id: "mr-1", is_error: true,
        provider_http_status: 429, provider_request_id: "provider-req", provider_error_code: "rate_limit_exceeded", error_message: "rate_limit_exceeded: retry later" },
    ] as SessionEvent[];
    const { sdk, id } = await fixture({}, false, undefined, events);
    const trajectory = await sdk.trajectory(id);
    const start = trajectory.events.find((event) => event.type === "span.model_request_start");
    expect(trajectory.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "span.model_request_end", model_request_start_id: start?.id, provider_http_status: 429,
        provider_request_id: "provider-req", provider_error_code: "rate_limit_exceeded" }),
    ]));
  });

  it("persists Session model request spans in Node's SQL event store and returns their pairing through Trajectory and SDK", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const sql = sqliteQuotaClient(db);
      await ensureSchema(sql);
      await sql.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, status TEXT)");
      const hub = new InProcessEventStreamHub();
      const f = await fixture({}, false, undefined, [], () => new NodeSessionRouter({
        sql,
        hub,
        registry: {} as never,
        newEventLog: (id) => new SqlEventLog(sql, id, (event) => {
          if (!event.id) event.id = generateEventId();
          if (!event.ts) event.ts = Date.now();
        }),
      }));
      const created = await f.sdk.create({ agent: { id: f.agent.id, version: f.agent.version }, environment_id: "env", title: "persisted tracing" });
      const eventLog = new SqlEventLog(sql, created.id, () => {});
      const persistence: Promise<unknown>[] = [];
      const observer = createModelRequestObserver({
        broadcast: (event) => persistence.push(eventLog.appendAsync(event)),
      }, "fixture-model", { sessionId: created.id, provider: "fixture-provider", log: () => {} });
      observer.start();
      observer.error(Object.assign(new Error("Rate limit. Please retry later."), {
        statusCode: 429,
        responseHeaders: { "request-id": "provider-request-sql" },
        code: "rate_limit_exceeded",
        responseBody: JSON.stringify({ error: { code: "rate_limit_exceeded", message: "Rate limit. Please retry later." } }),
      }));
      await Promise.all(persistence);
      await eventLog.appendAsync({ type: "span.model_request_end", id: "legacy-end", model: "fixture-model", is_error: false } as SessionEvent);

      const stored = await eventLog.getEventsAsync();
      const storedStart = stored.find((event) => event.type === "span.model_request_start");
      const storedEnd = stored.find((event) => event.type === "span.model_request_end" && event.id !== "legacy-end");
      expect(stored).toHaveLength(3);
      expect(storedStart?.id).toBeTruthy();
      expect(storedEnd).toMatchObject({ model_request_start_id: storedStart?.id, provider_http_status: 429,
        provider_request_id: "provider-request-sql", provider_error_code: "rate_limit_exceeded" });
      const trajectory = await f.sdk.trajectory(created.id);
      const start = trajectory.events.find((event) => event.type === "span.model_request_start");
      const end = trajectory.events.find((event) => event.type === "span.model_request_end" && event.model_request_start_id === start?.id);
      const legacy = trajectory.events.find((event) => event.id === "legacy-end");
      expect(start?.id).toBe(storedStart?.id);
      expect(end).toMatchObject({ model_request_start_id: start?.id, provider_http_status: 429,
        provider_request_id: "provider-request-sql", provider_error_code: "rate_limit_exceeded" });
      expect(legacy).toBeDefined();
      expect(legacy).not.toHaveProperty("provider_http_status");
      expect(legacy).not.toHaveProperty("provider_request_id");
    } finally {
      db.close();
    }
  });

  it("lists capability metadata and downloads exact output bytes with encoded filenames", async () => {
    const data = [{ filename: "résumé #1.txt", size_bytes: 4, uploaded_at: "2026-10-01T00:00:00Z", media_type: "application/octet-stream" }];
    const read = vi.fn(async (_tenant, _session, filename) => filename === data[0].filename ? { body: new Uint8Array([0, 255, 42, 10]).buffer, size: 4, contentType: "application/octet-stream" } : null);
    const { sdk, id } = await fixture({ outputs: { list: async () => data, read, deleteAll: async () => {} }, sessionOutputsCapability: async () => ({ mode: "synchronized", path: "/outputs" }) });
    expect(await sdk.outputs.list(id)).toEqual({ data, has_more: false, session_outputs: { mode: "synchronized", path: "/outputs" } });
    const response = await sdk.outputs.download(id, data[0].filename);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0, 255, 42, 10]);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-length")).toBe("4");
    await expect(sdk.outputs.download(id, "missing.txt")).rejects.toMatchObject({ status: 404 });
    await expect(sdk.outputs.download(id, "../secret")).rejects.toMatchObject({ status: 400 });
    await expect(sdk.outputs.list("absent")).rejects.toMatchObject({ status: 404 });
    const unsupported = await fixture();
    expect(await unsupported.sdk.outputs.list(unsupported.id)).toEqual({ data: [], has_more: false, session_outputs: { mode: "unsupported" } });
  });
});

it("streams a queued /messages reply only after its admitted turn starts", async () => {
  const { sdk, id, streamEvents, appendEvent } = await fixture();
  let messageId: string | undefined;
  appendEvent.mockImplementation(async (_sessionId, event) => {
    messageId = event.id;
    return {
      status: 202, body: "{}",
      matchTurnStart: async (event) => event.type === "session.status_running" && event.seq === 5 ? "started" : undefined,
    };
  });
  streamEvents.mockResolvedValue({
    close() {},
    async *[Symbol.asyncIterator]() {
      for (const event of [
        { type: "user.message", id: messageId, seq: 2 },
        { type: "agent.message", seq: 3, content: [{ type: "text", text: "previous answer" }] },
        { type: "session.status_idle", seq: 4 },
        { type: "session.status_running", seq: 5 },
        { type: "agent.message", seq: 6, content: [{ type: "text", text: "queued answer" }] },
        { type: "session.status_idle", seq: 7 },
      ]) yield { data: JSON.stringify(event) };
    },
  });
  const reply = await sdk.chatComplete(id, "queued");
  expect(reply.text).toBe("queued answer");
  expect(reply.events.at(-1)?.type).toBe("session.status_idle");
  expect(JSON.stringify(reply.events)).not.toContain("previous answer");
});

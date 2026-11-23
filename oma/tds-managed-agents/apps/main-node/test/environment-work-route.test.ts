import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { EnvironmentWorkService } from "@open-managed-agents/execution-plane";
import {
  InMemoryEnvironmentWorkRepo,
  ManualClock,
  SequentialIds,
  SequentialSecrets,
} from "@open-managed-agents/execution-plane/test-fakes";
import { createInMemoryEnvironmentService } from "@open-managed-agents/environments-store/test-fakes";
import {
  buildEnvironmentWorkerRoutes,
  buildEnvironmentWorkOperatorRoutes,
  runtimeCapabilitiesView,
} from "../src/routes/environment-work.js";
import { buildEnvironmentRoutes } from "../src/routes/environments.js";

describe("environment worker routes", () => {
  it("exposes only a validated image inventory from the worker binding", () => {
    const profile = {
      schema_version: 1, profile: "oma-verification", runtimes: ["Node.js 22"],
      tools: ["Playwright CLI"], browser: ["Chromium"], file_formats: ["zip"],
      network_clients: ["ssh", "sftp"], intended_use: ["Web E2E"], limitations: ["No native iOS"],
      secret: "discard this field",
    };
    const view = runtimeCapabilitiesView({ provider: "opensandbox", capability_fingerprint: "abc", capabilities: {
      sandbox_provider: "opensandbox", opensandbox_url: "https://internal.example",
      image_capabilities: profile,
    } });
    expect(view.capabilities.image_capabilities).toMatchObject({ profile: "oma-verification", tools: ["Playwright CLI"] });
    expect(JSON.stringify(view)).not.toContain("internal.example");
    expect(JSON.stringify(view)).not.toContain("discard this field");
  });
  it("includes Environment readiness in the list contract", async () => {
    const { service: environments } = createInMemoryEnvironmentService();
    const ready = await environments.create({
      tenantId: "tenant-1",
      name: "Ready sandbox",
      config: { type: "isolated_sandbox" },
      status: "ready",
    });
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      await next();
    });
    app.route("/v1/environments", buildEnvironmentRoutes({ environments, sessions: {} }));

    const response = await app.request("/v1/environments");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: [expect.objectContaining({ id: ready.id, status: "ready" })],
    });
  });

  it("includes the declared worker image capabilities in Environment choices", async () => {
    const { service: environments } = createInMemoryEnvironmentService();
    const env = await environments.create({
      tenantId: "tenant-1", name: "Browser verification", config: { type: "isolated_sandbox" }, status: "ready",
    });
    const image = {
      schema_version: 1, profile: "oma-verification", runtimes: ["Node.js 22"],
      tools: ["Playwright CLI"], browser: ["Chromium"], file_formats: ["zip"],
      network_clients: ["ssh", "sftp"], intended_use: ["Web E2E"], limitations: ["No native iOS"],
    };
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/v1/environments", buildEnvironmentRoutes({
      environments, sessions: {},
      runtimeBindings: { getRuntimeBinding: async ({ environmentId }) =>
        environmentId === env.id ? { capabilities: { image_capabilities: image }, capability_fingerprint: "fingerprint-1" } : null,
        list: async () => [{ status: "online", capability_fingerprint: "fingerprint-1" }] },
    }));
    const response = await app.request("/v1/environments");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: [{
      id: env.id, reported_image_capabilities: image, reported_image_capabilities_status: "online",
    }] });
  });

  it("does not allow OMA-managed Quick Start environments to be modified or deleted", async () => {
    const { service: environments } = createInMemoryEnvironmentService();
    const quickStart = await environments.create({
      tenantId: "tenant-1",
      name: "Quick Start execution",
      config: { type: "local_subprocess", kind: "built_in", default: true },
      status: "ready",
    });
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      await next();
    });
    app.route("/v1/environments", buildEnvironmentRoutes({ environments, sessions: {} }));

    const update = await app.request(`/v1/environments/${quickStart.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "renamed" }),
    });
    const remove = await app.request(`/v1/environments/${quickStart.id}`, { method: "DELETE" });

    expect(update.status).toBe(409);
    expect(remove.status).toBe(409);
  });

  it("returns the synthetic local runtime environment by id", async () => {
    const { service: environments } = createInMemoryEnvironmentService();
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      await next();
    });
    app.route(
      "/v1/environments",
      buildEnvironmentRoutes({
        environments,
        sessions: {},
        localRuntimeEnvId: "env-local-runtime",
      }),
    );

    const response = await app.request("/v1/environments/env-local-runtime");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: "env-local-runtime",
      name: "Local Runtime",
      config: {
        type: "local",
        kind: "built_in",
      },
      status: "ready",
    });
  });

  it("retires the legacy built-in bootstrap endpoint", async () => {
    const { service: environments } = createInMemoryEnvironmentService();
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      await next();
    });
    app.route(
      "/v1/environments",
      buildEnvironmentRoutes({
        environments,
        sessions: {},
      }),
    );

    const first = await app.request("/v1/environments/bootstrap-built-in", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Built-in sandbox" }),
    });
    expect(first.status).toBe(410);
  });

  it("authenticates an environment worker and exposes poll/ack/heartbeat", async () => {
    const clock = new ManualClock(Date.parse("2026-07-10T00:00:00.000Z"));
    const workerTouches: unknown[] = [];
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      clock,
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    const queued = await work.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    const app = new Hono();
    app.route(
      "/v1/environments",
      buildEnvironmentWorkerRoutes({
        work,
        authenticate: async ({ environmentId, apiKey }) =>
          environmentId === "env-1" && apiKey === "env-key"
            ? { tenantId: "tenant-1" }
            : null,
        reportSandboxOperationResult: async () => {},
        reportSandbox: async () => {},
        reportWorkFailure: async () => {},
        workers: {
          touch: async (input) => {
            workerTouches.push(input);
          },
        },
      }),
    );

    const denied = await app.request("/v1/environments/env-1/work/poll", {
      headers: { "x-api-key": "wrong" },
    });
    expect(denied.status).toBe(401);

    const polled = await app.request("/v1/environments/env-1/work/poll", {
      headers: {
        "x-api-key": "env-key",
        "anthropic-worker-id": "worker-a",
        "oma-worker-name": "worker-a",
        "user-agent": "oma-test-worker/1.0",
        "x-forwarded-for": "10.10.0.7, 127.0.0.1",
        "oma-worker-capability-fingerprint":
          "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
        "oma-worker-capabilities": Buffer.from(
          JSON.stringify({
            sandbox_provider: "openshell",
            openshell_image: "ant-worker:1.9.2",
          }),
          "utf8",
        ).toString("base64url"),
      },
    });
    expect(polled.status).toBe(200);
    expect(await polled.json()).toMatchObject({
      id: queued.id,
      lease_epoch: 0,
      state: "queued",
      secret: "work-secret-1",
    });
    expect(workerTouches).toEqual([
      expect.objectContaining({
        tenantId: "tenant-1",
        environmentId: "env-1",
        workerId: "worker-a",
        polled: true,
        sourceAddress: "10.10.0.7",
        userAgent: "oma-test-worker/1.0",
        capabilityFingerprint:
          "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
        capabilityJson: JSON.stringify({
          sandbox_provider: "openshell",
          openshell_image: "ant-worker:1.9.2",
        }),
      }),
      expect.objectContaining({
        tenantId: "tenant-1",
        environmentId: "env-1",
        workerId: "worker-a",
        polled: true,
        workId: queued.id,
        sourceAddress: "10.10.0.7",
        userAgent: "oma-test-worker/1.0",
        capabilityFingerprint:
          "abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
        capabilityJson: JSON.stringify({
          sandbox_provider: "openshell",
          openshell_image: "ant-worker:1.9.2",
        }),
      }),
    ]);

    const ack = await app.request(
      `/v1/environments/env-1/work/${queued.id}/ack`,
      {
        method: "POST",
        headers: {
          "x-api-key": "env-key",
          "anthropic-worker-id": "worker-a",
          "oma-worker-name": "worker-a",
        },
      },
    );
    expect(ack.status).toBe(200);
    const acknowledged = await ack.json() as { lease_epoch: number; state: string };
    expect(acknowledged).toMatchObject({ lease_epoch: 1, state: "starting" });

    clock.advance(1_000);
    const heartbeat = await app.request(
      `/v1/environments/env-1/work/${queued.id}/heartbeat?expected_last_heartbeat=NO_HEARTBEAT&desired_ttl_seconds=30&lease_epoch=${acknowledged.lease_epoch}`,
      {
        method: "POST",
        headers: {
          "x-api-key": "env-key",
          "anthropic-worker-id": "worker-a",
          "oma-worker-name": "worker-a",
        },
      },
    );
    expect(heartbeat.status).toBe(200);
    expect(await heartbeat.json()).toEqual({
      type: "work_heartbeat",
      last_heartbeat: "2026-07-10T00:00:01.000Z",
      lease_extended: true,
      state: "active",
      ttl_seconds: 30,
    });
    expect(workerTouches).toEqual([
      expect.objectContaining({ workerId: "worker-a", polled: true }),
      expect.objectContaining({ workerId: "worker-a", polled: true, workId: queued.id }),
      expect.objectContaining({ workerId: "worker-a", polled: false, workId: queued.id }),
      expect.objectContaining({ workerId: "worker-a", polled: false, workId: queued.id }),
    ]);
  });

  it("filters poll responses by requested worker role", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    await work.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    await work.enqueueSandboxDestroy({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      sandboxId: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
    });
    const app = new Hono();
    app.route(
      "/v1/environments",
      buildEnvironmentWorkerRoutes({
        work,
        authenticate: async () => ({ tenantId: "tenant-1" }),
        reportSandboxOperationResult: async () => {},
        reportSandbox: async () => {},
        reportWorkFailure: async () => {},
      }),
    );

    const destroy = await app.request(
      "/v1/environments/env-1/work/poll?work_types=sandbox.destroy",
      {
        headers: {
          "x-api-key": "env-key",
          "anthropic-worker-id": "sandbox-worker",
          "oma-worker-name": "sandbox-worker",
        },
      },
    );
    expect(destroy.status).toBe(200);
    expect(await destroy.json()).toMatchObject({
      data: {
        type: "sandbox.destroy",
        sandbox_id: "oma-session-1-g1",
      },
    });

    const session = await app.request(
      "/v1/environments/env-1/work/poll?work_types=session",
      {
        headers: {
          "x-api-key": "env-key",
          "anthropic-worker-id": "brain-worker",
          "oma-worker-name": "brain-worker",
        },
      },
    );
    expect(session.status).toBe(200);
    expect(await session.json()).toMatchObject({
      data: { type: "session", id: "session-1" },
    });

    const invalid = await app.request(
      "/v1/environments/env-1/work/poll?work_types=nope",
      { headers: { "x-api-key": "env-key" } },
    );
    expect(invalid.status).toBe(400);
  });

  it("rejects workers that do not present a stable worker name matching their worker id", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    const app = new Hono();
    app.route(
      "/v1/environments",
      buildEnvironmentWorkerRoutes({
        work,
        authenticate: async () => ({ tenantId: "tenant-1" }),
        reportSandboxOperationResult: async () => {},
        reportSandbox: async () => {},
        reportWorkFailure: async () => {},
      }),
    );

    const missingName = await app.request("/v1/environments/env-1/work/poll", {
      headers: {
        "x-api-key": "env-key",
        "anthropic-worker-id": "fca-vm-dev-edge-3.synnex.org:uuid-1",
      },
    });
    expect(missingName.status).toBe(400);
    expect(await missingName.json()).toMatchObject({
      error: { code: "missing_worker_name" },
    });

    const mismatch = await app.request("/v1/environments/env-1/work/poll", {
      headers: {
        "x-api-key": "env-key",
        "anthropic-worker-id": "fca-vm-dev-edge-3.synnex.org:uuid-1",
        "oma-worker-name": "TEST-Builtin",
      },
    });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({
      error: { code: "worker_identity_mismatch" },
    });
  });

  it("rejects a worker whose reported provider differs from its Environment binding", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    const app = new Hono();
    app.route(
      "/v1/environments",
      buildEnvironmentWorkerRoutes({
        work,
        authenticate: async () => ({ tenantId: "tenant-1" }),
        runtimeBindings: {
          bindRuntime: async () => ({ ok: false, provider: "opensandbox" }),
        },
        reportSandboxOperationResult: async () => {},
        reportSandbox: async () => {},
        reportWorkFailure: async () => {},
      }),
    );

    const response = await app.request("/v1/environments/env-1/work/poll", {
      headers: {
        "x-api-key": "env-key",
        "anthropic-worker-id": "worker-a:uuid-1",
        "oma-worker-name": "worker-a",
        "oma-worker-capability-fingerprint": "0123456789abcdef0123456789abcdef",
        "oma-worker-capabilities": Buffer.from(
          JSON.stringify({ sandbox_provider: "openshell" }),
          "utf8",
        ).toString("base64url"),
      },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "worker_runtime_mismatch" },
    });
  });

  it("blocks removed workers from polling work", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    await work.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    const app = new Hono();
    app.route(
      "/v1/environments",
      buildEnvironmentWorkerRoutes({
        work,
        authenticate: async () => ({ tenantId: "tenant-1" }),
        reportSandboxOperationResult: async () => {},
        reportSandbox: async () => {},
        reportWorkFailure: async () => {},
        workers: {
          touch: async () => false,
        },
      }),
    );

    const blocked = await app.request("/v1/environments/env-1/work/poll", {
      headers: {
        "x-api-key": "env-key",
        "anthropic-worker-id": "removed-worker",
        "oma-worker-name": "removed-worker",
      },
    });
    expect(blocked.status).toBe(423);
    expect(await blocked.json()).toMatchObject({
      error: {
        code: "worker_removed",
      },
    });
  });

  it("accepts sandbox operation result reports from an environment worker", async () => {
    const reported: unknown[] = [];
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    const app = new Hono();
    app.route(
      "/v1/environments",
      buildEnvironmentWorkerRoutes({
        work,
        authenticate: async () => ({ tenantId: "tenant-1" }),
        reportSandbox: async () => {},
        reportWorkFailure: async () => {},
        reportSandboxOperationResult: async (input) => {
          reported.push(input);
        },
      }),
    );

    const response = await app.request(
      "/v1/environments/env-1/work/work-1/result",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": "env-key",
          "anthropic-worker-id": "sandbox-worker",
          "oma-worker-name": "sandbox-worker",
        },
        body: JSON.stringify({
          session_id: "session-1",
          ok: true,
          result: "done",
        }),
      },
    );

    expect(response.status).toBe(202);
    expect(reported).toEqual([
      expect.objectContaining({
        tenantId: "tenant-1",
        environmentId: "env-1",
        workId: "work-1",
        sessionId: "session-1",
        ok: true,
        resultText: "done",
      }),
    ]);
  });

  it("lets an authenticated operator mint worker keys and stop work", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    const queued = await work.enqueueSession({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    });
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      await next();
    });
    app.route(
      "/v1/environments",
      buildEnvironmentWorkOperatorRoutes({
        work,
        environmentExists: async () => true,
        keys: {
          mint: async ({ environmentId, name }) => ({
            id: "envkey-1",
            environment_id: environmentId,
            name,
            prefix: "oma_env_example",
            key: "oma_env_raw-once",
            created_at: "2026-07-10T00:00:00.000Z",
          }),
          list: async () => [],
          revoke: async () => true,
        },
        workers: {
          list: async ({ environmentId }) => [
            {
              tenant_id: "tenant-1",
              environment_id: environmentId,
              worker_id: "sandbox-linux-01:abc",
              first_seen_at: "2026-07-10T00:00:00.000Z",
              last_seen_at: "2026-07-10T00:00:05.000Z",
              last_poll_at: "2026-07-10T00:00:05.000Z",
              last_work_id: null,
              work_types: ["sandbox.create", "sandbox.exec"],
              status: "online",
            },
          ],
          delete: async ({ workerId }) => workerId === "sandbox-linux-01:abc",
          getRuntimeBinding: async () => ({
            provider: "opensandbox",
            capability_fingerprint: "capability-fingerprint",
            capabilities: {
              sandbox_provider: "opensandbox",
              opensandbox_image: "ghcr.io/agent-infra/sandbox:1.11.0",
              sandbox_work_dir: "/sandbox/workspace",
              opensandbox_url: "https://sandbox.internal.example",
              openshell_policy_sha256: "secret-policy-hash",
            },
          }),
        },
      }),
    );

    const key = await app.request("/v1/environments/env-1/worker_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "general-pool" }),
    });
    expect(key.status).toBe(201);
    expect(await key.json()).toMatchObject({ key: "oma_env_raw-once" });

    const workers = await app.request("/v1/environments/env-1/workers");
    expect(workers.status).toBe(200);
    expect(await workers.json()).toMatchObject({
      data: [
        {
          worker_id: "sandbox-linux-01:abc",
          status: "online",
          work_types: ["sandbox.create", "sandbox.exec"],
        },
      ],
    });

    const runtimeCapabilities = await app.request(
      "/v1/environments/env-1/runtime_capabilities",
    );
    expect(runtimeCapabilities.status).toBe(200);
    expect(await runtimeCapabilities.json()).toEqual({
      data: {
        provider: "opensandbox",
        capability_fingerprint: "capability-fingerprint",
        capabilities: {
          sandbox_provider: "opensandbox",
          opensandbox_image: "ghcr.io/agent-infra/sandbox:1.11.0",
          sandbox_work_dir: "/sandbox/workspace",
        },
      },
    });

    const deletedWorker = await app.request(
      "/v1/environments/env-1/workers/sandbox-linux-01%3Aabc",
      { method: "DELETE" },
    );
    expect(deletedWorker.status).toBe(200);
    expect(await deletedWorker.json()).toMatchObject({
      type: "environment_worker_deleted",
      id: "sandbox-linux-01:abc",
    });

    const stop = await app.request(
      `/v1/environments/env-1/work/${queued.id}/stop`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ force: true }),
      },
    );
    expect(stop.status).toBe(200);
    expect(await stop.json()).toMatchObject({ state: "stopped" });
  });
});

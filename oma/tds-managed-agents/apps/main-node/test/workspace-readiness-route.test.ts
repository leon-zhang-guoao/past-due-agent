import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  buildWorkspaceReadinessRoutes,
  type WorkspaceReadinessDeps,
} from "../src/routes/workspace-readiness.js";

function appFor(overrides: Partial<WorkspaceReadinessDeps> = {}) {
  const deps: WorkspaceReadinessDeps = {
    requiresWorker: true,
    hasFallbackModel: false,
    models: {
      getDefault: async () => null,
      getApiKey: async () => null,
    },
    environments: { list: async () => [] },
    workers: { list: async () => [] },
    apiKeys: { listByTenant: async () => [] },
    ...overrides,
  };
  const app = new Hono<{ Variables: { tenant_id: string } }>();
  app.use("*", async (c, next) => {
    c.set("tenant_id", "tenant-1");
    await next();
  });
  app.route("/v1/oma/workspace", buildWorkspaceReadinessRoutes(deps));
  return app;
}

describe("workspace readiness routes", () => {
  it("reports concrete blockers for an empty personal workspace", async () => {
    const response = await appFor().request("/v1/oma/workspace/readiness");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      type: "workspace_readiness",
      status: "not_configured",
      checks: {
        model: { status: "missing" },
        environment: { status: "missing" },
        execution: { status: "missing_environment", online_workers: 0 },
        api_access: { status: "missing", key_count: 0 },
        preflight: { status: "not_run" },
      },
      blockers: [
        { code: "model_missing", action: { href: "/model-cards" } },
        { code: "environment_missing", action: { href: "/environments" } },
      ],
    });
  });

  it("makes a new workspace ready for Quick Start when embedded execution provides a built-in environment", async () => {
    const environments: Array<{ id: string; name: string; config: { type: string; kind: string; default: boolean } }> = [];
    const ensureEnvironment = vi.fn(async () => {
      environments.push({
        id: "env-quick-start",
        name: "Quick Start execution",
        config: { type: "local_subprocess", kind: "built_in", default: true },
      });
    });

    const response = await appFor({
      requiresWorker: false,
      hasFallbackModel: true,
      fallbackModelId: "litellm-default",
      environments: { list: async () => environments },
      quickStart: { ensureEnvironment },
    }).request("/v1/oma/workspace/readiness");

    expect(response.status).toBe(200);
    expect(ensureEnvironment).toHaveBeenCalledWith({ tenantId: "tenant-1" });
    expect(await response.json()).toMatchObject({
      status: "ready",
      modelId: "litellm-default",
      environmentId: "env-quick-start",
      checks: {
        model: { source: "deployment_fallback" },
        environment: {
          status: "ready",
          source: "deployment_builtin",
          environment_id: "env-quick-start",
        },
        execution: { status: "ready", requires_worker: false },
      },
      blockers: [],
    });
  });

  it("requires an online worker with sandbox operation capabilities", async () => {
    const response = await appFor({
      models: {
        getDefault: async () => ({ id: "mc-1", model_id: "model-1" }),
        getApiKey: async () => "secret",
      },
      environments: {
        list: async () => [{ id: "env-1", name: "Built-in", config: { kind: "built_in", default: true } }],
      },
      workers: {
        list: async () => [{
          worker_id: "worker-1",
          status: "online",
          work_types: ["session"],
        }],
      },
    }).request("/v1/oma/workspace/readiness");

    expect(await response.json()).toMatchObject({
      status: "degraded",
      checks: {
        model: { status: "ready", card_id: "mc-1" },
        environment: { status: "ready", environment_id: "env-1" },
        execution: {
          status: "incompatible_worker",
          online_workers: 1,
          compatible_workers: 0,
        },
      },
      blockers: [{ code: "worker_incompatible", action: { href: "/environments/env-1" } }],
    });
  });

  it("keeps Quick Start ready without a worker when external execution is enabled", async () => {
    const response = await appFor({
      environments: {
        list: async () => [{
          id: "env-quick-start",
          name: "Quick Start execution",
          config: { type: "local_subprocess", kind: "built_in", default: true },
        }],
      },
    }).request("/v1/oma/workspace/readiness");

    const body = await response.json();
    expect(body).toMatchObject({
      status: "not_configured",
      checks: {
        environment: { status: "ready", source: "deployment_builtin" },
        execution: { status: "ready", requires_worker: false },
      },
    });
    expect(body.blockers).not.toContainEqual(expect.objectContaining({ code: "environment_missing" }));
  });

  it("prefers Quick Start over a legacy default environment", async () => {
    const response = await appFor({
      hasFallbackModel: true,
      fallbackModelId: "litellm-default",
      environments: {
        list: async () => [
          { id: "env-legacy", name: "Legacy default", config: { type: "self_hosted", default: true } },
          { id: "env-quick-start", name: "Quick Start execution", config: { type: "local_subprocess", kind: "built_in", default: true } },
        ],
      },
    }).request("/v1/oma/workspace/readiness");

    expect(await response.json()).toMatchObject({
      status: "ready",
      environmentId: "env-quick-start",
      checks: { execution: { requires_worker: false } },
    });
  });

  it("reports ready when model, default environment, and compatible worker are available", async () => {
    const response = await appFor({
      models: {
        getDefault: async () => ({ id: "mc-1", model_id: "model-1" }),
        getApiKey: async () => "secret",
      },
      environments: {
        list: async () => [{ id: "env-1", name: "Built-in", config: { kind: "built_in", default: true } }],
      },
      workers: {
        list: async () => [{
          worker_id: "worker-1",
          status: "online",
          work_types: ["sandbox.create", "sandbox.exec", "sandbox.destroy"],
        }],
      },
      apiKeys: { listByTenant: async () => [{ id: "ak-1" }] },
    }).request("/v1/oma/workspace/readiness");

    expect(await response.json()).toMatchObject({
      status: "ready",
      checks: {
        execution: { status: "ready", compatible_workers: 1 },
        api_access: { status: "ready", key_count: 1 },
      },
      blockers: [],
    });
  });

  it("uses org model defaults but still requires a workspace environment", async () => {
    const response = await appFor({
      orgDefaults: {
        getModelDefault: async () => ({
          source: "org_default",
          cardId: "mc-org",
          modelId: "model-org",
        }),
      },
    }).request("/v1/oma/workspace/readiness");

    expect(await response.json()).toMatchObject({
      status: "not_configured",
      modelId: "model-org",
      checks: {
        model: {
          status: "ready",
          source: "org_default",
          card_id: "mc-org",
          model_id: "model-org",
        },
        environment: {
          status: "missing",
        },
        execution: {
          status: "missing_environment",
        },
      },
      blockers: [{
        code: "environment_missing",
        action: { label: "Configure environment" },
      }],
    });
  });

  it("runs model and sandbox probes only on explicit preflight", async () => {
    const probeModel = vi.fn(async () => ({ detail: "Model responded" }));
    const probeSandbox = vi.fn(async () => ({ detail: "Sandbox command completed" }));
    const app = appFor({
      models: {
        getDefault: async () => ({ id: "mc-1", model_id: "model-1" }),
        getApiKey: async () => "secret",
      },
      environments: {
        list: async () => [{ id: "env-1", name: "Built-in", config: { kind: "built_in", default: true } }],
      },
      workers: {
        list: async () => [{
          worker_id: "worker-1",
          status: "online",
          work_types: ["sandbox.create", "sandbox.exec", "sandbox.destroy"],
        }],
      },
      preflight: { probeModel, probeSandbox },
    });

    const getResponse = await app.request("/v1/oma/workspace/readiness");
    expect(getResponse.status).toBe(200);
    expect(probeModel).not.toHaveBeenCalled();
    expect(probeSandbox).not.toHaveBeenCalled();

    const response = await app.request("/v1/oma/workspace/preflight", { method: "POST" });
    expect(response.status).toBe(200);
    expect(probeModel).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      modelId: "model-1",
    });
    expect(probeSandbox).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      environmentId: "env-1",
    });
    expect(await response.json()).toMatchObject({
      type: "workspace_preflight",
      status: "passed",
      checks: {
        model: { status: "passed", detail: "Model responded" },
        sandbox: { status: "passed", detail: "Sandbox command completed" },
      },
    });
  });

  it("runs preflight probes in workspace scope when org model defaults are used", async () => {
    const probeModel = vi.fn(async () => ({ detail: "Org model responded" }));
    const probeSandbox = vi.fn(async () => ({ detail: "Workspace sandbox completed" }));
    const app = appFor({
      environments: {
        list: async () => [{ id: "env-1", name: "Built-in", config: { kind: "built_in", default: true } }],
      },
      orgDefaults: {
        getModelDefault: async () => ({
          source: "org_default",
          cardId: "mc-org",
          modelId: "model-org",
        }),
      },
      workers: {
        list: async () => [{
          worker_id: "worker-1",
          status: "online",
          work_types: ["sandbox.create", "sandbox.exec", "sandbox.destroy"],
        }],
      },
      preflight: { probeModel, probeSandbox },
    });

    const response = await app.request("/v1/oma/workspace/preflight", { method: "POST" });

    expect(response.status).toBe(200);
    expect(probeModel).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      modelId: "model-org",
    });
    expect(probeSandbox).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      environmentId: "env-1",
    });
    expect(await response.json()).toMatchObject({
      status: "passed",
      checks: {
        model: { detail: "Org model responded" },
        sandbox: { detail: "Workspace sandbox completed" },
      },
    });
  });

  it("returns failed probes as a completed diagnostic result", async () => {
    const app = appFor({
      models: {
        getDefault: async () => ({ id: "mc-1", model_id: "model-1" }),
        getApiKey: async () => "secret",
      },
      environments: {
        list: async () => [{ id: "env-1", name: "Built-in", config: { kind: "built_in", default: true } }],
      },
      workers: {
        list: async () => [{
          worker_id: "worker-1",
          status: "online",
          work_types: ["sandbox.create", "sandbox.exec", "sandbox.destroy"],
        }],
      },
      preflight: {
        probeModel: async () => { throw new Error("model unavailable"); },
        probeSandbox: async () => ({ detail: "Sandbox command completed" }),
      },
    });

    const response = await app.request("/v1/oma/workspace/preflight", { method: "POST" });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "failed",
      checks: {
        model: { status: "failed", error: "model unavailable" },
        sandbox: { status: "passed", detail: "Sandbox command completed" },
      },
    });
  });
});

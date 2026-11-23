import { Hono } from "hono";
import type { EnvironmentConfig } from "@open-managed-agents/shared";
import {
  EnvironmentService,
  toEnvironmentConfig,
  EnvironmentNotFoundError,
} from "@open-managed-agents/environments-store";
import type { EnvironmentWorkerKeyMeta } from "../lib/environment-worker-key-store.js";
import { safeImageCapabilities } from "./environment-work.js";

type Vars = { tenant_id: string; user_id?: string };

interface EnvironmentRouteDeps {
  environments: EnvironmentService;
  quickStart?: { ensureEnvironment(input: { tenantId: string }): Promise<unknown> };
  /** Enables the Node-only Anthropic SDK pagination contract. */
  anthropicSdkCompat?: boolean;
  localRuntimeEnvId?: string;
  enterpriseDnsSummary?(tenantId: string): Promise<{
    enabled: boolean; active: { deployment_id: string; profile_id: string; revision: string } | null;
    last_organization_check_at: string | null;
  }>;
  runtimeBindings?: {
    getRuntimeBinding(input: { tenantId: string; environmentId: string }): Promise<{
      capabilities: Record<string, unknown>;
      capability_fingerprint: string;
    } | null>;
    list(input: { tenantId: string; environmentId: string }): Promise<Array<{
      status: "online" | "stale";
      capability_fingerprint?: string | null;
    }>>;
  };
  workerKeys?: {
    list(input: {
      tenantId: string;
      environmentId: string;
    }): Promise<EnvironmentWorkerKeyMeta[]>;
    mint(input: {
      tenantId: string;
      environmentId: string;
      name: string;
    }): Promise<{ id: string; environment_id: string; name: string; prefix: string; created_at: string; key: string }>;
  };
  sessions: { hasActiveByEnvironment?: (opts: { tenantId: string; environmentId: string }) => Promise<boolean> };
}

export function buildEnvironmentRoutes(deps: EnvironmentRouteDeps) {
  const app = new Hono<{ Variables: Vars }>();
  const { environments } = deps;

  async function withReportedImageCapabilities<T extends EnvironmentConfig>(tenantId: string, env: T): Promise<T> {
    const binding = await deps.runtimeBindings?.getRuntimeBinding({ tenantId, environmentId: env.id });
    const image = safeImageCapabilities(binding?.capabilities.image_capabilities);
    if (!image) return env;
    const workers = await deps.runtimeBindings?.list({ tenantId, environmentId: env.id }) ?? [];
    const status = workers.some((worker) => worker.status === "online" &&
      worker.capability_fingerprint === binding?.capability_fingerprint) ? "online" : "stale";
    return {
      ...env,
      reported_image_capabilities: image as unknown as EnvironmentConfig["reported_image_capabilities"],
      reported_image_capabilities_status: status,
    };
  }

  // POST /v1/environments — create environment
  app.post("/", async (c) => {
    const tenantId = c.get("tenant_id");
    const body = (await c.req.json()) as {
      name: string;
      description?: string;
      config?: EnvironmentConfig["config"];
    };

    if (!body.name) {
      return c.json({ error: "name is required" }, 400);
    }
    if (isBuiltInEnvironmentConfig(body.config)) {
      return c.json({ error: "Built-in environments are managed by OMA" }, 403);
    }

    const row = await environments.create({
      tenantId,
      name: body.name,
      description: body.description,
      config: normalizeEnvironmentConfig(body.config),
      status: "ready",
      sandboxWorkerName: "sandbox-default",
      imageStrategy: null,
    });

    return c.json(toEnvironmentConfig(row), 201);
  });

  // POST /v1/environments/bootstrap-built-in — idempotent setup helper
  app.post("/bootstrap-built-in", async (c) => {
    return c.json({ error: "Built-in environments are managed by OMA; use Quick Start execution." }, 410);
  });

  // GET /v1/environments — list environments (simple pagination)
  app.get("/", async (c) => {
    const tenantId = c.get("tenant_id");
    await deps.quickStart?.ensureEnvironment({ tenantId });

    // Parse limit
    const limitRaw = c.req.query("limit");
    let limit = 20;
    if (limitRaw !== undefined) {
      const parsed = parseInt(limitRaw, 10);
      if (!Number.isNaN(parsed) && parsed > 0) {
        limit = Math.min(parsed, 100);
      }
    }

    // Parse status filter
    const statusRaw = c.req.query("status");
    let status: "active" | "archived" | "any" | undefined;
    if (statusRaw !== undefined) {
      if (statusRaw === "active" || statusRaw === "archived" || statusRaw === "any") {
        status = statusRaw;
      } else {
        return c.json(
          {
            error: {
              type: "invalid_request_error",
              code: "invalid_status",
              message: `Invalid status '${statusRaw}'; expected one of active|archived|any.`,
            },
          },
          400,
        );
      }
    }

    const pageToken = c.req.query("page");
    const cursorToken = c.req.query("cursor");
    if (deps.anthropicSdkCompat && pageToken !== undefined && cursorToken !== undefined) {
      return c.json({ error: "Specify either page or cursor, not both" }, 400);
    }
    const page = await environments.listPage({
      tenantId,
      limit,
      cursor: pageToken ?? cursorToken ?? undefined,
      ...(status !== undefined ? { status } : {}),
    });

    const items = page.items;
    const hasMore = Boolean(page.nextCursor);

    return c.json({
      data: await Promise.all(items.map((row) => withReportedImageCapabilities(tenantId, toEnvironmentConfig(row)))),
      has_more: hasMore,
      ...(deps.anthropicSdkCompat ? { next_page: page.nextCursor ?? null } : {}),
    });
  });

  // GET /v1/environments/:id — get single environment
  app.get("/:id", async (c) => {
    const tenantId = c.get("tenant_id");
    const id = c.req.param("id");
    if (deps.localRuntimeEnvId && id === deps.localRuntimeEnvId) {
      return c.json(localRuntimeEnvironmentConfig(id));
    }
    const row = await environments.get({ tenantId, environmentId: id });
    if (!row) return c.json({ error: "Environment not found" }, 404);
    return c.json(await withReportedImageCapabilities(tenantId, toEnvironmentConfig(row)));
  });

  // PUT/POST /v1/environments/:id — update environment
  app.get("/:id/dns_status", async (c) => {
    const tenantId = c.get("tenant_id");
    const environmentId = c.req.param("id");
    const environment = await environments.get({ tenantId, environmentId });
    if (!environment) return c.json({ error: "Environment not found" }, 404);
    const binding = await deps.runtimeBindings?.getRuntimeBinding({ tenantId, environmentId });
    const applies = binding?.capabilities.sandbox_provider === "opensandbox";
    const summary = applies ? await deps.enterpriseDnsSummary?.(tenantId) : undefined;
    return c.json({ data: { applies_to_environment: applies, enabled: summary?.enabled ?? false,
      active: summary?.active ?? null, last_organization_check_at: summary?.last_organization_check_at ?? null } });
  });

  // PUT/POST /v1/environments/:id — update environment
  app.on(["PUT", "POST"], "/:id", async (c) => {
    const tenantId = c.get("tenant_id");
    const id = c.req.param("id");
    const existing = await environments.get({ tenantId, environmentId: id });
    if (!existing) return c.json({ error: "Environment not found" }, 404);
    if (isQuickStartEnvironment(existing.config)) {
      return c.json({ error: "Quick Start execution is managed by OMA and cannot be modified" }, 409);
    }

    const body = (await c.req.json()) as {
      name?: string;
      description?: string;
      config?: EnvironmentConfig["config"];
      metadata?: Record<string, unknown>;
    };

    const patch: Parameters<typeof environments.update>[0] = {
      tenantId,
      environmentId: id,
    };
    if (body.name !== undefined) patch.name = body.name;
    if (body.description !== undefined) patch.description = body.description;
    if (body.config !== undefined) patch.config = body.config;
    if (body.metadata !== undefined) patch.metadata = body.metadata;

    const row = await environments.update(patch);
    return c.json(toEnvironmentConfig(row));
  });

  // POST /v1/environments/:id/archive — archive environment
  app.post("/:id/archive", async (c) => {
    const tenantId = c.get("tenant_id");
    const id = c.req.param("id");
    try {
      const existing = await environments.get({ tenantId, environmentId: id });
      if (existing && isQuickStartEnvironment(existing.config)) {
        return c.json({ error: "Quick Start execution is managed by OMA and cannot be archived" }, 409);
      }
      const row = await environments.archive({
        tenantId,
        environmentId: id,
      });
      return c.json(toEnvironmentConfig(row));
    } catch (err) {
      if (err instanceof EnvironmentNotFoundError) {
        return c.json({ error: "Environment not found" }, 404);
      }
      throw err;
    }
  });

  // DELETE /v1/environments/:id — hard delete
  app.delete("/:id", async (c) => {
    const tenantId = c.get("tenant_id");
    const id = c.req.param("id");
    try {
      const existing = await environments.get({ tenantId, environmentId: id });
      if (existing && isQuickStartEnvironment(existing.config)) {
        return c.json({ error: "Quick Start execution is managed by OMA and cannot be deleted" }, 409);
      }
      await environments.delete({
        tenantId,
        environmentId: id,
      });
      return c.json({ type: "environment_deleted", id });
    } catch (err) {
      if (err instanceof EnvironmentNotFoundError) {
        return c.json({ error: "Environment not found" }, 404);
      }
      throw err;
    }
  });

  return app;
}

function isQuickStartEnvironment(config: EnvironmentConfig["config"]): boolean {
  return config.type === "local_subprocess" && config.kind === "built_in";
}

function isBuiltInEnvironmentConfig(config: EnvironmentConfig["config"] | undefined): boolean {
  return config?.kind === "built_in" ||
    config?.type === "built_in" ||
    config?.type === "built-in" ||
    config?.type === "local_subprocess";
}

function localRuntimeEnvironmentConfig(id: string): EnvironmentConfig {
  return {
    type: "environment",
    id,
    name: "Local Runtime",
    description: "Executes sessions on a connected ACP local runtime instead of an isolated sandbox.",
    config: {
      type: "local",
      kind: "built_in",
    },
    status: "ready",
    created_at: new Date(0).toISOString(),
  } as EnvironmentConfig;
}

function normalizeEnvironmentConfig(
  config: EnvironmentConfig["config"] | undefined,
): EnvironmentConfig["config"] {
  const next = config ?? { type: "self_hosted" };
  if (next.kind) return next;
  if (next.type === "built_in" || next.type === "built-in") {
    return { ...next, kind: "built_in" };
  }
  if (next.type === "cloud") {
    return { ...next, kind: "self_hosted" };
  }
  return { ...next, kind: "self_hosted" };
}

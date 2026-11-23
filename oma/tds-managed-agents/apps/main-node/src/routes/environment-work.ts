import { Hono } from "hono";
import {
  EnvironmentWorkService,
  type EnvironmentWork,
  type EnvironmentWorkDataType,
  type PolledEnvironmentWork,
  parseEnvironmentWorkDataTypes,
  WorkConflictError,
  WorkNotFoundError,
  WorkPreconditionFailedError,
  validateSandboxDnsIdentity,
  type SandboxDnsIdentity,
} from "@open-managed-agents/execution-plane";

export interface EnvironmentWorkerRouteDeps {
  work: EnvironmentWorkService;
  authenticate(input: {
    environmentId: string;
    apiKey: string;
  }): Promise<{ tenantId: string } | null>;
  runtimeBindings?: { bindRuntime(input: { tenantId: string; environmentId: string; provider: string; fingerprint: string; capabilities: Record<string, unknown> }): Promise<{ ok: boolean; provider: string; reason?: string }> };
  onRuntimeBound?: (input: {
    tenantId: string;
    environmentId: string;
  }) => void | Promise<void>;
  filterWorkTypes?(input: { tenantId: string; provider: string | null; declaration: SandboxDnsIdentity | null; workTypes: readonly EnvironmentWorkDataType[] | undefined }): Promise<readonly EnvironmentWorkDataType[]>;
  reportSandbox(input: {
    tenantId: string;
    environmentId: string;
    sandboxId: string;
    sandboxName?: string;
    sessionId: string;
    provider: string;
    image: string;
    generation: number;
    status: "spawning" | "running" | "exited" | "failed";
  }): Promise<void>;
  reportWorkFailure(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    sessionId: string;
    error: string;
    message?: string;
  }): Promise<void>;
  reportSandboxOperationResult(input: {
    tenantId: string;
    environmentId: string;
    workId: string;
    sessionId: string;
    ok: boolean;
    resultText?: string | null;
    errorText?: string | null;
  }): Promise<void>;
  artifactTransfer?: {
    authorize(input: { tenantId: string; environmentId: string; workId: string; workerId: string; leaseEpoch: number }): Promise<{ sessionId: string; sandboxId: string; generation: number; relativePath: string; maxBytes?: number; bundlePlan?: string } | null>;
    begin(input: { tenantId: string; environmentId: string; workId: string; sessionId: string; sandboxId: string; generation: number; relativePath: string; maxBytes?: number; bundlePlan?: string; size: number; sha256: string; bundle?: unknown }): Promise<{ offset: number }>;
    append(input: { tenantId: string; environmentId: string; workId: string; sessionId: string; sandboxId: string; generation: number; offset: number; bytes: Uint8Array }): Promise<{ offset: number }>;
    complete(input: { tenantId: string; environmentId: string; workId: string; sessionId: string; sandboxId: string; generation: number }): Promise<{ id: string }>;
  };
  workers?: {
    touch(input: {
      tenantId: string;
      environmentId: string;
      workerId: string;
      workTypes?: readonly EnvironmentWorkDataType[];
      polled?: boolean;
      workId?: string | null;
      sourceAddress?: string | null;
      userAgent?: string | null;
      capabilityFingerprint?: string | null;
      capabilityJson?: string | null;
      dnsDeclarationJson?: string | null;
    }): Promise<boolean | void>;
  };
}

type WorkerVars = {
  tenant_id: string;
  environment_id: string;
  worker_id: string;
  worker_name: string;
};

export function buildEnvironmentWorkerRoutes(deps: EnvironmentWorkerRouteDeps) {
  const app = new Hono<{ Variables: WorkerVars }>();

  const authenticateWorker = async (c: { req: { header(name: string): string | undefined; param(name: string): string }; json: (body: unknown, status?: 400 | 401 | 409) => Response; set: (key: keyof WorkerVars, value: string) => void }, next: () => Promise<void>) => {
    const apiKey = extractApiKey(c.req.header("x-api-key"), c.req.header("authorization"));
    if (!apiKey) return c.json({ error: authError() }, 401);
    const environmentId = c.req.param("environmentId");
    const principal = await deps.authenticate({ environmentId, apiKey });
    if (!principal) return c.json({ error: authError() }, 401);
    const workerId = c.req.header("anthropic-worker-id")?.trim();
    if (!workerId) {
      return c.json({
        error: requestError(
          "missing_worker_id",
          "anthropic-worker-id is required",
        ),
      }, 400);
    }
    const workerName = c.req.header("oma-worker-name")?.trim();
    if (!workerName) {
      return c.json({
        error: requestError(
          "missing_worker_name",
          "oma-worker-name is required; upgrade sandbox-worker and set OMA_WORKER_NAME",
        ),
      }, 400);
    }
    if (workerNameFromId(workerId) !== workerName) {
      return c.json({
        error: requestError(
          "worker_identity_mismatch",
          "oma-worker-name must match the stable name prefix of anthropic-worker-id",
        ),
      }, 409);
    }
    c.set("tenant_id", principal.tenantId);
    c.set("environment_id", environmentId);
    c.set("worker_id", workerId);
    c.set("worker_name", workerName);
    await next();
  };
  app.use("/:environmentId/work/*", authenticateWorker);
  app.use("/:environmentId/sandboxes/*", authenticateWorker);

  app.post("/:environmentId/sandboxes/report", async (c) => {
    const body = await readJson(c.req.raw);
    const sandboxId = stringField(body, "sandbox_id");
    const sandboxName = stringField(body, "sandbox_name") ?? undefined;
    const sessionId = stringField(body, "session_id");
    const provider = stringField(body, "provider");
    const image = stringField(body, "image");
    const generation = parseLeaseEpoch(body.generation);
    const status = body.status;
    if (!sandboxId || !sessionId || !provider || !image || generation === null ||
      (status !== "spawning" && status !== "running" && status !== "exited" && status !== "failed")) {
      return c.json({ error: requestError("invalid_sandbox_report", "sandbox_id, session_id, provider, image, generation, and status are required") }, 400);
    }
    await deps.reportSandbox({
      tenantId: c.get("tenant_id"),
      environmentId: c.get("environment_id"),
      sandboxId,
      sandboxName,
      sessionId,
      provider,
      image,
      generation,
      status,
    });
    await touchAuthenticatedWorker(c, deps, { workId: null });
    return c.json({ accepted: true }, 202);
  });

  app.post("/:environmentId/work/:workId/failure", async (c) => {
    const body = await readJson(c.req.raw);
    const sessionId = stringField(body, "session_id");
    const error = stringField(body, "error");
    const message = stringField(body, "message") ?? undefined;
    if (!sessionId || !error) {
      return c.json({
        error: requestError(
          "invalid_work_failure_report",
          "session_id and error are required",
        ),
      }, 400);
    }
    await deps.reportWorkFailure({
      tenantId: c.get("tenant_id"),
      environmentId: c.get("environment_id"),
      workId: c.req.param("workId"),
      sessionId,
      error,
      message,
    });
    await touchAuthenticatedWorker(c, deps, { workId: c.req.param("workId") });
    return c.json({ accepted: true }, 202);
  });

  app.post("/:environmentId/work/:workId/result", async (c) => {
    const body = await readJson(c.req.raw);
    const sessionId = stringField(body, "session_id");
    if (!sessionId || typeof body.ok !== "boolean") {
      return c.json({
        error: requestError(
          "invalid_work_result_report",
          "session_id and ok are required",
        ),
      }, 400);
    }
    await deps.reportSandboxOperationResult({
      tenantId: c.get("tenant_id"),
      environmentId: c.get("environment_id"),
      workId: c.req.param("workId"),
      sessionId,
      ok: body.ok,
      resultText: typeof body.result === "string" ? body.result : null,
      errorText: typeof body.error === "string" ? body.error : null,
    });
    await touchAuthenticatedWorker(c, deps, { workId: c.req.param("workId") });
    return c.json({ accepted: true }, 202);
  });

  const collectionScope = async (c: { req: { header(name: string): string | undefined; param(name: string): string }; get(name: keyof WorkerVars): string }) => {
    const leaseEpoch = Number(c.req.header("oma-lease-epoch"));
    if (!Number.isSafeInteger(leaseEpoch) || leaseEpoch < 1 || !deps.artifactTransfer) return null;
    const tenantId = c.get("tenant_id");
    const environmentId = c.get("environment_id");
    const workId = c.req.param("workId");
    const scope = await deps.artifactTransfer.authorize({ tenantId, environmentId, workId, workerId: c.get("worker_id"), leaseEpoch });
    return scope ? { ...scope, tenantId, environmentId, workId } : null;
  };

  app.post("/:environmentId/work/:workId/artifact/begin", async (c) => {
    const scope = await collectionScope(c);
    if (!scope) return c.json({ error: "Artifact transfer lease is invalid" }, 403);
    const body = await readJson(c.req.raw);
    if (!Number.isSafeInteger(body.size) || typeof body.sha256 !== "string") return c.json({ error: "Invalid artifact metadata" }, 400);
    try { return c.json(await deps.artifactTransfer!.begin({ ...scope, size: body.size as number, sha256: body.sha256, bundle: body.bundle }), 200); }
    catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 400); }
  });

  app.put("/:environmentId/work/:workId/artifact/chunk", async (c) => {
    const scope = await collectionScope(c);
    if (!scope) return c.json({ error: "Artifact transfer lease is invalid" }, 403);
    const length = Number(c.req.header("content-length"));
    const offset = Number(c.req.header("oma-chunk-offset"));
    if (!Number.isSafeInteger(length) || length < 1 || length > 64 * 1024 || !Number.isSafeInteger(offset) || offset < 0) return c.json({ error: "Invalid artifact chunk" }, 400);
    const bytes = new Uint8Array(await c.req.raw.arrayBuffer());
    if (bytes.length !== length) return c.json({ error: "Artifact chunk length mismatch" }, 400);
    try { return c.json(await deps.artifactTransfer!.append({ ...scope, offset, bytes }), 200); }
    catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 409); }
  });

  app.post("/:environmentId/work/:workId/artifact/complete", async (c) => {
    const scope = await collectionScope(c);
    if (!scope) return c.json({ error: "Artifact transfer lease is invalid" }, 403);
    try { return c.json(await deps.artifactTransfer!.complete(scope), 200); }
    catch (error) { return c.json({ error: error instanceof Error ? error.message : String(error) }, 409); }
  });

  app.get("/:environmentId/work/poll", async (c) => {
    const blockMs = clampInteger(c.req.query("block_ms"), 0, 999, 0);
    const reclaimOlderThanMs = clampInteger(
      c.req.query("reclaim_older_than_ms"),
      0,
      10 * 60_000,
      5_000,
    );
    let workTypes = parseEnvironmentWorkDataTypes(c.req.query("work_types"));
    if (workTypes === null) {
      return c.json({
        error: requestError(
          "invalid_work_types",
          "work_types must be a comma-separated list of session,sandbox.destroy",
        ),
      }, 400);
    }
    let dnsDeclaration: SandboxDnsIdentity | null = null;
    const dnsHeader = c.req.header("oma-worker-dns");
    if (dnsHeader) {
      try {
        if (dnsHeader.length > 512) throw new Error("DNS header too large");
        const parsed = JSON.parse(Buffer.from(dnsHeader, "base64url").toString("utf8"));
        validateSandboxDnsIdentity(parsed);
        dnsDeclaration = { deployment_id: parsed.deployment_id, profile_id: parsed.profile_id, revision: parsed.revision };
      } catch { return c.json({ error: requestError("invalid_worker_dns", "Invalid worker DNS declaration") }, 400); }
    }
    if (deps.runtimeBindings) {
      const provider = workerSandboxProvider(c);
      const fingerprint = workerCapabilityFingerprint(c);
      const capabilities = workerCapabilities(c);
      if (!provider || !fingerprint || !capabilities) {
        return c.json({ error: requestError("missing_worker_capabilities", "sandbox workers must report provider capabilities when polling") }, 400);
      }
      const binding = await deps.runtimeBindings.bindRuntime({ tenantId: c.get("tenant_id"), environmentId: c.get("environment_id"), provider, fingerprint, capabilities });
      if (!binding.ok) {
        const message = binding.reason === "capability_fingerprint_mismatch"
          ? `Environment is bound to ${binding.provider}, but this worker's runtime capability fingerprint differs. Align the worker image, policy, and runtime configuration, or reset the binding deliberately.`
          : `Environment is bound to ${binding.provider}; worker reports ${provider}`;
        return c.json({ error: requestError("worker_runtime_mismatch", message) }, 409);
      }
      await deps.onRuntimeBound?.({
        tenantId: c.get("tenant_id"),
        environmentId: c.get("environment_id"),
      });
    }
    const touchAccepted = await deps.workers?.touch({
      tenantId: c.get("tenant_id"),
      environmentId: c.get("environment_id"),
      workerId: c.get("worker_id"),
      workTypes,
      polled: true,
      sourceAddress: workerSourceAddress(c),
      userAgent: c.req.header("user-agent") ?? null,
      capabilityFingerprint: workerCapabilityFingerprint(c),
      capabilityJson: workerCapabilitiesJson(c),
      dnsDeclarationJson: dnsDeclaration ? JSON.stringify(dnsDeclaration) : null,
    });
    if (touchAccepted === false) {
      return c.json({
        error: requestError(
          "worker_removed",
          "Worker was removed from this environment and is temporarily blocked from polling.",
        ),
      }, 423);
    }
    if (deps.filterWorkTypes) {
      workTypes = [...await deps.filterWorkTypes({ tenantId: c.get("tenant_id"), provider: workerSandboxProvider(c), declaration: dnsDeclaration, workTypes })];
      if (!workTypes.length) return c.body(null, 204);
    }
    const deadline = Date.now() + blockMs;
    do {
      const work = await deps.work.poll({
        tenantId: c.get("tenant_id"),
        environmentId: c.get("environment_id"),
        workerId: c.get("worker_id"),
        reclaimOlderThanMs,
        workTypes,
      });
      if (work) {
        await deps.workers?.touch({
          tenantId: c.get("tenant_id"),
          environmentId: c.get("environment_id"),
          workerId: c.get("worker_id"),
          workTypes,
          polled: true,
          workId: work.id,
          sourceAddress: workerSourceAddress(c),
          userAgent: c.req.header("user-agent") ?? null,
          capabilityFingerprint: workerCapabilityFingerprint(c),
          capabilityJson: workerCapabilitiesJson(c),
          dnsDeclarationJson: dnsDeclaration ? JSON.stringify(dnsDeclaration) : null,
        });
        return c.json(toWireWork(work, true));
      }
      if (Date.now() >= deadline) break;
      await delay(Math.min(50, Math.max(1, deadline - Date.now())));
    } while (true);
    return c.body(null, 204);
  });

  app.post("/:environmentId/work/:workId/ack", async (c) => {
    try {
      const work = await deps.work.acknowledge({
        tenantId: c.get("tenant_id"),
        environmentId: c.get("environment_id"),
        workId: c.req.param("workId"),
        workerId: c.get("worker_id"),
      });
      await touchAuthenticatedWorker(c, deps, { workId: work.id });
      return c.json(toWireWork(work, false));
    } catch (error) {
      if (error instanceof WorkConflictError) {
        return c.json(
          { error: requestError("work_not_available", error.message) },
          409,
        );
      }
      throw error;
    }
  });

  app.post("/:environmentId/work/:workId/heartbeat", async (c) => {
    const expectedLastHeartbeat = c.req.query("expected_last_heartbeat");
    const leaseEpoch = parseLeaseEpoch(c.req.query("lease_epoch"));
    if (!expectedLastHeartbeat) {
      return c.json(
        {
          error: requestError(
            "missing_expected_last_heartbeat",
            "expected_last_heartbeat is required",
          ),
        },
        400,
      );
    }
    if (leaseEpoch === null) {
      return c.json(
        {
          error: requestError(
            "missing_lease_epoch",
            "lease_epoch is required",
          ),
        },
        400,
      );
    }
    const ttl = clampInteger(
      c.req.query("desired_ttl_seconds"),
      5,
      600,
      60,
    );
    try {
      const heartbeat = await deps.work.heartbeat({
          tenantId: c.get("tenant_id"),
          environmentId: c.get("environment_id"),
          workId: c.req.param("workId"),
          workerId: c.get("worker_id"),
          leaseEpoch,
          expectedLastHeartbeat,
          desiredTtlSeconds: ttl,
        });
      await touchAuthenticatedWorker(c, deps, { workId: c.req.param("workId") });
      return c.json(heartbeat);
    } catch (error) {
      if (error instanceof WorkPreconditionFailedError) {
        return c.json(
          { error: requestError("lease_precondition_failed", error.message) },
          412,
        );
      }
      throw error;
    }
  });

  app.post("/:environmentId/work/:workId/stop", async (c) => {
    const body = await readJson(c.req.raw);
    const leaseEpoch = parseLeaseEpoch(body.lease_epoch);
    if (leaseEpoch === null) {
      return c.json(
        {
          error: requestError(
            "missing_lease_epoch",
            "lease_epoch is required",
          ),
        },
        400,
      );
    }
    try {
      const work = await deps.work.stop({
        tenantId: c.get("tenant_id"),
        environmentId: c.get("environment_id"),
        workId: c.req.param("workId"),
        workerId: c.get("worker_id"),
        leaseEpoch,
        force: body.force === true,
      });
      await touchAuthenticatedWorker(c, deps, { workId: work.id });
      return c.json(toWireWork(work, false));
    } catch (error) {
      if (error instanceof WorkNotFoundError) {
        return c.json({ error: "Work not found" }, 404);
      }
      throw error;
    }
  });

  return app;
}

export interface EnvironmentWorkerKeyRoutes {
  mint(input: {
    tenantId: string;
    environmentId: string;
    name: string;
  }): Promise<EnvironmentWorkerKeyWire & { key: string }>;
  list(input: {
    tenantId: string;
    environmentId: string;
  }): Promise<EnvironmentWorkerKeyWire[]>;
  revoke(input: {
    tenantId: string;
    environmentId: string;
    keyId: string;
  }): Promise<boolean>;
}

export interface EnvironmentWorkerKeyWire {
  id: string;
  environment_id: string;
  name: string;
  prefix: string;
  created_at: string;
}

export interface EnvironmentWorkerWire {
  tenant_id: string;
  environment_id: string;
  worker_id: string;
  first_seen_at: string;
  last_seen_at: string;
  last_poll_at: string | null;
  last_work_id: string | null;
  work_types: string[];
  status: "online" | "stale";
  age_ms?: number;
  stale_after_ms?: number;
  server_now_at?: string;
  source_address?: string | null;
  user_agent?: string | null;
  capability_fingerprint?: string | null;
  capabilities?: Record<string, unknown> | null;
}

export interface EnvironmentWorkOperatorRouteDeps {
  work: EnvironmentWorkService;
  keys: EnvironmentWorkerKeyRoutes;
  workers?: {
    list(input: {
      tenantId: string;
      environmentId: string;
    }): Promise<EnvironmentWorkerWire[]>;
    delete?(input: {
      tenantId: string;
      environmentId: string;
      workerId: string;
    }): Promise<boolean>;
    resetRuntimeBinding?(input: {
      tenantId: string;
      environmentId: string;
    }): Promise<boolean>;
    getRuntimeBinding?(input: {
      tenantId: string;
      environmentId: string;
    }): Promise<{
      provider: string;
      capability_fingerprint: string;
      capabilities: Record<string, unknown>;
    } | null>;
  };
  environmentExists(input: {
    tenantId: string;
    environmentId: string;
  }): Promise<boolean>;
  isManagedEnvironment?(input: { tenantId: string; environmentId: string }): Promise<boolean>;
}

export function buildEnvironmentWorkOperatorRoutes(
  deps: EnvironmentWorkOperatorRouteDeps,
) {
  const app = new Hono<{ Variables: { tenant_id: string } }>();

  app.use("/:environmentId/*", async (c, next) => {
    const tenantId = c.get("tenant_id");
    const environmentId = c.req.param("environmentId");
    if (!(await deps.environmentExists({ tenantId, environmentId }))) {
      return c.json({ error: "Environment not found" }, 404);
    }
    if (c.req.method !== "GET" && await deps.isManagedEnvironment?.({ tenantId, environmentId })) {
      return c.json({ error: "Quick Start execution is managed by OMA" }, 409);
    }
    await next();
  });

  app.post("/:environmentId/worker_keys", async (c) => {
    const body = await readJson(c.req.raw);
    const name = typeof body.name === "string" && body.name.trim()
      ? body.name.trim()
      : "sandbox-worker";
    const key = await deps.keys.mint({
      tenantId: c.get("tenant_id"),
      environmentId: c.req.param("environmentId"),
      name,
    });
    return c.json(key, 201);
  });

  app.get("/:environmentId/worker_keys", async (c) => {
    const data = await deps.keys.list({
      tenantId: c.get("tenant_id"),
      environmentId: c.req.param("environmentId"),
    });
    return c.json({ data });
  });

  app.delete("/:environmentId/worker_keys/:keyId", async (c) => {
    const revoked = await deps.keys.revoke({
      tenantId: c.get("tenant_id"),
      environmentId: c.req.param("environmentId"),
      keyId: c.req.param("keyId"),
    });
    if (!revoked) return c.json({ error: "Worker key not found" }, 404);
    return c.json({ type: "environment_worker_key_deleted", id: c.req.param("keyId") });
  });

  app.get("/:environmentId/workers", async (c) => {
    const data = await deps.workers?.list({
      tenantId: c.get("tenant_id"),
      environmentId: c.req.param("environmentId"),
    }) ?? [];
    return c.json({ data });
  });

  // This endpoint is a read-only projection of the runtime binding already
  // recorded during a worker poll. It deliberately does not contact a worker
  // or create a sandbox: Console reads must never affect execution.
  app.get("/:environmentId/runtime_capabilities", async (c) => {
    const binding = await deps.workers?.getRuntimeBinding?.({
      tenantId: c.get("tenant_id"),
      environmentId: c.req.param("environmentId"),
    }) ?? null;
    return c.json({ data: binding ? runtimeCapabilitiesView(binding) : null });
  });

  app.delete("/:environmentId/runtime_binding", async (c) => {
    if (!deps.workers?.resetRuntimeBinding) {
      return c.json({ error: "Worker registry does not support runtime binding reset" }, 501);
    }
    const reset = await deps.workers.resetRuntimeBinding({
      tenantId: c.get("tenant_id"),
      environmentId: c.req.param("environmentId"),
    });
    return c.json({ type: "environment_runtime_binding_reset", reset });
  });

  app.delete("/:environmentId/workers/:workerId", async (c) => {
    if (!deps.workers?.delete) {
      return c.json({ error: "Worker registry does not support delete" }, 501);
    }
    const workerId = decodeURIComponent(c.req.param("workerId"));
    const deleted = await deps.workers.delete({
      tenantId: c.get("tenant_id"),
      environmentId: c.req.param("environmentId"),
      workerId,
    });
    if (!deleted) return c.json({ error: "Worker not found" }, 404);
    return c.json({ type: "environment_worker_deleted", id: workerId });
  });

  app.post("/:environmentId/work/:workId/stop", async (c) => {
    const body = await readJson(c.req.raw);
    try {
      const work = await deps.work.stop({
        tenantId: c.get("tenant_id"),
        environmentId: c.req.param("environmentId"),
        workId: c.req.param("workId"),
        force: body.force === true,
      });
      return c.json(toWireWork(work, false));
    } catch (error) {
      if (error instanceof WorkNotFoundError) {
        return c.json({ error: "Work not found" }, 404);
      }
      throw error;
    }
  });

  return app;
}

const RUNTIME_CAPABILITY_KEYS = new Set([
  "sandbox_provider",
  "worker_runner",
  "openshell_image",
  "opensandbox_image",
  "sandbox_home_dir",
  "opensandbox_home_dir",
  "sandbox_work_dir",
  "sandbox_skills_dir",
  "session_outputs_mode",
  "session_outputs_path",
  "session_outputs_workspace",
  "session_outputs_bundle",
]);

const IMAGE_CAPABILITY_LISTS = [
  "runtimes", "tools", "browser", "file_formats", "network_clients", "intended_use", "limitations",
] as const;

/** Only the declared, user-facing catalogue shape leaves the worker report. */
export function safeImageCapabilities(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.schema_version !== 1 || typeof record.profile !== "string" ||
      !/^oma-[a-z0-9-]{1,64}$/.test(record.profile)) return null;
  const result: Record<string, unknown> = { schema_version: 1, profile: record.profile };
  for (const key of IMAGE_CAPABILITY_LISTS) {
    const list = record[key];
    if (!Array.isArray(list) || list.length > 32 ||
        !list.every((item) => typeof item === "string" && item.length > 0 && item.length <= 120)) return null;
    result[key] = list;
  }
  return result;
}

/** Keep connection URLs, hashes, commands, and arbitrary worker metadata out
 * of the operator API. The Console only needs descriptive, non-secret facts. */
export function runtimeCapabilitiesView(input: {
  provider: string;
  capability_fingerprint: string;
  capabilities: Record<string, unknown>;
}) {
  const capabilities = Object.fromEntries(
    Object.entries(input.capabilities).filter(
      ([key, value]) => RUNTIME_CAPABILITY_KEYS.has(key) && typeof value === "string",
    ),
  );
  const imageCapabilities = safeImageCapabilities(input.capabilities.image_capabilities);
  if (imageCapabilities) capabilities.image_capabilities = imageCapabilities;
  return {
    provider: input.provider,
    capability_fingerprint: input.capability_fingerprint,
    capabilities,
  };
}

function extractApiKey(
  xApiKey: string | undefined,
  authorization: string | undefined,
): string | null {
  if (xApiKey) return xApiKey;
  const match = /^Bearer\s+(.+)$/i.exec(authorization ?? "");
  return match?.[1] ?? null;
}

function workerNameFromId(workerId: string): string {
  const index = workerId.indexOf(":");
  return index > 0 ? workerId.slice(0, index) : workerId;
}

function toWireWork(
  work: EnvironmentWork | PolledEnvironmentWork,
  includeSecret: boolean,
): Record<string, unknown> {
  const wire = { ...work } as unknown as Record<string, unknown>;
  delete wire.tenant_id;
  if (!includeSecret) delete wire.secret;
  else if (!("secret" in wire)) wire.secret = null;
  return wire;
}

function clampInteger(
  raw: string | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseLeaseEpoch(raw: unknown): number | null {
  const parsed = typeof raw === "number"
    ? raw
    : typeof raw === "string"
      ? Number.parseInt(raw, 10)
      : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}

function stringField(body: Record<string, unknown>, field: string): string | null {
  const value = body[field];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function authError() {
  return requestError("invalid_environment_key", "Invalid environment key");
}

function workerSourceAddress(c: {
  req: { header(name: string): string | undefined };
}): string | null {
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded ||
    c.req.header("x-real-ip") ||
    c.req.header("cf-connecting-ip") ||
    c.req.header("fly-client-ip") ||
    null;
}

function workerCapabilityFingerprint(c: {
  req: { header(name: string): string | undefined };
}): string | null {
  const value = c.req.header("oma-worker-capability-fingerprint")?.trim();
  return value && /^[a-f0-9]{32,128}$/i.test(value) ? value.toLowerCase() : null;
}

function workerCapabilitiesJson(c: {
  req: { header(name: string): string | undefined };
}): string | null {
  const parsed = workerCapabilities(c);
  return parsed ? JSON.stringify(parsed) : null;
}

function workerSandboxProvider(c: {
  req: { header(name: string): string | undefined };
}): string | null {
  const provider = workerCapabilities(c)?.sandbox_provider;
  return typeof provider === "string" && provider.trim()
    ? provider.trim().toLowerCase()
    : null;
}

function workerCapabilities(c: {
  req: { header(name: string): string | undefined };
}): Record<string, unknown> | null {
  const raw = c.req.header("oma-worker-capabilities")?.trim();
  if (!raw || raw.length > 8192) return null;
  try {
    const json = Buffer.from(raw, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function touchAuthenticatedWorker(
  c: {
    get(key: keyof WorkerVars): string;
    req: { header(name: string): string | undefined };
  },
  deps: EnvironmentWorkerRouteDeps,
  input: { workId?: string | null },
): Promise<boolean | void> {
  return deps.workers?.touch({
    tenantId: c.get("tenant_id"),
    environmentId: c.get("environment_id"),
    workerId: c.get("worker_id"),
    polled: false,
    workId: input.workId ?? null,
    sourceAddress: workerSourceAddress(c),
    userAgent: c.req.header("user-agent") ?? null,
    capabilityFingerprint: workerCapabilityFingerprint(c),
    capabilityJson: workerCapabilitiesJson(c),
  });
}

function requestError(code: string, message: string) {
  return { type: "invalid_request_error", code, message };
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.includes("application/json")) return {};
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

import { Hono } from "hono";

type WorkspaceStatus = "not_configured" | "degraded" | "ready";

interface ModelCardSummary {
  id: string;
  model_id: string;
}

interface EnvironmentSummary {
  id: string;
  name: string;
  config: { type?: string; kind?: string; default?: boolean };
}

interface EffectiveModelDefault {
  source: "org_default";
  cardId: string;
  modelId: string;
}

interface WorkerSummary {
  worker_id: string;
  status: "online" | "stale";
  work_types: string[];
}

interface Blocker {
  code: string;
  message: string;
  action: { label: string; href: string };
}

export interface WorkspaceReadinessDeps {
  requiresWorker: boolean;
  hasFallbackModel: boolean;
  fallbackModelId?: string;
  models: {
    getDefault(tenantId: string): Promise<ModelCardSummary | null>;
    getApiKey(tenantId: string, cardId: string): Promise<string | null>;
  };
  environments: {
    list(tenantId: string): Promise<EnvironmentSummary[]>;
  };
  workers: {
    list(tenantId: string, environmentId: string): Promise<WorkerSummary[]>;
  };
  apiKeys: {
    listByTenant(tenantId: string): Promise<Array<{ id: string }>>;
  };
  quickStart?: {
    ensureEnvironment(input: { tenantId: string }): Promise<unknown>;
  };
  orgDefaults?: {
    getModelDefault(tenantId: string): Promise<EffectiveModelDefault | null>;
  };
  preflight?: {
    probeModel(input: { tenantId: string; modelId: string }): Promise<{ detail: string }>;
    probeSandbox(input: { tenantId: string; environmentId: string }): Promise<{ detail: string }>;
  };
}

const REQUIRED_WORK_TYPES = ["sandbox.create", "sandbox.exec", "sandbox.destroy"];

export function buildWorkspaceReadinessRoutes(deps: WorkspaceReadinessDeps) {
  const app = new Hono<{ Variables: { tenant_id: string } }>();

  app.get("/readiness", async (c) => {
    const readiness = await inspectWorkspace(deps, c.get("tenant_id"));
    return c.json(readiness);
  });

  app.post("/preflight", async (c) => {
    if (!deps.preflight) {
      return c.json({ error: "Workspace preflight is not available in this deployment" }, 501);
    }

    const tenantId = c.get("tenant_id");
    const readiness = await inspectWorkspace(deps, tenantId);
    if (readiness.status !== "ready" || !readiness.modelId || !readiness.environmentId) {
      return c.json({
        error: "Workspace must be ready before running preflight",
        readiness,
      }, 409);
    }

    const startedAtMs = Date.now();
    const [model, sandbox] = await Promise.all([
      runProbe(() => deps.preflight!.probeModel({
        tenantId,
        modelId: readiness.modelId!,
      })),
      runProbe(() => deps.preflight!.probeSandbox({
        tenantId,
        environmentId: readiness.environmentId!,
      })),
    ]);
    const completedAtMs = Date.now();
    const status = model.status === "passed" && sandbox.status === "passed"
      ? "passed"
      : "failed";

    return c.json({
      type: "workspace_preflight",
      status,
      started_at: new Date(startedAtMs).toISOString(),
      completed_at: new Date(completedAtMs).toISOString(),
      duration_ms: completedAtMs - startedAtMs,
      checks: { model, sandbox },
    });
  });

  return app;
}

async function inspectWorkspace(deps: WorkspaceReadinessDeps, tenantId: string) {
  await deps.quickStart?.ensureEnvironment({ tenantId });
  const [defaultCard, environments, apiKeys] = await Promise.all([
    deps.models.getDefault(tenantId),
    deps.environments.list(tenantId),
    deps.apiKeys.listByTenant(tenantId),
  ]);
  const defaultEnvironment = selectDefaultEnvironment(environments);
  const cardApiKey = defaultCard
    ? await deps.models.getApiKey(tenantId, defaultCard.id)
    : null;
  const usesModelCard = Boolean(defaultCard && cardApiKey);
  const orgModel = usesModelCard ? null : await deps.orgDefaults?.getModelDefault(tenantId) ?? null;
  const modelId = usesModelCard
    ? defaultCard!.model_id
    : orgModel
      ? orgModel.modelId
      : deps.hasFallbackModel
        ? deps.fallbackModelId
        : undefined;
  const effectiveEnvironment = defaultEnvironment
    ? {
        source: defaultEnvironment.config.type === "local_subprocess"
          ? "deployment_builtin" as const
          : "workspace" as const,
        environmentId: defaultEnvironment.id,
        name: defaultEnvironment.name,
      }
    : null;
  const environmentRequiresWorker = Boolean(
    effectiveEnvironment && deps.requiresWorker && effectiveEnvironment.source !== "deployment_builtin",
  );
  const workers = effectiveEnvironment && environmentRequiresWorker
    ? await deps.workers.list(tenantId, effectiveEnvironment.environmentId)
    : [];
  const onlineWorkers = workers.filter((worker) => worker.status === "online");
  const compatibleWorkers = onlineWorkers.filter((worker) =>
    REQUIRED_WORK_TYPES.every((type) => worker.work_types.includes(type))
  );
  const blockers: Blocker[] = [];

  const modelStatus = modelId ? "ready" : "missing";
  if (modelStatus === "missing") {
    blockers.push({
      code: defaultCard ? "model_credentials_missing" : "model_missing",
      message: defaultCard
        ? "The default model card has no usable credentials."
        : "Configure a default model before running agents.",
      action: { label: "Configure model", href: "/model-cards" },
    });
  }

  if (!effectiveEnvironment) {
    blockers.push({
      code: "environment_missing",
      message: "Initialize a workspace environment before running agents.",
      action: {
        label: "Configure environment",
        href: "/environments",
      },
    });
  }

  let executionStatus:
    | "missing_environment"
    | "waiting_worker"
    | "incompatible_worker"
    | "ready" = "ready";
  if (!effectiveEnvironment) {
    executionStatus = "missing_environment";
  } else if (environmentRequiresWorker && onlineWorkers.length === 0) {
    executionStatus = "waiting_worker";
    blockers.push({
      code: "worker_offline",
      message: "No sandbox worker is currently connected to the default environment.",
      action: {
        label: "Set up worker",
        href: `/environments/${effectiveEnvironment.environmentId}`,
      },
    });
  } else if (environmentRequiresWorker && compatibleWorkers.length === 0) {
    executionStatus = "incompatible_worker";
    blockers.push({
      code: "worker_incompatible",
      message: "Connected workers do not advertise sandbox create, exec, and destroy capabilities.",
      action: {
        label: "Inspect workers",
        href: `/environments/${effectiveEnvironment.environmentId}`,
      },
    });
  }

  const requiredConfigured = modelStatus === "ready" && Boolean(effectiveEnvironment);
  const status: WorkspaceStatus = !requiredConfigured
    ? "not_configured"
    : executionStatus === "ready"
      ? "ready"
      : "degraded";

  return {
    type: "workspace_readiness" as const,
    status,
    modelId,
    environmentId: effectiveEnvironment?.environmentId,
    checks: {
      model: modelStatus === "ready"
        ? {
            status: "ready" as const,
            source: usesModelCard
              ? "model_card" as const
              : orgModel
                ? "org_default" as const
                : "deployment_fallback" as const,
            ...(usesModelCard ? { card_id: defaultCard!.id } : {}),
            ...(orgModel ? { card_id: orgModel.cardId } : {}),
            model_id: modelId,
          }
        : {
            status: "missing" as const,
            ...(defaultCard ? { card_id: defaultCard.id } : {}),
          },
      environment: effectiveEnvironment
        ? {
            status: "ready" as const,
            source: effectiveEnvironment.source,
            environment_id: effectiveEnvironment.environmentId,
            name: effectiveEnvironment.name,
          }
        : {
            status: "missing" as const,
          },
      execution: {
        status: executionStatus,
        source: effectiveEnvironment?.source,
        requires_worker: environmentRequiresWorker,
        online_workers: onlineWorkers.length,
        compatible_workers: compatibleWorkers.length,
      },
      api_access: {
        status: apiKeys.length > 0 ? "ready" as const : "missing" as const,
        key_count: apiKeys.length,
        required: false as const,
      },
      preflight: { status: "not_run" as const },
    },
    blockers,
  };
}

export function selectDefaultEnvironment<T extends EnvironmentSummary>(
  environments: T[],
): T | null {
  const quickStart = environments.find((environment) =>
    environment.config.type === "local_subprocess" && environment.config.kind === "built_in",
  );
  if (quickStart) return quickStart;
  const explicitDefault = environments.find((environment) => environment.config.default === true);
  if (explicitDefault) return explicitDefault;
  const builtIns = environments.filter((environment) => environment.config.kind === "built_in");
  return builtIns[0] ?? null;
}

async function runProbe(
  probe: () => Promise<{ detail: string }>,
): Promise<{
  status: "passed" | "failed";
  duration_ms: number;
  detail?: string;
  error?: string;
}> {
  const startedAt = Date.now();
  try {
    const result = await probe();
    return {
      status: "passed",
      duration_ms: Date.now() - startedAt,
      detail: result.detail,
    };
  } catch (error) {
    return {
      status: "failed",
      duration_ms: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

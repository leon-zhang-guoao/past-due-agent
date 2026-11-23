import { Hono } from "hono";
import type {
  ExperimentalFeature,
  PutAskOmaIntentRoutingPolicy,
  OrgDefaultProfile,
  PutOrgDefaultProfile,
  SqlOrgDefaultsStore,
} from "../lib/org-defaults.js";
import type { AuthActor } from "@open-managed-agents/auth";

type OrgVars = {
  tenant_id: string;
  user_id?: string;
  auth_actor?: AuthActor;
};

export interface OrgDefaultsRoutesDeps {
  orgDefaults: SqlOrgDefaultsStore;
  /** Sanitized deployment-level fallback; never contains a credential. */
  deploymentDefaultModel?: {
    model_id: string;
    provider: string;
  } | null;
  /**
   * Organization policies apply across every workspace. This predicate must
   * only return true for a configured organization-level administrator, never
   * for a workspace owner/admin or an API key.
   */
  isSuperAdmin(actor: AuthActor | undefined): boolean;
}

export interface EffectiveWorkspaceSettingsDeps {
  orgDefaults: SqlOrgDefaultsStore;
  workspace: {
    hasDefaultModel(tenantId: string): Promise<boolean>;
    hasDefaultEnvironment(tenantId: string): Promise<boolean>;
  };
}

export function buildOrgDefaultsRoutes(deps: OrgDefaultsRoutesDeps) {
  const app = new Hono<{ Variables: OrgVars }>();

  app.get("/access", (c) => c.json({
    is_super_admin: deps.isSuperAdmin(c.get("auth_actor")),
  }));

  app.use("/*", async (c, next) => {
    if (!deps.isSuperAdmin(c.get("auth_actor"))) {
      return c.json({ error: "Organization super administrator required" }, 403);
    }
    return next();
  });

  app.get("/defaults", async (c) => {
    const profile = await deps.orgDefaults.getProfileForTenant(c.get("tenant_id"));
    return c.json(toWireProfile(profile, deps.deploymentDefaultModel));
  });

  app.put("/defaults", async (c) => {
    const body = await c.req.json<PutOrgDefaultProfile>().catch(() => ({}));
    const profile = await deps.orgDefaults.putProfile(undefined, normalizePutProfile(body));
    return c.json(toWireProfile(profile, deps.deploymentDefaultModel));
  });

  app.get("/ask-oma-routing", async (c) => {
    return c.json(await deps.orgDefaults.getAskOmaIntentRoutingPolicyForTenant(c.get("tenant_id")));
  });

  app.put("/ask-oma-routing", async (c) => {
    const body = await c.req.json<PutAskOmaIntentRoutingPolicy>().catch(() => null);
    if (!body || typeof body.auto_routing_enabled !== "boolean" ||
      (body.auto_routing_enabled && body.low_confidence_threshold === undefined) ||
      (body.low_confidence_threshold !== undefined && body.low_confidence_threshold !== null &&
        (typeof body.low_confidence_threshold !== "number" || !Number.isFinite(body.low_confidence_threshold) || body.low_confidence_threshold < 0 || body.low_confidence_threshold > 1))) {
      return c.json({ error: "auto_routing_enabled must be boolean and low_confidence_threshold must be between 0 and 1" }, 400);
    }
    try {
      const orgId = await deps.orgDefaults.resolveOrgIdForTenant(c.get("tenant_id"));
      return c.json(await deps.orgDefaults.putAskOmaIntentRoutingPolicy(orgId, body));
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "Could not save Ask OMA routing policy" }, 400);
    }
  });

  app.get("/workspaces", async (c) => {
    const q = c.req.query("q") ?? undefined;
    const limit = Number(c.req.query("limit") ?? 100);
    const data = await deps.orgDefaults.listWorkspacesForTenant(c.get("tenant_id"), {
      q,
      limit: Number.isFinite(limit) ? limit : 100,
    });
    return c.json({ type: "org_workspaces", data });
  });

  app.post("/workspaces", async (c) => {
    const userId = c.get("user_id");
    if (!userId) return c.json({ error: "Authenticated user required" }, 403);
    const body = await c.req.json<{ name?: string }>().catch(() => ({} as { name?: string }));
    const name = body.name?.trim().slice(0, 80);
    if (!name) return c.json({ error: "name is required" }, 400);
    const workspace = await deps.orgDefaults.createWorkspaceInTenantOrg({
      tenantId: c.get("tenant_id"),
      userId,
      name,
    });
    return c.json(workspace, 201);
  });

  app.put("/workspaces/:workspaceId/experimental-features", async (c) => {
    const userId = c.get("user_id");
    if (!userId) return c.json({ error: "Authenticated user required" }, 403);
    const body = await c.req.json<{ features?: unknown }>().catch(() => ({} as { features?: unknown }));
    if (!Array.isArray(body.features) || !body.features.every(isExperimentalFeature)) {
      return c.json({ error: "features must be an array of supported experimental feature identifiers" }, 400);
    }
    const workspaceId = c.req.param("workspaceId");
    if (!await deps.orgDefaults.isWorkspaceInTenantOrg({
      tenantId: c.get("tenant_id"),
      workspaceId,
    })) {
      return c.json({ error: "Workspace not found in this organization" }, 404);
    }
    const features = await deps.orgDefaults.setExperimentalFeatures({
      tenantId: workspaceId,
      features: [...new Set(body.features)],
      updatedByUserId: userId,
    });
    return c.json({ workspace_id: workspaceId, features });
  });

  return app;
}

export function buildWorkspaceEffectiveSettingsRoutes(deps: EffectiveWorkspaceSettingsDeps) {
  const app = new Hono<{ Variables: { tenant_id: string } }>();

  // Kept separate from effective-settings because navigation only needs this
  // lightweight entitlement lookup; it must not trigger model/environment
  // readiness checks on every Console page load.
  app.get("/experimental-features", async (c) => c.json({
    features: await deps.orgDefaults.getExperimentalFeatures(c.get("tenant_id")),
  }));

  app.get("/effective-settings", async (c) => {
    const tenantId = c.get("tenant_id");
    const [profile, hasWorkspaceModel, hasWorkspaceEnvironment, experimentalFeatures] = await Promise.all([
      deps.orgDefaults.getProfileForTenant(tenantId),
      deps.workspace.hasDefaultModel(tenantId),
      deps.workspace.hasDefaultEnvironment(tenantId),
      deps.orgDefaults.getExperimentalFeatures(tenantId),
    ]);

    return c.json({
      type: "workspace_effective_settings",
      org_id: profile.org_id,
      workspace_id: tenantId,
      model: hasWorkspaceModel
        ? { source: "workspace" as const }
        : profile.default_model
          ? {
              source: "org_default" as const,
              model_id: profile.default_model.model_id,
              card_id: profile.default_model.card_id,
            }
          : { source: "missing" as const },
      execution: hasWorkspaceEnvironment
        ? { source: "workspace" as const }
        : { source: "missing" as const },
      harness: {
        source: "org_policy" as const,
        allowed: profile.allowed_harnesses,
        default: profile.default_harness,
      },
      policy: {
        source: "org_policy" as const,
        allow_byok: profile.allow_byok,
        allow_dedicated_environment: profile.allow_dedicated_environment,
        networking: profile.networking_policy,
      },
      experimental_features: experimentalFeatures,
    });
  });

  app.post("/apply-org-defaults", async (c) => {
    return c.json({
      error: "Org execution profiles are no longer supported. Configure an external environment with a connected worker instead.",
    }, 410);
  });

  return app;
}

function isExperimentalFeature(value: unknown): value is ExperimentalFeature {
  return value === "workflow_catalog"
    || value === "workflow_runs"
    || value === "evaluation_plans"
    || value === "eval_runs";
}

function normalizePutProfile(input: PutOrgDefaultProfile): PutOrgDefaultProfile {
  return {
    ...input,
    allowed_harnesses: input.allowed_harnesses
      ?.map((value) => value.trim())
      .filter(Boolean),
    default_harness: input.default_harness?.trim() || input.default_harness,
  };
}

function toWireProfile(
  profile: OrgDefaultProfile,
  deploymentDefaultModel?: OrgDefaultsRoutesDeps["deploymentDefaultModel"],
) {
  return {
    type: "org_default_profile",
    org_id: profile.org_id,
    default_model: profile.default_model,
    // A deployment default is intentionally separate from the editable Org
    // profile. It is a process-level fallback supplied by the operator, not a
    // tenant-owned Model Card, but exposing its identity makes the effective
    // configuration auditable in the Console without exposing its API key.
    deployment_default_model: deploymentDefaultModel ?? null,
    allowed_harnesses: profile.allowed_harnesses,
    default_harness: profile.default_harness,
    policy: {
      allow_byok: profile.allow_byok,
      allow_dedicated_environment: profile.allow_dedicated_environment,
      networking: profile.networking_policy,
    },
    created_at: new Date(profile.created_at).toISOString(),
    updated_at: new Date(profile.updated_at).toISOString(),
  };
}

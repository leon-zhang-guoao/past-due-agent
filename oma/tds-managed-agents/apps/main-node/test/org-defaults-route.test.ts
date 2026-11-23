import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  buildOrgDefaultsRoutes,
  buildWorkspaceEffectiveSettingsRoutes,
} from "../src/routes/org-defaults.js";
import type { AskOmaIntentRoutingPolicy, OrgDefaultProfile, PutAskOmaIntentRoutingPolicy, PutOrgDefaultProfile } from "../src/lib/org-defaults.js";

async function appFor({
  superAdmin = true,
  deploymentDefaultModel = null,
}: {
  superAdmin?: boolean;
  deploymentDefaultModel?: { model_id: string; provider: string } | null;
} = {}) {
  const workspaces = [{
    id: "tenant-1",
    name: "Primary Workspace",
    created_at: new Date(1).toISOString(),
    api_key_count: 2,
    tags: [],
    experimental_features: [],
  }];
  let profile: OrgDefaultProfile = {
    org_id: "org_default",
    default_model: null,
    allowed_harnesses: ["default", "deepagents", "strands"],
    default_harness: "default",
    allow_byok: true,
    allow_dedicated_environment: true,
    networking_policy: null,
    created_at: 1,
    updated_at: 1,
  };
  let askOmaRouting: AskOmaIntentRoutingPolicy = {
    org_id: "org_default",
    configured: false,
    auto_routing_enabled: false,
    low_confidence_threshold: null,
    updated_at: null,
  };
  const orgDefaults = {
    isWorkspaceInTenantOrg: async ({ workspaceId }: { workspaceId: string }) => workspaceId === "tenant-1",
    getExperimentalFeatures: async () => [] as string[],
    setExperimentalFeatures: async (input: { features: string[] }) => input.features,
    getProfileForTenant: async () => profile,
    resolveOrgIdForTenant: async () => "org_default",
    getAskOmaIntentRoutingPolicyForTenant: async () => askOmaRouting,
    putAskOmaIntentRoutingPolicy: async (_orgId: string | undefined, input: PutAskOmaIntentRoutingPolicy) => {
      askOmaRouting = {
        org_id: "org_default",
        configured: true,
        auto_routing_enabled: input.auto_routing_enabled,
        low_confidence_threshold: input.low_confidence_threshold ?? null,
        updated_at: 3,
      };
      return askOmaRouting;
    },
    putProfile: async (_orgId: string | undefined, input: PutOrgDefaultProfile) => {
      profile = {
        ...profile,
        default_model: input.default_model === undefined ? profile.default_model : input.default_model,
        allowed_harnesses: input.allowed_harnesses ?? profile.allowed_harnesses,
        default_harness: input.default_harness === undefined
          ? profile.default_harness
          : input.default_harness,
        allow_byok: input.allow_byok ?? profile.allow_byok,
        allow_dedicated_environment: input.allow_dedicated_environment ??
          profile.allow_dedicated_environment,
        networking_policy: input.networking_policy === undefined
          ? profile.networking_policy
          : input.networking_policy,
        updated_at: 2,
      };
      return profile;
    },
    listWorkspacesForTenant: async () => workspaces,
    createWorkspaceInTenantOrg: async (input: { name: string }) => {
      const workspace = {
        id: "tenant-2",
        name: input.name,
        created_at: new Date(2).toISOString(),
        api_key_count: 0,
        tags: [],
        experimental_features: [],
      };
      workspaces.push(workspace);
      return workspace;
    },
  };
  const app = new Hono<{
    Variables: {
      tenant_id: string;
      user_id?: string;
      auth_actor?: { type: "user"; id: string; email: string };
    };
  }>();
  app.use("*", async (c, next) => {
    c.set("tenant_id", "tenant-1");
    c.set("user_id", "user-1");
    c.set("auth_actor", { type: "user", id: "user-1", email: "admin@example.com" });
    await next();
  });
  app.route("/v1/oma/org", buildOrgDefaultsRoutes({
    orgDefaults: orgDefaults as never,
    deploymentDefaultModel,
    isSuperAdmin: (actor) => superAdmin && actor?.type === "user" && actor.email === "admin@example.com",
  }));
  app.route("/v1/oma/workspace", buildWorkspaceEffectiveSettingsRoutes({
    orgDefaults: orgDefaults as never,
    workspace: {
      hasDefaultModel: async () => false,
      hasDefaultEnvironment: async () => false,
    },
  }));
  return { app };
}

describe("org defaults routes", () => {
  it("reports the sanitized deployment default without treating it as an Org Model Card", async () => {
    const { app } = await appFor({
      deploymentDefaultModel: { model_id: "gpt-5.6-terra", provider: "azure-openai" },
    });

    const response = await app.request("/v1/oma/org/defaults");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      default_model: null,
      deployment_default_model: {
        model_id: "gpt-5.6-terra",
        provider: "azure-openai",
      },
    });
  });

  it("denies all organization settings and workspace management to non-super-admins", async () => {
    const { app } = await appFor({ superAdmin: false });

    const access = await app.request("/v1/oma/org/access");
    expect(access.status).toBe(200);
    expect(await access.json()).toEqual({ is_super_admin: false });

    for (const request of [
      "/v1/oma/org/defaults",
      "/v1/oma/org/workspaces",
    ]) {
      const response = await app.request(request);
      expect(response.status).toBe(403);
    }

    const create = await app.request("/v1/oma/org/workspaces", {
      method: "POST",
      body: JSON.stringify({ name: "Must not be created" }),
    });
    expect(create.status).toBe(403);
  });

  it("stores org policy defaults without materializing an execution environment", async () => {
    const { app } = await appFor();

    const put = await app.request("/v1/oma/org/defaults", {
      method: "PUT",
      body: JSON.stringify({
        default_model: {
          type: "model_card",
          tenant_id: "tn-org",
          card_id: "mc-org",
          model_id: "model-org",
        },
        allowed_harnesses: ["default", "deepagents"],
        default_harness: "deepagents",
        allow_byok: false,
        allow_dedicated_environment: true,
      }),
    });

    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({
      type: "org_default_profile",
      default_model: { card_id: "mc-org", model_id: "model-org" },
      allowed_harnesses: ["default", "deepagents"],
      default_harness: "deepagents",
      policy: {
        allow_byok: false,
        allow_dedicated_environment: true,
      },
    });

    const effective = await app.request("/v1/oma/workspace/effective-settings");

    expect(effective.status).toBe(200);
    expect(await effective.json()).toMatchObject({
      type: "workspace_effective_settings",
      org_id: "org_default",
      workspace_id: "tenant-1",
      model: {
        source: "org_default",
        model_id: "model-org",
        card_id: "mc-org",
      },
      execution: {
        source: "missing",
      },
      harness: {
        source: "org_policy",
        allowed: ["default", "deepagents"],
        default: "deepagents",
      },
      policy: {
        source: "org_policy",
        allow_byok: false,
        allow_dedicated_environment: true,
      },
    });

    const experimental = await app.request("/v1/oma/workspace/experimental-features");
    expect(experimental.status).toBe(200);
    expect(await experimental.json()).toEqual({ features: [] });

    const apply = await app.request("/v1/oma/workspace/apply-org-defaults", { method: "POST" });
    expect(apply.status).toBe(410);
  });

  it("keeps automatic Ask OMA routing disabled until a super-admin saves a calibrated threshold", async () => {
    const { app } = await appFor();

    const initially = await app.request("/v1/oma/org/ask-oma-routing");
    expect(await initially.json()).toMatchObject({
      configured: false,
      auto_routing_enabled: false,
      low_confidence_threshold: null,
    });

    const invalid = await app.request("/v1/oma/org/ask-oma-routing", {
      method: "PUT",
      body: JSON.stringify({ auto_routing_enabled: true }),
    });
    expect(invalid.status).toBe(400);

    const saved = await app.request("/v1/oma/org/ask-oma-routing", {
      method: "PUT",
      body: JSON.stringify({ auto_routing_enabled: true, low_confidence_threshold: 0.82 }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      configured: true,
      auto_routing_enabled: true,
      low_confidence_threshold: 0.82,
    });
  });

  it("lists and creates organization workspaces", async () => {
    const { app } = await appFor();

    const listed = await app.request("/v1/oma/org/workspaces");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      type: "org_workspaces",
      data: [{
        id: "tenant-1",
        name: "Primary Workspace",
        api_key_count: 2,
        tags: [],
      }],
    });

    const created = await app.request("/v1/oma/org/workspaces", {
      method: "POST",
      body: JSON.stringify({ name: "Finance Automation" }),
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      id: "tenant-2",
      name: "Finance Automation",
      api_key_count: 0,
      tags: [],
    });
  });

  it("lets only a super-admin enable experimental features for a workspace", async () => {
    const { app } = await appFor();
    const enabled = await app.request("/v1/oma/org/workspaces/tenant-1/experimental-features", {
      method: "PUT",
      body: JSON.stringify({ features: ["workflow_catalog", "eval_runs"] }),
    });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({
      workspace_id: "tenant-1",
      features: ["workflow_catalog", "eval_runs"],
    });

    const missing = await app.request("/v1/oma/org/workspaces/tenant-outside/experimental-features", {
      method: "PUT",
      body: JSON.stringify({ features: ["eval_runs"] }),
    });
    expect(missing.status).toBe(404);

    const { app: nonAdmin } = await appFor({ superAdmin: false });
    const denied = await nonAdmin.request("/v1/oma/org/workspaces/tenant-1/experimental-features", {
      method: "PUT",
      body: JSON.stringify({ features: ["eval_runs"] }),
    });
    expect(denied.status).toBe(403);
  });
});

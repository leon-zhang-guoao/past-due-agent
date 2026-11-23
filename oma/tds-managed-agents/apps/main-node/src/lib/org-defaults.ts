import type { SqlClient } from "@open-managed-agents/sql-client";
import { nanoid } from "nanoid";

export const DEFAULT_ORG_ID = "org_default";

/** Workspace-scoped experimental features. They are disabled unless a
 * super-admin explicitly enables them for a workspace. */
export const EXPERIMENTAL_FEATURES = [
  "workflow_catalog",
  "workflow_runs",
  "evaluation_plans",
  "eval_runs",
] as const;

export type ExperimentalFeature = (typeof EXPERIMENTAL_FEATURES)[number];

export interface OrgModelDefault {
  type: "model_card";
  tenant_id: string;
  card_id: string;
  model_id: string;
}

export interface OrgDefaultProfile {
  org_id: string;
  default_model: OrgModelDefault | null;
  allowed_harnesses: string[];
  default_harness: string | null;
  allow_byok: boolean;
  allow_dedicated_environment: boolean;
  networking_policy: Record<string, unknown> | null;
  created_at: number;
  updated_at: number;
}

export interface PutOrgDefaultProfile {
  default_model?: OrgModelDefault | null;
  allowed_harnesses?: string[];
  default_harness?: string | null;
  allow_byok?: boolean;
  allow_dedicated_environment?: boolean;
  networking_policy?: Record<string, unknown> | null;
}

export interface OrgWorkspaceSummary {
  id: string;
  name: string;
  created_at: string;
  api_key_count: number;
  tags: string[];
  experimental_features: ExperimentalFeature[];
}

/**
 * Organization-owned policy for model-assisted Ask OMA intent routing. A
 * missing policy is intentionally different from a disabled policy so old
 * deployment-level configuration can remain a backwards-compatible fallback.
 */
export interface AskOmaIntentRoutingPolicy {
  org_id: string;
  configured: boolean;
  auto_routing_enabled: boolean;
  low_confidence_threshold: number | null;
  updated_at: number | null;
}

export interface PutAskOmaIntentRoutingPolicy {
  auto_routing_enabled: boolean;
  low_confidence_threshold?: number | null;
}

export async function ensureOrgDefaultsSchema(
  sql: SqlClient,
  orgId = DEFAULT_ORG_ID,
): Promise<void> {
  await sql.exec(`
    CREATE TABLE IF NOT EXISTS orgs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tenant_org_memberships (
      tenant_id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      created_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS org_default_profiles (
      org_id TEXT PRIMARY KEY,
      default_model_json TEXT,
      default_execution_json TEXT,
      allowed_harnesses_json TEXT NOT NULL,
      default_harness TEXT,
      allow_byok INTEGER NOT NULL,
      allow_dedicated_environment INTEGER NOT NULL,
      networking_policy_json TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_experimental_entitlements (
      tenant_id TEXT NOT NULL,
      feature TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      updated_by_user_id TEXT,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (tenant_id, feature)
    );
    CREATE INDEX IF NOT EXISTS idx_workspace_experimental_entitlements_enabled
      ON workspace_experimental_entitlements (tenant_id, enabled);

    CREATE TABLE IF NOT EXISTS org_ask_oma_intent_routing_policies (
      org_id TEXT PRIMARY KEY,
      auto_routing_enabled INTEGER NOT NULL,
      low_confidence_threshold REAL,
      updated_at BIGINT NOT NULL
    );
  `);

  const now = Date.now();
  await sql
    .prepare(
      `INSERT INTO orgs (id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    )
    .bind(orgId, "Default organization", now, now)
    .run();

  await sql
    .prepare(
      `INSERT INTO org_default_profiles
        (org_id, default_model_json, default_execution_json, allowed_harnesses_json,
         default_harness, allow_byok, allow_dedicated_environment, networking_policy_json,
         created_at, updated_at)
       VALUES (?, NULL, NULL, ?, ?, 1, 1, NULL, ?, ?)
       ON CONFLICT(org_id) DO NOTHING`,
    )
    .bind(orgId, JSON.stringify(["default", "deepagents", "strands"]), "default", now, now)
    .run();
}

export class SqlOrgDefaultsStore {
  constructor(
    private readonly sql: SqlClient,
    private readonly defaultOrgId = DEFAULT_ORG_ID,
  ) {}

  async resolveOrgIdForTenant(tenantId: string): Promise<string> {
    const row = await this.sql
      .prepare(`SELECT org_id FROM tenant_org_memberships WHERE tenant_id = ?`)
      .bind(tenantId)
      .first<{ org_id: string }>();
    return row?.org_id ?? this.defaultOrgId;
  }

  async assignTenantToDefaultOrg(tenantId: string): Promise<void> {
    await this.sql
      .prepare(
        `INSERT INTO tenant_org_memberships (tenant_id, org_id, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(tenant_id) DO NOTHING`,
      )
      .bind(tenantId, this.defaultOrgId, Date.now())
      .run();
  }

  async listWorkspacesForTenant(
    tenantId: string,
    opts: { q?: string; limit?: number } = {},
  ): Promise<OrgWorkspaceSummary[]> {
    const orgId = await this.resolveOrgIdForTenant(tenantId);
    const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
    const q = opts.q?.trim().toLowerCase();
    const rows = await this.sql
      .prepare(
        `SELECT t.id AS id,
                t.name AS name,
                t."createdAt" AS created_at,
                COUNT(ak.id) AS api_key_count
           FROM tenant t
           LEFT JOIN tenant_org_memberships tom ON tom.tenant_id = t.id
           LEFT JOIN api_keys ak ON ak.tenant_id = t.id AND ak.revoked_at IS NULL
          WHERE COALESCE(tom.org_id, ?) = ?
            AND (? IS NULL OR lower(t.name) LIKE ? OR lower(t.id) LIKE ?)
          GROUP BY t.id, t.name, t."createdAt"
          ORDER BY t."createdAt" DESC, t.id DESC
          LIMIT ?`,
      )
      .bind(
        this.defaultOrgId,
        orgId,
        q ?? null,
        q ? `%${q}%` : null,
        q ? `%${q}%` : null,
        limit,
      )
      .all<{ id: string; name: string; created_at: number; api_key_count: number }>();

    const summaries = (rows.results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      created_at: new Date(Number(row.created_at)).toISOString(),
      api_key_count: Number(row.api_key_count ?? 0),
      tags: [],
      experimental_features: [] as ExperimentalFeature[],
    }));
    const features = await Promise.all(summaries.map(async (workspace) => [
      workspace.id,
      await this.getExperimentalFeatures(workspace.id),
    ] as const));
    const byTenant = new Map(features);
    return summaries.map((workspace) => ({
      ...workspace,
      experimental_features: byTenant.get(workspace.id) ?? [],
    }));
  }

  async createWorkspaceInTenantOrg(input: {
    tenantId: string;
    userId: string;
    name: string;
  }): Promise<OrgWorkspaceSummary> {
    const orgId = await this.resolveOrgIdForTenant(input.tenantId);
    const tenantId = `tn_${nanoid(16)}`;
    const now = Date.now();
    await this.sql
      .prepare(
        `INSERT INTO tenant (id, name, "createdAt", "updatedAt")
         VALUES (?, ?, ?, ?)`,
      )
      .bind(tenantId, input.name, now, now)
      .run();
    await this.sql
      .prepare(
        `INSERT INTO membership (user_id, tenant_id, role, created_at)
         VALUES (?, ?, 'owner', ?)`,
      )
      .bind(input.userId, tenantId, now)
      .run();
    await this.sql
      .prepare(
        `INSERT INTO tenant_org_memberships (tenant_id, org_id, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET org_id = excluded.org_id`,
      )
      .bind(tenantId, orgId, now)
      .run();
    return {
      id: tenantId,
      name: input.name,
      created_at: new Date(now).toISOString(),
      api_key_count: 0,
      tags: [],
      experimental_features: [],
    };
  }

  async isWorkspaceInTenantOrg(input: {
    tenantId: string;
    workspaceId: string;
  }): Promise<boolean> {
    const orgId = await this.resolveOrgIdForTenant(input.tenantId);
    const row = await this.sql
      .prepare(
        `SELECT 1 AS found
           FROM tenant t
           LEFT JOIN tenant_org_memberships tom ON tom.tenant_id = t.id
          WHERE t.id = ? AND COALESCE(tom.org_id, ?) = ?`,
      )
      .bind(input.workspaceId, this.defaultOrgId, orgId)
      .first<{ found: number }>();
    return row !== null;
  }

  async getExperimentalFeatures(tenantId: string): Promise<ExperimentalFeature[]> {
    const rows = await this.sql
      .prepare(
        `SELECT feature FROM workspace_experimental_entitlements
          WHERE tenant_id = ? AND enabled = 1`,
      )
      .bind(tenantId)
      .all<{ feature: string }>();
    return (rows.results ?? [])
      .map((row) => row.feature)
      .filter((feature): feature is ExperimentalFeature =>
        (EXPERIMENTAL_FEATURES as readonly string[]).includes(feature),
      );
  }

  async isExperimentalFeatureEnabled(
    tenantId: string,
    feature: ExperimentalFeature,
  ): Promise<boolean> {
    const row = await this.sql
      .prepare(
        `SELECT enabled FROM workspace_experimental_entitlements
          WHERE tenant_id = ? AND feature = ?`,
      )
      .bind(tenantId, feature)
      .first<{ enabled: number }>();
    return row?.enabled === 1;
  }

  async setExperimentalFeatures(input: {
    tenantId: string;
    features: ExperimentalFeature[];
    updatedByUserId: string;
  }): Promise<ExperimentalFeature[]> {
    const enabled = new Set(input.features);
    const now = Date.now();
    for (const feature of EXPERIMENTAL_FEATURES) {
      await this.sql
        .prepare(
          `INSERT INTO workspace_experimental_entitlements
             (tenant_id, feature, enabled, updated_by_user_id, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(tenant_id, feature) DO UPDATE SET
             enabled = excluded.enabled,
             updated_by_user_id = excluded.updated_by_user_id,
             updated_at = excluded.updated_at`,
        )
        .bind(input.tenantId, feature, enabled.has(feature) ? 1 : 0, input.updatedByUserId, now)
        .run();
    }
    return this.getExperimentalFeatures(input.tenantId);
  }

  async getProfileForTenant(tenantId: string): Promise<OrgDefaultProfile> {
    return this.getProfile(await this.resolveOrgIdForTenant(tenantId));
  }

  async getAskOmaIntentRoutingPolicyForTenant(tenantId: string): Promise<AskOmaIntentRoutingPolicy> {
    return this.getAskOmaIntentRoutingPolicy(await this.resolveOrgIdForTenant(tenantId));
  }

  async getAskOmaIntentRoutingPolicy(orgId = this.defaultOrgId): Promise<AskOmaIntentRoutingPolicy> {
    const row = await this.sql
      .prepare(
        `SELECT org_id, auto_routing_enabled, low_confidence_threshold, updated_at
           FROM org_ask_oma_intent_routing_policies
          WHERE org_id = ?`,
      )
      .bind(orgId)
      .first<{ org_id: string; auto_routing_enabled: number; low_confidence_threshold: number | null; updated_at: number }>();
    if (!row) {
      return {
        org_id: orgId,
        configured: false,
        auto_routing_enabled: false,
        low_confidence_threshold: null,
        updated_at: null,
      };
    }
    return {
      org_id: row.org_id,
      configured: true,
      auto_routing_enabled: row.auto_routing_enabled !== 0,
      low_confidence_threshold: row.low_confidence_threshold === null ? null : Number(row.low_confidence_threshold),
      updated_at: Number(row.updated_at),
    };
  }

  async putAskOmaIntentRoutingPolicy(
    orgId = this.defaultOrgId,
    input: PutAskOmaIntentRoutingPolicy,
  ): Promise<AskOmaIntentRoutingPolicy> {
    const threshold = input.low_confidence_threshold ?? null;
    if (input.auto_routing_enabled && (threshold === null || !Number.isFinite(threshold) || threshold < 0 || threshold > 1)) {
      throw new Error("low_confidence_threshold between 0 and 1 is required when automatic routing is enabled");
    }
    const now = Date.now();
    await this.sql
      .prepare(
        `INSERT INTO org_ask_oma_intent_routing_policies
          (org_id, auto_routing_enabled, low_confidence_threshold, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(org_id) DO UPDATE SET
           auto_routing_enabled = excluded.auto_routing_enabled,
           low_confidence_threshold = excluded.low_confidence_threshold,
           updated_at = excluded.updated_at`,
      )
      .bind(orgId, input.auto_routing_enabled ? 1 : 0, threshold, now)
      .run();
    return this.getAskOmaIntentRoutingPolicy(orgId);
  }

  async getProfile(orgId = this.defaultOrgId): Promise<OrgDefaultProfile> {
    const row = await this.sql
      .prepare(
        `SELECT org_id, default_model_json,
                allowed_harnesses_json, default_harness, allow_byok,
                allow_dedicated_environment, networking_policy_json,
                created_at, updated_at
           FROM org_default_profiles
          WHERE org_id = ?`,
      )
      .bind(orgId)
      .first<OrgDefaultProfileRow>();
    if (!row) {
      throw new Error(`Org default profile not found for ${orgId}`);
    }
    return rowToProfile(row);
  }

  async putProfile(
    orgId = this.defaultOrgId,
    input: PutOrgDefaultProfile,
  ): Promise<OrgDefaultProfile> {
    const current = await this.getProfile(orgId);
    const next: OrgDefaultProfile = {
      ...current,
      default_model: input.default_model === undefined ? current.default_model : input.default_model,
      allowed_harnesses: input.allowed_harnesses ?? current.allowed_harnesses,
      default_harness: input.default_harness === undefined
        ? current.default_harness
        : input.default_harness,
      allow_byok: input.allow_byok ?? current.allow_byok,
      allow_dedicated_environment: input.allow_dedicated_environment ??
        current.allow_dedicated_environment,
      networking_policy: input.networking_policy === undefined
        ? current.networking_policy
        : input.networking_policy,
      updated_at: Date.now(),
    };

    await this.sql
      .prepare(
        `UPDATE org_default_profiles
            SET default_model_json = ?,
                allowed_harnesses_json = ?,
                default_harness = ?,
                allow_byok = ?,
                allow_dedicated_environment = ?,
                networking_policy_json = ?,
                updated_at = ?
          WHERE org_id = ?`,
      )
      .bind(
        jsonOrNull(next.default_model),
        JSON.stringify(next.allowed_harnesses),
        next.default_harness,
        next.allow_byok ? 1 : 0,
        next.allow_dedicated_environment ? 1 : 0,
        jsonOrNull(next.networking_policy),
        next.updated_at,
        orgId,
      )
      .run();

    return this.getProfile(orgId);
  }
}

interface OrgDefaultProfileRow {
  org_id: string;
  default_model_json: string | null;
  allowed_harnesses_json: string;
  default_harness: string | null;
  allow_byok: number;
  allow_dedicated_environment: number;
  networking_policy_json: string | null;
  created_at: number;
  updated_at: number;
}

function rowToProfile(row: OrgDefaultProfileRow): OrgDefaultProfile {
  return {
    org_id: row.org_id,
    default_model: parseJsonOrNull<OrgModelDefault>(row.default_model_json),
    allowed_harnesses: parseJsonOrNull<string[]>(row.allowed_harnesses_json) ?? [],
    default_harness: row.default_harness,
    allow_byok: row.allow_byok !== 0,
    allow_dedicated_environment: row.allow_dedicated_environment !== 0,
    networking_policy: parseJsonOrNull<Record<string, unknown>>(row.networking_policy_json),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
  };
}

function parseJsonOrNull<T>(raw: string | null): T | null {
  if (!raw) return null;
  return JSON.parse(raw) as T;
}

function jsonOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}

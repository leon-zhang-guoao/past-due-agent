import { randomUUID } from "node:crypto";
import type { SqlClient } from "@open-managed-agents/sql-client";
import {
  assertSandboxDnsReport, sameSandboxDnsIdentity, validateSandboxDnsRequirement,
  type EnvironmentWorkService, type SandboxDnsRequirement, type SandboxDnsReport,
  type EnvironmentWorkDataType, type SandboxDnsIdentity,
} from "@open-managed-agents/execution-plane";
import type { SqlEnvironmentWorkerRegistry } from "./environment-worker-registry.js";
import type { SqlSandboxOperationResultStore } from "./sandbox-operation-store.js";

export interface EnterpriseDnsProfile extends SandboxDnsRequirement { role: "primary" | "standby" }
interface DnsCheck {
  work_id: string; tenant_id: string; environment_id: string; session_id: string;
  requirement: SandboxDnsRequirement; expires_at: number;
  created_at: number;
}
export interface EnterpriseDnsState {
  version: number; enabled: boolean; profiles: EnterpriseDnsProfile[]; active_profile_id: string | null;
  last_check: DnsCheck | null; active_observation: SandboxDnsReport | null;
  updated_at: string | null; updated_by: string | null;
}

export function dnsRequirement(profile: EnterpriseDnsProfile): SandboxDnsRequirement {
  return { deployment_id: profile.deployment_id, profile_id: profile.profile_id, revision: profile.revision,
    checks: profile.checks.map((c) => ({ hostname: c.hostname, expected_cidrs: [...c.expected_cidrs] })) };
}

export class EnterpriseDnsConflict extends Error {}

export function filterDnsWorkTypes(state: EnterpriseDnsState, declaration: SandboxDnsIdentity | null,
  types: readonly EnvironmentWorkDataType[], provider: string | null): readonly EnvironmentWorkDataType[] {
  if (provider !== "opensandbox" || !state.enabled) return types;
  const active = state.profiles.find((p) => p.profile_id === state.active_profile_id);
  if (active && sameSandboxDnsIdentity(declaration, active)) return types;
  return types.filter((type) => type !== "sandbox.exec" && type !== "sandbox.create");
}

/** One organization row, two configuration slots and one manual active pointer.
 * Work/result stores provide the bounded verification job; no DNS pool scheduler. */
export class EnterpriseDnsService {
  constructor(private readonly deps: {
    sql: SqlClient; work: EnvironmentWorkService; results: SqlSandboxOperationResultStore;
    workers: SqlEnvironmentWorkerRegistry;
  }) {}

  async ensureSchema(): Promise<void> {
    await this.deps.sql.exec(`CREATE TABLE IF NOT EXISTS org_sandbox_dns (
      org_id TEXT PRIMARY KEY, version BIGINT NOT NULL, state_json TEXT NOT NULL
    )`);
  }

  async get(orgId: string): Promise<EnterpriseDnsState> {
    const row = await this.deps.sql.prepare("SELECT state_json FROM org_sandbox_dns WHERE org_id = ?")
      .bind(orgId).first<{ state_json: string }>();
    return row ? JSON.parse(row.state_json) : { version: 0, enabled: false, profiles: [], active_profile_id: null,
      last_check: null, active_observation: null, updated_at: null, updated_by: null };
  }

  async save(orgId: string, actorId: string, input: { expected_version: number; enabled: boolean; profiles: EnterpriseDnsProfile[] }): Promise<EnterpriseDnsState> {
    if (!input || typeof input.enabled !== "boolean" || !Array.isArray(input.profiles) || input.profiles.length > 2 ||
        (input.enabled && !input.profiles.some((p) => p?.role === "primary"))) throw new Error("Configure a primary DNS profile and at most one standby");
    const profiles = input.profiles.map((p) => {
      validateSandboxDnsRequirement(p);
      if (p.role !== "primary" && p.role !== "standby") throw new Error("Invalid DNS profile role");
      return { ...dnsRequirement(p), role: p.role };
    });
    if (new Set(profiles.map((p) => p.role)).size !== profiles.length || new Set(profiles.map((p) => p.profile_id)).size !== profiles.length ||
        new Set(profiles.map((p) => p.deployment_id)).size > 1) throw new Error("DNS profiles must have distinct roles/IDs and use one OpenSandbox deployment");
    const current = await this.get(orgId);
    const oldActive = current.profiles.find((p) => p.profile_id === current.active_profile_id);
    const newActive = profiles.find((p) => p.profile_id === current.active_profile_id);
    const preserveActive = !!oldActive && !!newActive && JSON.stringify(dnsRequirement(newActive)) === JSON.stringify(dnsRequirement(oldActive));
    if (input.enabled && oldActive && !preserveActive) {
      throw new EnterpriseDnsConflict("Switch to standby or explicitly disable enterprise DNS before editing the active configuration");
    }
    return this.write(orgId, input.expected_version, { ...current, enabled: input.enabled, profiles,
      active_profile_id: preserveActive ? current.active_profile_id : null,
      active_observation: preserveActive ? current.active_observation : null, last_check: null }, actorId);
  }

  async activeRequirement(orgId: string): Promise<SandboxDnsRequirement | undefined> {
    const state = await this.get(orgId);
    if (!state.enabled) return undefined;
    const profile = state.profiles.find((p) => p.profile_id === state.active_profile_id);
    if (!profile) throw new EnterpriseDnsConflict("enterprise_dns_not_active: administrator must verify and activate the deployment DNS first");
    return dnsRequirement(profile);
  }

  async verify(orgId: string, tenantId: string, actorId: string, input: { expected_version: number; profile_id: string; environment_id: string }): Promise<EnterpriseDnsState> {
    const current = await this.get(orgId);
    const profile = current.profiles.find((p) => p.profile_id === input.profile_id);
    if (!current.enabled || !profile) throw new Error("Enterprise DNS profile is not configured/enabled");
    const requirement = dnsRequirement(profile);
    await this.assertWorker({ tenantId, environmentId: input.environment_id }, requirement);
    const sessionId = `dnscheck_${randomUUID()}`;
    const work = await this.deps.work.enqueueSandboxDnsCheck({ tenantId, environmentId: input.environment_id,
      sessionId, operationId: sessionId, generation: 1, requirement, verifyOnly: true });
    try {
      return await this.write(orgId, input.expected_version, { ...current, last_check: {
        work_id: work.id, tenant_id: tenantId, environment_id: input.environment_id, session_id: sessionId,
        requirement, created_at: Date.now(), expires_at: Date.now() + 120_000,
      } }, actorId);
    } catch (error) {
      await this.deps.work.stop({ tenantId, environmentId: input.environment_id, workId: work.id, force: true }).catch(() => {});
      throw error;
    }
  }

  async checkStatus(state: EnterpriseDnsState): Promise<{ status: "none" | "pending" | "passed" | "failed" | "expired"; error?: string; report?: SandboxDnsReport }> {
    const check = state.last_check;
    if (!check) return { status: "none" };
    if (Date.now() > check.expires_at) return { status: "expired", error: "Verification expired; run a new check" };
    const result = await this.deps.results.get({ tenantId: check.tenant_id, environmentId: check.environment_id, workId: check.work_id });
    if (!result) return { status: "pending" };
    if (!result.ok) return { status: "failed", error: result.errorText?.slice(0, 2000) ?? "DNS check failed" };
    try {
      if (result.sessionId !== check.session_id || !result.resultText || result.resultText.length > 32_768) throw new Error("Invalid DNS verification work result");
      const value = JSON.parse(result.resultText);
      if (value.verify_only !== true || value.cleaned_up !== true || value.provider !== "opensandbox") throw new Error("Verification sandbox was not cleaned up");
      assertSandboxDnsReport(value.dns, check.requirement);
      if (value.sandbox_id !== value.dns.sandbox_id || value.dns.generation !== 1 ||
          Date.parse(value.dns.checked_at) < check.created_at - 5000 || Date.parse(value.dns.checked_at) > check.expires_at) throw new Error("Invalid DNS verification context");
      return { status: "passed", report: value.dns };
    } catch (error) { return { status: "failed", error: error instanceof Error ? error.message : "Invalid DNS verification result" }; }
  }

  async activate(orgId: string, actorId: string, input: { expected_version: number; work_id: string }): Promise<EnterpriseDnsState> {
    const state = await this.get(orgId);
    if (!state.enabled || state.last_check?.work_id !== input.work_id) throw new EnterpriseDnsConflict("DNS verification has been replaced; refresh and verify again");
    const check = await this.checkStatus(state);
    if (check.status !== "passed" || !check.report) throw new EnterpriseDnsConflict(check.error ?? "DNS verification has not passed");
    await this.assertWorker({ tenantId: state.last_check.tenant_id, environmentId: state.last_check.environment_id }, state.last_check.requirement);
    return this.write(orgId, input.expected_version, { ...state, active_profile_id: check.report.requirement.profile_id,
      active_observation: check.report, last_check: null }, actorId);
  }

  async assertWorker(scope: { tenantId: string; environmentId: string }, requirement: SandboxDnsRequirement): Promise<void> {
    const [binding, workers] = await Promise.all([this.deps.workers.getRuntimeBinding(scope), this.deps.workers.list(scope)]);
    const online = workers.filter((w) => w.status === "online" && w.capability_fingerprint === binding?.capability_fingerprint);
    if (binding?.provider !== "opensandbox" || binding.capabilities.sandbox_dns_contract !== "1" || !online.length ||
        !online.every((w) => w.work_types.includes("sandbox.dns_check") && sameSandboxDnsIdentity(w.dns_declaration, requirement))) {
      throw new EnterpriseDnsConflict("sandbox_dns_worker_mismatch: all online bound workers must support DNS checks and declare the requested deployment/profile/revision");
    }
  }

  private async write(orgId: string, expectedVersion: number, value: EnterpriseDnsState, actorId: string): Promise<EnterpriseDnsState> {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || value.version !== expectedVersion) throw new EnterpriseDnsConflict("DNS configuration changed; refresh before saving");
    const state = { ...value, version: expectedVersion + 1, updated_at: new Date().toISOString(), updated_by: actorId };
    const result = await this.deps.sql.prepare(`INSERT INTO org_sandbox_dns (org_id, version, state_json) VALUES (?, ?, ?)
      ON CONFLICT(org_id) DO UPDATE SET version = excluded.version, state_json = excluded.state_json
      WHERE org_sandbox_dns.version = ?`).bind(orgId, state.version, JSON.stringify(state), expectedVersion).run();
    if (Number(result.meta?.changes ?? 0) !== 1) throw new EnterpriseDnsConflict("DNS configuration changed concurrently; refresh before saving");
    return state;
  }
}

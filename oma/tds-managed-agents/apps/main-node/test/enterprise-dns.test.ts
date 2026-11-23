import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { EnvironmentWorkService, type SandboxDnsReport } from "@open-managed-agents/execution-plane";
import type { SqlClient } from "@open-managed-agents/sql-client";
import { EnterpriseDnsService, dnsRequirement, filterDnsWorkTypes, type EnterpriseDnsProfile, type EnterpriseDnsState } from "../src/lib/enterprise-dns.js";
import { buildEnterpriseDnsRoutes } from "../src/routes/enterprise-dns.js";
import { ensureEnvironmentWorkSchema, SqlEnvironmentWorkRepo } from "../src/lib/sql-environment-work-repo.js";
import { ensureEnvironmentWorkerRegistrySchema, SqlEnvironmentWorkerRegistry } from "../src/lib/environment-worker-registry.js";
import { ensureSandboxOperationResultSchema, SqlSandboxOperationResultStore } from "../src/lib/sandbox-operation-store.js";

const primary: EnterpriseDnsProfile = { role: "primary", deployment_id: "corp", profile_id: "corp-main", revision: "1",
  checks: [{ hostname: "dns-health.corp.example", expected_cidrs: ["10.20.0.0/16"] }] };
const standby: EnterpriseDnsProfile = { ...primary, role: "standby", profile_id: "corp-backup" };
const scope = { tenantId: "tenant-a", environmentId: "env-a" };
const databases: DatabaseSync[] = [];
afterEach(() => { vi.useRealTimers(); databases.splice(0).forEach((db) => db.close()); });

async function fixture() {
  const db = new DatabaseSync(":memory:"); databases.push(db);
  const sql = {
    async exec(query: string) { db.exec(query); },
    prepare(query: string) {
      const statement = (values: unknown[] = []): unknown => ({
        bind: (...args: unknown[]) => statement(args),
        async run() { return { meta: { changes: Number(db.prepare(query).run(...values as never[]).changes) } }; },
        async first() { return db.prepare(query).get(...values as never[]) ?? null; },
        async all() { return { results: db.prepare(query).all(...values as never[]) }; },
      });
      return statement();
    },
  } as SqlClient;
  await ensureEnvironmentWorkSchema(sql, "sqlite");
  await ensureEnvironmentWorkerRegistrySchema(sql);
  await ensureSandboxOperationResultSchema(sql);
  const crypto = { encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const work = new EnvironmentWorkService({ repo: new SqlEnvironmentWorkRepo(sql, crypto, crypto) });
  const workers = new SqlEnvironmentWorkerRegistry(sql);
  const results = new SqlSandboxOperationResultStore(sql);
  const dns = new EnterpriseDnsService({ sql, work, workers, results }); await dns.ensureSchema();
  async function declare(profile = primary) {
    await workers.bindRuntime({ ...scope, provider: "opensandbox", fingerprint: "same-runtime", capabilities: { sandbox_dns_contract: "1" } });
    await workers.touch({ ...scope, workerId: "worker-a", polled: true, capabilityFingerprint: "same-runtime",
      workTypes: ["sandbox.dns_check", "sandbox.exec", "sandbox.destroy"],
      dnsDeclarationJson: JSON.stringify({ deployment_id: profile.deployment_id, profile_id: profile.profile_id, revision: profile.revision }) });
  }
  async function succeed(state: EnterpriseDnsState, overrides: Record<string, unknown> = {}) {
    const check = state.last_check!;
    const report: SandboxDnsReport = { requirement: check.requirement, sandbox_id: "probe-sandbox", generation: 1,
      checked_at: new Date().toISOString(), method: "getent_ahostsv4",
      answers: [{ hostname: primary.checks[0].hostname, addresses: ["10.20.1.1"] }] };
    await results.report({ ...scope, workId: check.work_id, sessionId: check.session_id, ok: true,
      resultText: JSON.stringify({ provider: "opensandbox", sandbox_id: report.sandbox_id, dns: report, verify_only: true, cleaned_up: true, ...overrides }) });
  }
  return { db, sql, work, workers, results, dns, declare, succeed };
}

describe("enterprise DNS configuration and manual failover", () => {
  it("keeps unconfigured deployments compatible; refuses activation without sandbox proof", async () => {
    const f = await fixture();
    expect(await f.dns.activeRequirement("org-a")).toBeUndefined();
    const saved = await f.dns.save("org-a", "admin", { expected_version: 0, enabled: true, profiles: [primary, standby] });
    await expect(f.dns.activeRequirement("org-a")).rejects.toThrow("not_active");
    await f.declare();
    const verifying = await f.dns.verify("org-a", scope.tenantId, "admin", { expected_version: saved.version, profile_id: primary.profile_id, environment_id: scope.environmentId });
    expect(await f.dns.checkStatus(verifying)).toEqual({ status: "pending" });
    await expect(f.dns.activate("org-a", "admin", { expected_version: verifying.version, work_id: verifying.last_check!.work_id })).rejects.toThrow("not passed");
    expect(await f.work.poll({ ...scope, workerId: "old", workTypes: ["sandbox.create"] })).toBeNull();
    expect((await f.work.poll({ ...scope, workerId: "new", workTypes: ["sandbox.dns_check"] }))?.data).toMatchObject({ type: "sandbox.dns_check", verify_only: true, requirement: dnsRequirement(primary) });
    await f.succeed(verifying);
    const active = await f.dns.activate("org-a", "admin", { expected_version: verifying.version, work_id: verifying.last_check!.work_id });
    expect(active.active_profile_id).toBe(primary.profile_id);
    expect(await f.dns.activeRequirement("org-a")).toEqual(dnsRequirement(primary));
    expect(await f.dns.activeRequirement("org-b")).toBeUndefined();
  });

  it("preserves the active pointer on failed standby checks, then switches with fresh evidence", async () => {
    const f = await fixture(); await f.declare();
    let state = await f.dns.save("org-a", "admin", { expected_version: 0, enabled: true, profiles: [primary, standby] });
    state = await f.dns.verify("org-a", scope.tenantId, "admin", { expected_version: state.version, profile_id: primary.profile_id, environment_id: scope.environmentId });
    await f.succeed(state); state = await f.dns.activate("org-a", "admin", { expected_version: state.version, work_id: state.last_check!.work_id });
    await expect(f.dns.verify("org-a", scope.tenantId, "admin", { expected_version: state.version, profile_id: standby.profile_id, environment_id: scope.environmentId })).rejects.toThrow("worker_mismatch");
    await f.declare(standby);
    state = await f.dns.verify("org-a", scope.tenantId, "admin", { expected_version: state.version, profile_id: standby.profile_id, environment_id: scope.environmentId });
    await f.succeed(state, { cleaned_up: false });
    expect((await f.dns.checkStatus(state)).status).toBe("failed");
    await expect(f.dns.activate("org-a", "admin", { expected_version: state.version, work_id: state.last_check!.work_id })).rejects.toThrow("cleaned up");
    expect((await f.dns.get("org-a")).active_profile_id).toBe(primary.profile_id);
    await f.succeed(state);
    const active = await f.dns.activate("org-a", "admin", { expected_version: state.version, work_id: state.last_check!.work_id });
    expect(active.active_profile_id).toBe(standby.profile_id);
  });

  it("uses CAS and refuses stale, replaced or mismatched proof", async () => {
    const f = await fixture(); await f.declare();
    const saved = await f.dns.save("org-a", "admin", { expected_version: 0, enabled: true, profiles: [primary] });
    await expect(f.dns.save("org-a", "admin", { expected_version: 0, enabled: true, profiles: [primary] })).rejects.toThrow("changed");
    const checking = await f.dns.verify("org-a", scope.tenantId, "admin", { expected_version: saved.version, profile_id: primary.profile_id, environment_id: scope.environmentId });
    await f.succeed(checking, { sandbox_id: "another-sandbox" });
    expect((await f.dns.checkStatus(checking)).status).toBe("failed");
    await f.succeed(checking);
    await f.declare(standby);
    await expect(f.dns.activate("org-a", "admin", { expected_version: checking.version, work_id: checking.last_check!.work_id })).rejects.toThrow("worker_mismatch");
    vi.useFakeTimers(); vi.setSystemTime(checking.last_check!.expires_at + 1);
    expect((await f.dns.checkStatus(checking)).status).toBe("expired");
    await expect(f.dns.activate("org-a", "admin", { expected_version: checking.version, work_id: checking.last_check!.work_id })).rejects.toThrow("expired");
  });

  it("separates changing DNS declarations from immutable runtime identity and preserves declarations on ack", async () => {
    const f = await fixture(); await f.declare();
    await f.workers.touch({ ...scope, workerId: "worker-a", polled: false });
    expect((await f.workers.list(scope))[0].dns_declaration?.profile_id).toBe(primary.profile_id);
    expect((await f.workers.list(scope))[0].work_types).toContain("sandbox.dns_check");
    await f.declare(standby);
    expect((await f.workers.getRuntimeBinding(scope))?.capability_fingerprint).toBe("same-runtime");
    expect((await f.workers.list(scope))[0].dns_declaration?.profile_id).toBe(standby.profile_id);
  });

  it("does not permit duplicate roles or two execution deployments", async () => {
    const f = await fixture();
    for (const profiles of [[primary, { ...standby, role: "primary" as const }], [primary, { ...standby, deployment_id: "other" }]]) {
      await expect(f.dns.save("org-a", "admin", { expected_version: 0, enabled: true, profiles })).rejects.toThrow("distinct roles");
    }
  });

  it("invalidates activation when a disabled profile is edited, preventing enable from bypassing verification", async () => {
    const f = await fixture(); await f.declare();
    let state = await f.dns.save("org-a", "admin", { expected_version: 0, enabled: true, profiles: [primary] });
    state = await f.dns.verify("org-a", scope.tenantId, "admin", { expected_version: state.version, profile_id: primary.profile_id, environment_id: scope.environmentId });
    await f.succeed(state); state = await f.dns.activate("org-a", "admin", { expected_version: state.version, work_id: state.last_check!.work_id });
    const changed = { ...primary, revision: "2" };
    await expect(f.dns.save("org-a", "admin", { expected_version: state.version, enabled: true, profiles: [changed] })).rejects.toThrow("Switch to standby");
    state = await f.dns.save("org-a", "admin", { expected_version: state.version, enabled: false, profiles: [changed] });
    expect(state.active_profile_id).toBeNull(); expect(state.active_observation).toBeNull();
    await f.dns.save("org-a", "admin", { expected_version: state.version, enabled: true, profiles: [changed] });
    await expect(f.dns.activeRequirement("org-a")).rejects.toThrow("not_active");
  });

  it("gates only OpenSandbox execution and preserves verification, file and cleanup work", async () => {
    const f = await fixture();
    const state = await f.dns.save("org-a", "admin", { expected_version: 0, enabled: true, profiles: [primary] });
    const types = ["sandbox.create", "sandbox.exec", "sandbox.dns_check", "sandbox.read_file", "sandbox.destroy"] as const;
    expect(filterDnsWorkTypes(state, null, types, "openshell")).toEqual(types);
    expect(filterDnsWorkTypes(state, null, types, "opensandbox")).toEqual(["sandbox.dns_check", "sandbox.read_file", "sandbox.destroy"]);
    expect(filterDnsWorkTypes({ ...state, active_profile_id: primary.profile_id }, primary, types, "opensandbox")).toEqual(types);
  });

  it("enforces super-admin authorization even when invoked outside the normal middleware", async () => {
    const f = await fixture();
    const app = new Hono();
    app.route("/dns", buildEnterpriseDnsRoutes({ dns: f.dns, resolveOrg: async () => "org-a", isSuperAdmin: () => false, environmentExists: async () => true }));
    expect((await app.request("/dns")).status).toBe(403);
    expect((await app.request("/dns/activate", { method: "POST", body: "{}" })).status).toBe(403);
  });

  it("serves the configured Console paths and refuses a stale activation request", async () => {
    const f = await fixture();
    const app = new Hono();
    app.route("/v1/oma/org/sandbox-dns", buildEnterpriseDnsRoutes({ dns: f.dns, resolveOrg: async () => "org-a",
      isSuperAdmin: () => true, environmentExists: async () => true }));
    // The real auth middleware supplies the human actor and workspace.
    const authenticated = new Hono();
    authenticated.use("*", async (c, next) => {
      (c as unknown as { set(key: string, value: unknown): void }).set("auth_actor", { type: "user", id: "admin" });
      (c as unknown as { set(key: string, value: unknown): void }).set("tenant_id", scope.tenantId);
      await next();
    });
    authenticated.route("/", app);
    const base = "/v1/oma/org/sandbox-dns";
    expect((await authenticated.request(base)).status).toBe(200);
    const save = await authenticated.request(base, { method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ expected_version: 0, enabled: true, profiles: [primary] }) });
    expect(save.status).toBe(200);
    await f.declare();
    const verify = await authenticated.request(`${base}/verify`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ expected_version: 1, profile_id: primary.profile_id, environment_id: scope.environmentId }) });
    expect(verify.status).toBe(202);
    const verifying = await verify.json() as EnterpriseDnsState; await f.succeed(verifying);
    const activate = await authenticated.request(`${base}/activate`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ expected_version: 0, work_id: verifying.last_check!.work_id }) });
    expect(activate.status).toBe(409);
    expect((await f.dns.get("org-a")).active_profile_id).toBeNull();
  });
});

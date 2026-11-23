import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { AgentScheduleService } from "@open-managed-agents/agent-schedules";
import { InMemoryAgentScheduleRepo } from "@open-managed-agents/agent-schedules/test-fakes";
import { buildNodeAgentScheduleRoutes } from "../src/routes/agent-schedules.js";
import type { AgentSchedule } from "@open-managed-agents/agent-schedules";

describe("agent schedule routes", () => {
  it.each([null, "2020-01-01T00:00:00.000Z"])("resumes a paused schedule with next_run_at=%s and schedules a future occurrence", async (nextRunAt) => {
    const repo = new InMemoryAgentScheduleRepo();
    await repo.create({ ...testSchedule("sch_paused", "agent_1"), status: "paused", next_run_at: nextRunAt });
    const service = new AgentScheduleService({ repo, occurrences: { next: () => Date.now() + 60_000 }, sessions: { create: async () => ({ id: "sess_1" }) } });
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); c.set("auth_actor", { type: "user", id: "owner_1" }); await next(); });
    app.route("/", buildNodeAgentScheduleRoutes({ repo, service, validateTarget: async () => null, authorize: async () => true }));
    const beforeResume = Date.now();
    const response = await app.request("http://oma.test/sch_paused/resume", { method: "POST" });
    expect(response.status).toBe(200);
    const resumed = await response.json();
    expect(resumed.status).toBe("active");
    expect(resumed.next_run_at).not.toBeNull();
    expect(Date.parse(resumed.next_run_at)).toBeGreaterThan(beforeResume);
    expect(await repo.get({ tenantId: "tenant_1", scheduleId: "sch_paused" })).toMatchObject({ status: "active", next_run_at: resumed.next_run_at });
    expect((await app.request("http://oma.test/sch_paused/pause", { method: "POST" })).status).toBe(200);
    expect(await repo.get({ tenantId: "tenant_1", scheduleId: "sch_paused" })).toMatchObject({ status: "paused" });
    expect((await app.request("http://oma.test/sch_paused/resume", { method: "POST" })).status).toBe(200);
    expect(await repo.get({ tenantId: "tenant_1", scheduleId: "sch_paused" })).toMatchObject({ status: "active" });
  });

  it("limits a member to schedules whose agent they own, including run history", async () => {
    const repo = new InMemoryAgentScheduleRepo();
    const owned = testSchedule("sch_owned", "agent_owned");
    const other = testSchedule("sch_other", "agent_other");
    await repo.create(owned);
    await repo.create(other);
    const service = new AgentScheduleService({ repo, occurrences: { next: () => Date.now() + 60_000 }, sessions: { create: async () => ({ id: "sess_1" }) } });
    const routes = buildNodeAgentScheduleRoutes({
      repo, service, validateTarget: async () => null,
      authorize: async ({ agentId }) => agentId === "agent_owned",
    });
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); c.set("auth_actor", { type: "user", id: "member_1" }); await next(); });
    app.route("/", routes);

    const listed = await app.request("http://oma.test/");
    expect((await listed.json()).data.map((item: AgentSchedule) => item.id)).toEqual(["sch_owned"]);
    expect((await app.request("http://oma.test/sch_owned/runs")).status).toBe(200);
    expect((await app.request("http://oma.test/sch_other/runs")).status).toBe(403);
  });

  it("limits member notifications to approved Teams channels and their own email", async () => {
    const repo = new InMemoryAgentScheduleRepo();
    const service = new AgentScheduleService({ repo, occurrences: { next: () => Date.now() + 60_000 }, sessions: { create: async () => ({ id: "sess_1" }) } });
    const routes = buildNodeAgentScheduleRoutes({
      repo, service, validateTarget: async () => null, authorize: async () => true, isAdmin: async () => false,
      notificationRules: {
        listSmtp: async () => [{ id: "smtp_1", name: "Workspace mail", from_address: "oma@example.com", status: "active" }],
        listEndpoints: async () => [
          { id: "teams_1", name: "Approved Teams", channel: "teams", status: "active" },
          { id: "slack_1", name: "Slack", channel: "slack", status: "active" },
        ],
        getScheduleRule: async () => null,
        saveScheduleRule: async (input) => ({ schedule_id: input.scheduleId, notify_on: input.notifyOn, smtp_config_id: input.smtpConfigId, email_recipients: input.emailRecipients, endpoint_ids: input.endpointIds, include_pdf: false }),
        deleteScheduleRule: async () => undefined,
        listScheduleDeliveries: async () => [],
        listScheduleRunHistory: async () => [],
      },
    });
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); c.set("auth_actor", { type: "user", id: "member_1", email: "member@example.com" }); await next(); });
    app.route("/", routes);
    const base = {
      name: "Daily", agent_id: "agent_owned", agent_version: 1, initial_message: "Run",
      cron: { expression: "0 9 * * *", timezone: "UTC" },
    };
    const post = (notification: Record<string, unknown>) => app.request("http://oma.test/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...base, notification }),
    });
    expect((await post({ notify_on: "always", smtp_config_id: "smtp_1", email_recipients: ["other@example.com"] })).status).toBe(403);
    expect((await post({ notify_on: "always", endpoint_ids: ["slack_1"] })).status).toBe(403);
    expect((await post({ notify_on: "always", smtp_config_id: "smtp_1", email_recipients: ["member@example.com"] })).status).toBe(201);
    expect((await post({ notify_on: "always", endpoint_ids: ["teams_1"] })).status).toBe(201);
  });

  it("creates a schedule and Run now returns a normal session reference", async () => {
    const repo = new InMemoryAgentScheduleRepo();
    const service = new AgentScheduleService({
      repo,
      occurrences: { next: () => Date.parse("2026-08-26T01:00:00.000Z") },
      sessions: { create: async () => ({ id: "sess_1" }) },
    });
    const routes = buildNodeAgentScheduleRoutes({
      repo,
      service,
      validateTarget: async () => null,
      authorize: async () => true,
    });
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant_1");
      c.set("auth_actor", { type: "user", id: "user_1" });
      await next();
    });
    app.route("/", routes);

    const create = await app.request("http://oma.test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Daily digest", agent_id: "agent_1", agent_version: 3,
        environment_id: "env_1", initial_message: "Create the digest",
        vault_ids: ["vault_1"],
        resources: [{ type: "file", file_id: "file_1", mount_path: "/workspace/input.csv" }, { type: "memory_store", memory_store_id: "store_1", access: "read_only", instructions: "Reference notes" }],
        cron: { expression: "0 9 * * *", timezone: "Asia/Singapore" },
      }),
    });
    expect(create.status).toBe(201);
    const schedule = await create.json() as { id: string; next_run_at: string; vault_ids: string[]; resources: unknown[] };
    expect(schedule.id).toMatch(/^sch_/);
    expect(schedule.next_run_at).toBeTruthy();
    expect(schedule.vault_ids).toEqual(["vault_1"]);
    expect(schedule.resources).toEqual([{ type: "file", file_id: "file_1", mount_path: "/workspace/input.csv" }, { type: "memory_store", memory_store_id: "store_1", access: "read_only", instructions: "Reference notes" }]);

    const run = await app.request(`http://oma.test/${schedule.id}/run`, { method: "POST" });
    expect(run.status).toBe(201);
    expect(await run.json()).toMatchObject({ type: "session", id: "sess_1", schedule_id: schedule.id, trigger: "manual" });
  });

  it("explains how to repair a legacy schedule bound to unpinned Skills", async () => {
    const repo = new InMemoryAgentScheduleRepo();
    await repo.create(testSchedule("sch_legacy", "agent_1"));
    const service = new AgentScheduleService({
      repo,
      occurrences: { next: () => Date.now() + 60_000 },
      sessions: { create: async () => { throw new Error("This Agent version has unpinned skills. Publish an Agent version with concrete skill versions before creating a session."); } },
    });
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); c.set("auth_actor", { type: "user", id: "owner_1" }); await next(); });
    app.route("/", buildNodeAgentScheduleRoutes({ repo, service, validateTarget: async () => null, authorize: async () => true }));

    const response = await app.request("http://oma.test/sch_legacy/run", { method: "POST" });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("edit the schedule to select that Agent version");
  });

  it("identifies the binding that prevents an owner from saving a schedule edit", async () => {
    const repo = new InMemoryAgentScheduleRepo();
    await repo.create(testSchedule("sch_old", "agent_1"));
    const service = new AgentScheduleService({ repo, occurrences: { next: () => Date.now() + 60_000 }, sessions: { create: async () => ({ id: "sess_1" }) } });
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); c.set("auth_actor", { type: "user", id: "owner_1" }); await next(); });
    app.route("/", buildNodeAgentScheduleRoutes({ repo, service, validateTarget: async () => null, authorize: async () => true,
      validateBindings: async ({ vaultIds }) => vaultIds.includes("vault_missing") ? { status: 422, message: "Vault vault_missing no longer exists in this workspace. Remove it from this schedule or select an available Vault." } : null,
    }));

    const response = await app.request("http://oma.test/sch_old", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({
      name: "Daily", agent_id: "agent_1", agent_version: 2, initial_message: "Run", vault_ids: ["vault_missing"],
      cron: { expression: "0 9 * * *", timezone: "UTC" },
    }) });
    expect(response.status).toBe(422);
    expect((await response.json()).error).toContain("vault_missing");
  });

  it("lets an existing legacy schedule repair Vault bindings without changing its Agent version", async () => {
    const repo = new InMemoryAgentScheduleRepo();
    await repo.create({ ...testSchedule("sch_legacy", "agent_1"), agent_version: 22, vault_ids: ["vault_stale"] });
    const service = new AgentScheduleService({ repo, occurrences: { next: () => Date.now() + 60_000 }, sessions: { create: async () => ({ id: "sess_1" }) } });
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant_1"); c.set("auth_actor", { type: "user", id: "owner_1" }); await next(); });
    app.route("/", buildNodeAgentScheduleRoutes({ repo, service, authorize: async () => true,
      validateBindings: async ({ vaultIds }) => vaultIds.includes("vault_stale") ? { status: 422, message: "Stale Vault" } : null,
      validateTarget: async ({ allowUnpinnedSkills }) => allowUnpinnedSkills ? null : "Agent version has unpinned Skills",
    }));
    const payload = { name: "Daily", agent_id: "agent_1", agent_version: 22, environment_id: "env_1", initial_message: "Run", vault_ids: ["vault_valid"], resources: [], cron: { expression: "0 9 * * *", timezone: "UTC" } };

    const repaired = await app.request("http://oma.test/sch_legacy", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    expect(repaired.status).toBe(200);
    expect(await repo.get({ tenantId: "tenant_1", scheduleId: "sch_legacy" })).toMatchObject({ agent_version: 22, vault_ids: ["vault_valid"] });

    const changed = await app.request("http://oma.test/sch_legacy", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload, agent_version: 23 }) });
    expect(changed.status).toBe(422);
    expect(await repo.get({ tenantId: "tenant_1", scheduleId: "sch_legacy" })).toMatchObject({ agent_version: 22, vault_ids: ["vault_valid"] });

    const created = await app.request("http://oma.test/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload, agent_version: 23 }) });
    expect(created.status).toBe(422);
  });
});

function testSchedule(id: string, agentId: string): AgentSchedule {
  return {
    id, tenant_id: "tenant_1", name: id, agent_id: agentId, agent_version: 1,
    environment_id: "env_1", initial_message: "Run", vault_ids: [], resources: [],
    cron_expression: "0 9 * * *", timezone: "UTC", status: "active", history_retention_days: null,
    next_run_at: "2026-08-26T01:00:00.000Z", last_run_at: null,
    lease_owner: null, lease_until: null, created_at: "2026-08-25T00:00:00.000Z",
    updated_at: "2026-08-25T00:00:00.000Z", archived_at: null,
  };
}

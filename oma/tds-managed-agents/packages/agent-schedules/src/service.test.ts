import { describe, expect, it } from "vitest";
import { AgentScheduleService } from "./service";
import { InMemoryAgentScheduleRepo } from "./test-fakes";
import type { AgentSchedule } from "./types";

function schedule(overrides: Partial<AgentSchedule> = {}): AgentSchedule {
  return {
    id: "sch_1",
    tenant_id: "tenant_1",
    name: "Nightly task",
    agent_id: "agent_1",
    agent_version: 3,
    environment_id: "env_1",
    initial_message: "Do the task",
    vault_ids: [],
    resources: [],
    cron_expression: "0 9 * * 1-5",
    timezone: "Asia/Singapore",
    status: "active",
    next_run_at: "2026-08-24T01:00:00.000Z",
    last_run_at: null,
    lease_owner: null,
    lease_until: null,
    created_at: "2026-08-23T00:00:00.000Z",
    updated_at: "2026-08-23T00:00:00.000Z",
    archived_at: null,
    ...overrides,
  };
}

describe("AgentScheduleService", () => {
  it("runNow creates a normal session with schedule metadata", async () => {
    const repo = new InMemoryAgentScheduleRepo();
    await repo.create(schedule());
    const created: unknown[] = [];
    const service = new AgentScheduleService({
      repo,
      occurrences: { next: () => Date.parse("2026-08-25T01:00:00.000Z") },
      sessions: {
        create: async (input) => {
          created.push(input);
          return { id: "sess_1" };
        },
      },
    });

    const result = await service.runNow({
      tenantId: "tenant_1",
      scheduleId: "sch_1",
      actor: { type: "user", id: "user_1" },
    });

    expect(result).toEqual({ id: "sess_1" });
    expect(created[0]).toEqual(expect.objectContaining({
      actor: { type: "user", id: "user_1" },
      session: expect.objectContaining({
        agentVersion: 3,
        vaultIds: [],
        resources: [],
        metadata: { schedule: { schedule_id: "sch_1", type: "manual" } },
      }),
    }));
  });

  it("tick claims due schedules and creates a cron session", async () => {
    const repo = new InMemoryAgentScheduleRepo();
    await repo.create(schedule());
    const created: unknown[] = [];
    const service = new AgentScheduleService({
      repo,
      occurrences: { next: () => Date.parse("2026-08-25T01:00:00.000Z") },
      sessions: { create: async (input) => { created.push(input); return input; } },
    });

    await service.tick({ workerId: "worker_1", nowMs: Date.parse("2026-08-24T01:00:00.000Z") });
    await service.tick({ workerId: "worker_2", nowMs: Date.parse("2026-08-24T01:00:00.000Z") });

    expect(created).toHaveLength(1);
    expect((created[0] as { session: { metadata: unknown } }).session.metadata)
      .toEqual({ schedule: { schedule_id: "sch_1", type: "cron", scheduled_at: "2026-08-24T01:00:00.000Z" } });
    expect((await repo.get({ tenantId: "tenant_1", scheduleId: "sch_1" }))?.next_run_at)
      .toBe("2026-08-25T01:00:00.000Z");
  });

  it("allows Run now while paused but rejects archived schedules", async () => {
    const repo = new InMemoryAgentScheduleRepo();
    await repo.create(schedule({ status: "paused" }));
    const service = new AgentScheduleService({
      repo,
      occurrences: { next: () => Date.now() + 60_000 },
      sessions: { create: async () => "session" },
    });
    await expect(service.runNow({ tenantId: "tenant_1", scheduleId: "sch_1", actor: { type: "user", id: "u" } }))
      .resolves.toBe("session");

    await repo.update(schedule({ status: "archived", archived_at: new Date().toISOString() }));
    await expect(service.runNow({ tenantId: "tenant_1", scheduleId: "sch_1", actor: { type: "user", id: "u" } }))
      .rejects.toThrow("archived");
  });
});

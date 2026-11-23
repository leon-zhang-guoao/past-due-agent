import type {
  AgentScheduleRepo,
  ScheduleClock,
  ScheduleOccurrenceCalculator,
  ScheduleSessionCreator,
} from "./ports";
import type { AgentSchedule, ScheduleActor } from "./types";

const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_TICK_LIMIT = 100;

export interface AgentScheduleServiceDeps<Session = unknown> {
  repo: AgentScheduleRepo;
  sessions: ScheduleSessionCreator<Session>;
  clock?: ScheduleClock;
  occurrences: ScheduleOccurrenceCalculator;
  leaseMs?: number;
  tickLimit?: number;
  logger?: { warn(message: string, error?: unknown): void };
}

/**
 * Business module for scheduled Agent execution.
 *
 * Both manual execution and cron execution cross this seam and create a
 * normal Session. The module deliberately has no Deployment Run concept.
 */
export class AgentScheduleService<Session = unknown> {
  private readonly clock: ScheduleClock;
  private readonly leaseMs: number;
  private readonly tickLimit: number;
  private readonly logger: { warn(message: string, error?: unknown): void };

  constructor(private readonly deps: AgentScheduleServiceDeps<Session>) {
    this.clock = deps.clock ?? { nowMs: () => Date.now() };
    this.leaseMs = deps.leaseMs ?? DEFAULT_LEASE_MS;
    this.tickLimit = deps.tickLimit ?? DEFAULT_TICK_LIMIT;
    this.logger = deps.logger ?? { warn: (message, error) => console.warn(message, error) };
  }

  async runNow(input: {
    tenantId: string;
    scheduleId: string;
    actor: ScheduleActor;
  }): Promise<Session> {
    const schedule = await this.requireRunnable(input.tenantId, input.scheduleId);
    const session = await this.createSession(
      schedule,
      { type: "manual", schedule_id: schedule.id },
      input.actor,
    );
    const now = this.clock.nowMs();
    await this.deps.repo.update({
      ...schedule,
      last_run_at: new Date(now).toISOString(),
      updated_at: new Date(now).toISOString(),
    });
    return session;
  }

  async tick(input: { workerId: string; nowMs?: number }): Promise<void> {
    const nowMs = input.nowMs ?? this.clock.nowMs();
    const due = await this.deps.repo.listDue({ nowMs, limit: this.tickLimit });
    for (const schedule of due) {
      const claimed = await this.deps.repo.claim({
        tenantId: schedule.tenant_id,
        scheduleId: schedule.id,
        workerId: input.workerId,
        nowMs,
        leaseUntilMs: nowMs + this.leaseMs,
      });
      if (!claimed) continue;

      try {
        const scheduledAt = schedule.next_run_at ?? new Date(nowMs).toISOString();
        await this.createSession(
          schedule,
          { type: "cron", schedule_id: schedule.id, scheduled_at: scheduledAt },
          { type: "system", id: input.workerId },
        );
        const next = new Date(this.deps.occurrences.next({ schedule, afterMs: nowMs })).toISOString();
        await this.deps.repo.update({
          ...schedule,
          last_run_at: new Date(nowMs).toISOString(),
          next_run_at: next,
          lease_owner: null,
          lease_until: null,
          updated_at: new Date(nowMs).toISOString(),
        });
      } catch (error) {
        this.logger.warn(`[agent-schedule] schedule ${schedule.id} failed`, error);
        await this.deps.repo.update({
          ...schedule,
          lease_owner: null,
          lease_until: null,
          updated_at: new Date(nowMs).toISOString(),
        }).catch((releaseError) => this.logger.warn(`[agent-schedule] failed to release ${schedule.id}`, releaseError));
      }
    }
  }

  private async requireRunnable(tenantId: string, scheduleId: string): Promise<AgentSchedule> {
    const schedule = await this.deps.repo.get({ tenantId, scheduleId });
    if (!schedule) throw new Error("Agent schedule not found");
    if (schedule.status === "archived") throw new Error("Agent schedule is archived");
    return schedule;
  }

  private createSession(
    schedule: AgentSchedule,
    trigger: import("./types").AgentScheduleTrigger,
    actor: ScheduleActor,
  ): Promise<Session> {
    return this.deps.sessions.create({
      actor,
      session: {
        tenantId: schedule.tenant_id,
        agentId: schedule.agent_id,
        agentVersion: schedule.agent_version,
        environmentId: schedule.environment_id,
        initialMessage: schedule.initial_message,
        vaultIds: schedule.vault_ids,
        resources: schedule.resources,
        metadata: { schedule: trigger },
      },
    });
  }
}

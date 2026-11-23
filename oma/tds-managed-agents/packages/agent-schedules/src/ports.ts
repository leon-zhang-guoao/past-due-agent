import type { AgentSchedule } from "./types";

export interface AgentScheduleRepo {
  get(input: { tenantId: string; scheduleId: string }): Promise<AgentSchedule | null>;
  list(input: { tenantId: string; includeArchived?: boolean }): Promise<AgentSchedule[]>;
  listDue(input: { nowMs: number; limit: number }): Promise<AgentSchedule[]>;
  create(schedule: AgentSchedule): Promise<AgentSchedule>;
  update(schedule: AgentSchedule): Promise<AgentSchedule>;

  /** Atomically claims a due schedule. Returns false when another worker won. */
  claim(input: {
    tenantId: string;
    scheduleId: string;
    workerId: string;
    nowMs: number;
    leaseUntilMs: number;
  }): Promise<boolean>;
}

export interface ScheduleSessionCreator<Session = unknown> {
  create(input: {
    session: import("./types").ScheduleSessionInput;
    actor: import("./types").ScheduleActor;
  }): Promise<Session>;
}

export interface ScheduleClock {
  nowMs(): number;
}

export interface ScheduleOccurrenceCalculator {
  next(input: { schedule: AgentSchedule; afterMs: number }): number;
}

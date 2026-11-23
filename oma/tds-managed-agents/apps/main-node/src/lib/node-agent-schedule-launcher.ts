import type { AgentService } from "@open-managed-agents/agents-store";
import { toEnvironmentConfig, type EnvironmentService } from "@open-managed-agents/environments-store";
import type { SessionRouter } from "@open-managed-agents/session-runtime";
import type { LocalRuntimeSessionBridge } from "./local-runtime-session-bridge.js";
import type { SessionService } from "@open-managed-agents/sessions-store";
import type { NewResourceInput } from "@open-managed-agents/sessions-store";
import type { AgentConfig, UserMessageEvent } from "@open-managed-agents/shared";
import type { ScheduleSessionCreator } from "@open-managed-agents/agent-schedules";
import { nanoid } from "nanoid";

/** Node-specific bridge from an AgentSchedule to the normal session lifecycle.
 * It deliberately uses SessionRouter.appendEvent so scheduled sessions enter
 * the same execution queue and event log as an HTTP-created session. */
export class NodeAgentScheduleLauncher implements ScheduleSessionCreator<{ id: string }> {
  constructor(private readonly deps: {
    agents: AgentService;
    environments: EnvironmentService;
    sessions: SessionService;
    router: SessionRouter;
    localRuntime: Pick<LocalRuntimeSessionBridge, "initLocalRuntimeSession" | "appendLocalRuntimeEvent">;
    validateSessionFileSet?: (input: { tenantId: string; fileIds: string[] }) => Promise<string | null>;
    onScheduleSessionCreated?: (input: { id: string; tenantId: string; scheduleId: string; sessionId: string; trigger: "manual" | "cron" }) => Promise<void>;
  }) {}

  async create(input: Parameters<ScheduleSessionCreator<{ id: string }> ["create"]>[0]): Promise<{ id: string }> {
    const fileIds = [...new Set(((input.session.resources ?? []) as NewResourceInput[])
      .filter((resource) => resource.type === "file" && typeof resource.file_id === "string")
      .map((resource) => resource.file_id as string))];
    if (fileIds.length && this.deps.validateSessionFileSet) {
      const limitError = await this.deps.validateSessionFileSet({ tenantId: input.session.tenantId, fileIds });
      if (limitError) throw new Error(limitError);
    }
    const agent = await this.resolveAgent(
      input.session.tenantId,
      input.session.agentId,
      input.session.agentVersion,
    );
    const title = `${agent.name} · ${input.session.metadata.schedule?.type === "manual" ? "manual run" : "scheduled run"}`;
    if (agent.runtime_binding) {
      const { tenant_id: _tenantId, ...agentSnapshot } = agent;
      const created = await this.deps.sessions.create({
        tenantId: input.session.tenantId,
        agentId: input.session.agentId,
        environmentId: "env-local-runtime",
        title,
        agentSnapshot: agentSnapshot as AgentConfig,
        metadata: input.session.metadata,
        vaultIds: input.session.vaultIds,
        resources: input.session.resources as NewResourceInput[],
        createdBy: input.actor,
      });
      await this.deps.localRuntime.initLocalRuntimeSession({
        tenantId: input.session.tenantId,
        sessionId: created.session.id,
        agentId: input.session.agentId,
        agentSnapshot: agentSnapshot as AgentConfig,
      });
      const result = await this.deps.localRuntime.appendLocalRuntimeEvent({
        tenantId: input.session.tenantId,
        sessionId: created.session.id,
        agentId: input.session.agentId,
        agentSnapshot: agentSnapshot as AgentConfig,
        event: { type: "user.message", content: [{ type: "text", text: input.session.initialMessage }] } as UserMessageEvent,
      });
      if (result.status >= 400) {
        await this.deps.sessions.delete({ tenantId: input.session.tenantId, sessionId: created.session.id }).catch(() => undefined);
        throw new Error(`Scheduled session initial message was rejected: ${result.body}`);
      }
      await this.recordScheduledRun(input, created.session.id);
      return { id: created.session.id };
    }
    const environment = await this.deps.environments.get({
      tenantId: input.session.tenantId,
      environmentId: input.session.environmentId,
    });
    if (!environment || environment.status !== "ready") {
      throw new Error("Scheduled run environment is not ready");
    }
    const { tenant_id: _tenantId, ...agentSnapshot } = agent;
    const environmentSnapshot = toEnvironmentConfig(environment);
    const created = await this.deps.sessions.create({
      tenantId: input.session.tenantId,
      agentId: input.session.agentId,
      environmentId: input.session.environmentId,
      title,
      agentSnapshot: agentSnapshot as AgentConfig,
      environmentSnapshot,
      metadata: input.session.metadata,
      vaultIds: input.session.vaultIds,
      resources: input.session.resources as NewResourceInput[],
      createdBy: input.actor,
    });

    await this.deps.router.init(created.session.id, {
      tenantId: input.session.tenantId,
      agentId: input.session.agentId,
      environmentId: input.session.environmentId,
      title,
      agentSnapshot: agentSnapshot as AgentConfig,
      environmentSnapshot,
    });
    const result = await this.deps.router.appendEvent(created.session.id, {
      type: "user.message",
      content: [{ type: "text", text: input.session.initialMessage }],
    } as UserMessageEvent);
    if (result.status >= 400) {
      await this.deps.sessions.delete({
        tenantId: input.session.tenantId,
        sessionId: created.session.id,
      }).catch(() => undefined);
      throw new Error(`Scheduled session initial message was rejected: ${result.body}`);
    }
    await this.recordScheduledRun(input, created.session.id);
    return { id: created.session.id };
  }

  private async recordScheduledRun(input: Parameters<ScheduleSessionCreator<{ id: string }>["create"]>[0], sessionId: string): Promise<void> {
    const trigger = input.session.metadata.schedule;
    if (!this.deps.onScheduleSessionCreated || !trigger || (trigger.type !== "manual" && trigger.type !== "cron")) return;
    await this.deps.onScheduleSessionCreated({ id: `schrun_${nanoid(16)}`, tenantId: input.session.tenantId, scheduleId: trigger.schedule_id, sessionId, trigger: trigger.type });
  }

  private async resolveAgent(tenantId: string, agentId: string, version: number) {
    const current = await this.deps.agents.get({ tenantId, agentId });
    if (!current) throw new Error("Scheduled run agent was not found");
    if (current.version === version) return current;
    const historical = await this.deps.agents.getVersion({ tenantId, agentId, version });
    if (!historical) throw new Error("Scheduled run agent version was not found");
    return { ...historical.snapshot, tenant_id: tenantId };
  }
}

import { Cron } from "croner";
import { Hono } from "hono";
import { nanoid } from "nanoid";
import type {
  AgentSchedule,
  AgentScheduleRepo,
  AgentScheduleService,
  AgentScheduleResource,
  ScheduleActor,
} from "@open-managed-agents/agent-schedules";
import type { ScheduleNotificationRule, ScheduleNotifyOn } from "../lib/notification-settings-store.js";

interface Vars {
  Variables: {
    tenant_id: string;
    auth_actor?: ScheduleActor;
  };
}

export interface NodeAgentScheduleRoutesDeps {
  repo: AgentScheduleRepo;
  service: AgentScheduleService<{ id: string }>;
  validateTarget(input: { tenantId: string; agentId: string; agentVersion: number; environmentId: string; allowUnpinnedSkills?: boolean }): Promise<string | null>;
  authorize?(input: { tenantId: string; actor?: ScheduleActor; agentId?: string; write: boolean }): Promise<boolean>;
  isAdmin?(input: { tenantId: string; actor?: ScheduleActor }): Promise<boolean>;
  validateBindings?(input: { tenantId: string; actor?: ScheduleActor; vaultIds: string[]; resources: AgentScheduleResource[] }): Promise<{ status: 403 | 422; message: string } | null>;
  notificationRules?: {
    getScheduleRule(tenantId: string, scheduleId: string): Promise<ScheduleNotificationRule | null>;
    listSmtp(tenantId: string): Promise<Array<{ id: string; name: string; from_address: string; status: string }>>;
    listEndpoints(tenantId: string): Promise<Array<{ id: string; name: string; channel: "slack" | "teams"; status: string }>>;
    saveScheduleRule(input: { tenantId: string; scheduleId: string; notifyOn: ScheduleNotifyOn; smtpConfigId: string | null; emailRecipients: string[]; endpointIds: string[] }): Promise<ScheduleNotificationRule>;
    deleteScheduleRule(tenantId: string, scheduleId: string): Promise<void>;
    listScheduleDeliveries(tenantId: string, scheduleId: string): Promise<Array<{
      session_id: string; destination_id: string; destination_type: string; state: string;
      attempts: number; last_error: string | null; created_at: string; updated_at: string;
    }> >;
    deleteScheduleRunHistory?(tenantId: string, scheduleId: string): Promise<number>;
    listScheduleRunHistory(tenantId: string, scheduleId: string): Promise<Array<{
      id: string; session_id: string; trigger: "manual" | "cron"; created_at: string;
      session_title: string | null; session_status: string | null; outcome: "success" | "failure" | null;
      deliveries: Array<{ destination_id: string; destination_type: string; state: string; attempts: number; last_error: string | null; updated_at: string }>;
    }>>;
  };
}

export function buildNodeAgentScheduleRoutes(deps: NodeAgentScheduleRoutesDeps) {
  const app = new Hono<Vars>();
  const now = () => new Date().toISOString();
  const requireAccess = async (c: import("hono").Context<Vars>, agentId?: string) => {
    if (!deps.authorize) return null;
    if (await deps.authorize({ tenantId: c.var.tenant_id, actor: c.var.auth_actor, agentId, write: true })) return null;
    return c.json({ error: "You can manage schedules only for agents you own. Ask a workspace admin or owner to manage schedules for other agents." }, 403);
  };

  app.get("/notification-options", async (c) => {
    if (!deps.notificationRules) return c.json({ data: { smtp: [], endpoints: [] } });
    const admin = !!deps.isAdmin && await deps.isAdmin({ tenantId: c.var.tenant_id, actor: c.var.auth_actor });
    const [smtp, endpoints] = await Promise.all([
      deps.notificationRules.listSmtp(c.var.tenant_id),
      deps.notificationRules.listEndpoints(c.var.tenant_id),
    ]);
    return c.json({ data: {
      smtp: smtp.filter((item) => item.status === "active").map(({ id, name, from_address }) => ({ id, name, from_address })),
      endpoints: endpoints.filter((item) => item.status === "active" && (admin || item.channel === "teams")).map(({ id, name, channel }) => ({ id, name, channel })),
    } });
  });

  app.post("/", async (c) => {
    const body = await c.req.json<{
      name?: string; agent_id?: string; agent_version?: number; environment_id?: string;
      initial_message?: string; vault_ids?: unknown; resources?: unknown; cron?: { expression?: string; timezone?: string };
      notification?: { notify_on?: unknown; smtp_config_id?: unknown; email_recipients?: unknown; endpoint_ids?: unknown; include_pdf?: unknown } | null;
    }>();
    if (!body.name || !body.agent_id || typeof body.agent_version !== "number" || !Number.isInteger(body.agent_version) || !body.initial_message) {
      return c.json({ error: "name, agent_id, agent_version, and initial_message are required" }, 400);
    }
    const denied = await requireAccess(c, body.agent_id); if (denied) return denied;
    const expression = body.cron?.expression;
    const timezone = body.cron?.timezone;
    if (!expression || !timezone) return c.json({ error: "cron.expression and cron.timezone are required" }, 400);
    const vaultIds = parseVaultIds(body.vault_ids);
    if (!vaultIds) return c.json({ error: "vault_ids must be an array of unique strings" }, 400);
    const resources = parseResources(body.resources);
    if (!resources) return c.json({ error: "resources must contain only file or memory_store references" }, 400);
    const bindingError = await deps.validateBindings?.({ tenantId: c.var.tenant_id, actor: c.var.auth_actor, vaultIds, resources });
    if (bindingError) return c.json({ error: bindingError.message }, bindingError.status);
    const next = nextRun(expression, timezone, Date.now());
    if (!next) return c.json({ error: "cron expression has no upcoming occurrence" }, 422);
    const targetError = await deps.validateTarget({
      tenantId: c.var.tenant_id, agentId: body.agent_id, agentVersion: body.agent_version,
      environmentId: body.environment_id ?? "env-local-runtime",
    });
    if (targetError) return c.json({ error: targetError }, 422);
    const notification = parseNotification(body.notification);
    if (body.notification !== undefined && body.notification !== null && !notification) return c.json({ error: "Invalid notification settings" }, 400);
    const notificationError = await validateMemberNotification(c.var.auth_actor, notification, deps.notificationRules, c.var.tenant_id, deps.isAdmin);
    if (notificationError) return c.json({ error: notificationError }, 403);
    const timestamp = now();
    const schedule: AgentSchedule = {
      id: `sch_${nanoid(16)}`,
      tenant_id: c.var.tenant_id,
      name: body.name,
      agent_id: body.agent_id,
      agent_version: body.agent_version,
      environment_id: body.environment_id ?? "env-local-runtime",
      initial_message: body.initial_message,
      vault_ids: vaultIds,
      resources,
      cron_expression: expression,
      timezone,
      status: "active",
      history_retention_days: null,
      next_run_at: next.toISOString(),
      last_run_at: null,
      lease_owner: null,
      lease_until: null,
      created_at: timestamp,
      updated_at: timestamp,
      archived_at: null,
    };
    const created = await deps.repo.create(schedule);
    if (body.notification === null && deps.notificationRules) await deps.notificationRules.deleteScheduleRule(c.var.tenant_id, created.id);
    const rule = notification && deps.notificationRules
      ? await deps.notificationRules.saveScheduleRule({ tenantId: c.var.tenant_id, scheduleId: created.id, ...notification })
      : null;
    return c.json(rule ? { ...created, notification: rule } : created, 201);
  });

  app.get("/", async (c) => {
    const all = await deps.repo.list({ tenantId: c.var.tenant_id, includeArchived: c.req.query("include_archived") === "true" });
    const schedules: AgentSchedule[] = [];
    for (const schedule of all) {
      if (!deps.authorize || await deps.authorize({ tenantId: c.var.tenant_id, actor: c.var.auth_actor, agentId: schedule.agent_id, write: true })) schedules.push(schedule);
    }
    const data = deps.notificationRules
      ? await Promise.all(schedules.map(async (schedule) => ({ ...schedule, notification: await deps.notificationRules!.getScheduleRule(c.var.tenant_id, schedule.id) })))
      : schedules;
    return c.json({ data });
  });

  app.get("/:id/deliveries", async (c) => {
    const schedule = await deps.repo.get({ tenantId: c.var.tenant_id, scheduleId: c.req.param("id") });
    if (!schedule) return c.json({ error: "Agent schedule not found" }, 404);
    const denied = await requireAccess(c, schedule.agent_id); if (denied) return denied;
    if (!deps.notificationRules) return c.json({ data: [] });
    return c.json({ data: await deps.notificationRules.listScheduleDeliveries(c.var.tenant_id, schedule.id) });
  });

  app.post("/:id/history-retention", async (c) => {
    const schedule = await deps.repo.get({ tenantId: c.var.tenant_id, scheduleId: c.req.param("id") });
    if (!schedule) return c.json({ error: "Agent schedule not found" }, 404);
    const denied = await requireAccess(c, schedule.agent_id); if (denied) return denied;
    const body = await c.req.json<{ days?: unknown }>();
    if (body.days !== null && body.days !== 3 && body.days !== 7) return c.json({ error: "days must be null, 3, or 7" }, 400);
    const updated = await deps.repo.update({ ...schedule, history_retention_days: body.days, updated_at: now() });
    return c.json(updated);
  });

  app.delete("/:id/runs", async (c) => {
    const schedule = await deps.repo.get({ tenantId: c.var.tenant_id, scheduleId: c.req.param("id") });
    if (!schedule) return c.json({ error: "Agent schedule not found" }, 404);
    const denied = await requireAccess(c, schedule.agent_id); if (denied) return denied;
    if (!deps.notificationRules?.deleteScheduleRunHistory) return c.json({ error: "Run history cleanup is unavailable" }, 501);
    const deleted = await deps.notificationRules.deleteScheduleRunHistory(c.var.tenant_id, schedule.id);
    return c.json({ deleted });
  });

  app.get("/:id/runs", async (c) => {
    const schedule = await deps.repo.get({ tenantId: c.var.tenant_id, scheduleId: c.req.param("id") });
    if (!schedule) return c.json({ error: "Agent schedule not found" }, 404);
    const denied = await requireAccess(c, schedule.agent_id); if (denied) return denied;
    if (!deps.notificationRules) return c.json({ data: [] });
    return c.json({ data: await deps.notificationRules.listScheduleRunHistory(c.var.tenant_id, schedule.id) });
  });

  app.get("/:id", async (c) => {
    const schedule = await deps.repo.get({ tenantId: c.var.tenant_id, scheduleId: c.req.param("id") });
    if (!schedule) return c.json({ error: "Agent schedule not found" }, 404);
    const denied = await requireAccess(c, schedule.agent_id); if (denied) return denied;
    const notification = deps.notificationRules ? await deps.notificationRules.getScheduleRule(c.var.tenant_id, schedule.id) : null;
    return c.json(notification ? { ...schedule, notification } : schedule);
  });

  app.put("/:id", async (c) => {
    const existing = await deps.repo.get({ tenantId: c.var.tenant_id, scheduleId: c.req.param("id") });
    if (!existing) return c.json({ error: "Agent schedule not found" }, 404);
    const denied = await requireAccess(c, existing.agent_id); if (denied) return denied;
    if (existing.status === "archived") return c.json({ error: "Archived schedules cannot be edited" }, 409);
    const body = await c.req.json<{
      name?: string; agent_id?: string; agent_version?: number; environment_id?: string;
      initial_message?: string; vault_ids?: unknown; resources?: unknown; cron?: { expression?: string; timezone?: string };
      notification?: { notify_on?: unknown; smtp_config_id?: unknown; email_recipients?: unknown; endpoint_ids?: unknown; include_pdf?: unknown } | null;
    }>();
    if (!body.name || !body.agent_id || typeof body.agent_version !== "number" || !Number.isInteger(body.agent_version) || !body.initial_message) {
      return c.json({ error: "name, agent_id, agent_version, and initial_message are required" }, 400);
    }
    const targetDenied = await requireAccess(c, body.agent_id); if (targetDenied) return targetDenied;
    const expression = body.cron?.expression;
    const timezone = body.cron?.timezone;
    if (!expression || !timezone) return c.json({ error: "cron.expression and cron.timezone are required" }, 400);
    const vaultIds = parseVaultIds(body.vault_ids);
    const resources = parseResources(body.resources);
    const notification = parseNotification(body.notification);
    if (!vaultIds || !resources || (body.notification !== undefined && body.notification !== null && !notification)) {
      return c.json({ error: "Invalid schedule resources or notification settings" }, 400);
    }
    const bindingError = await deps.validateBindings?.({ tenantId: c.var.tenant_id, actor: c.var.auth_actor, vaultIds, resources });
    if (bindingError) return c.json({ error: bindingError.message }, bindingError.status);
    const notificationError = await validateMemberNotification(c.var.auth_actor, notification, deps.notificationRules, c.var.tenant_id, deps.isAdmin);
    if (notificationError) return c.json({ error: notificationError }, 403);
    const targetError = await deps.validateTarget({
      tenantId: c.var.tenant_id, agentId: body.agent_id, agentVersion: body.agent_version,
      environmentId: body.environment_id ?? "env-local-runtime",
      // An existing schedule may update its run settings without republishing
      // the same legacy Agent version. Runs still enforce fixed Skill bindings.
      allowUnpinnedSkills: existing.agent_id === body.agent_id && existing.agent_version === body.agent_version,
    });
    if (targetError) return c.json({ error: targetError }, 422);
    const next = nextRun(expression, timezone, Date.now());
    if (!next) return c.json({ error: "cron expression has no upcoming occurrence" }, 422);
    const updated = await deps.repo.update({
      ...existing,
      name: body.name,
      agent_id: body.agent_id,
      agent_version: body.agent_version,
      environment_id: body.environment_id ?? "env-local-runtime",
      initial_message: body.initial_message,
      vault_ids: vaultIds,
      resources,
      cron_expression: expression,
      timezone,
      next_run_at: existing.status === "active" ? next.toISOString() : existing.next_run_at,
      updated_at: now(),
    });
    if (body.notification === null && deps.notificationRules) await deps.notificationRules.deleteScheduleRule(c.var.tenant_id, updated.id);
    const rule = notification && deps.notificationRules
      ? await deps.notificationRules.saveScheduleRule({ tenantId: c.var.tenant_id, scheduleId: updated.id, ...notification })
      : deps.notificationRules ? await deps.notificationRules.getScheduleRule(c.var.tenant_id, updated.id) : null;
    return c.json(rule ? { ...updated, notification: rule } : updated);
  });

  app.post("/:id/run", async (c) => {
    const schedule = await deps.repo.get({ tenantId: c.var.tenant_id, scheduleId: c.req.param("id") });
    if (!schedule) return c.json({ error: "Agent schedule not found" }, 404);
    const denied = await requireAccess(c, schedule.agent_id); if (denied) return denied;
    if (!c.var.auth_actor) return c.json({ error: "Authentication is required" }, 401);
    try {
      const session = await deps.service.runNow({ tenantId: c.var.tenant_id, scheduleId: c.req.param("id"), actor: c.var.auth_actor });
      return c.json({ type: "session", id: session.id, schedule_id: c.req.param("id"), trigger: "manual" }, 201);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("This Agent version has unpinned skills")) {
        return c.json({ error: "This schedule uses an Agent version with unpinned Skills. Publish a version with concrete Skill versions, then edit the schedule to select that Agent version before running it." }, 409);
      }
      return c.json({ error: message }, /not found/i.test(message) ? 404 : 409);
    }
  });

  for (const [action, status] of [["pause", "paused"], ["resume", "active"], ["archive", "archived"]] as const) {
    app.post(`/:id/${action}`, async (c) => {
      const schedule = await deps.repo.get({ tenantId: c.var.tenant_id, scheduleId: c.req.param("id") });
      if (!schedule) return c.json({ error: "Agent schedule not found" }, 404);
      const denied = await requireAccess(c, schedule.agent_id); if (denied) return denied;
      const updatedAt = now();
      // Resuming starts at the next cron occurrence after now. A paused
      // schedule may have no next run, or still point to a missed occurrence.
      const next = action === "resume"
        ? nextRun(schedule.cron_expression, schedule.timezone, Date.parse(updatedAt))
        : null;
      if (action === "resume" && !next) return c.json({ error: "cron expression has no upcoming occurrence" }, 422);
      const updated = await deps.repo.update({
        ...schedule,
        status,
        next_run_at: action === "resume" ? next!.toISOString() : status === "archived" ? null : schedule.next_run_at,
        archived_at: status === "archived" ? updatedAt : schedule.archived_at,
        updated_at: updatedAt,
      });
      return c.json(updated);
    });
  }

  return app;
}

function parseVaultIds(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !id)) return null;
  const ids = [...new Set(value)];
  return ids.length === value.length ? ids : null;
}

function parseResources(value: unknown): AgentScheduleResource[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) return null;
  const parsed: AgentScheduleResource[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const resource = item as Record<string, unknown>;
    const mount_path = typeof resource.mount_path === "string" ? resource.mount_path : undefined;
    const instructions = typeof resource.instructions === "string" ? resource.instructions.slice(0, 4096) : undefined;
    if (resource.type === "file" && typeof resource.file_id === "string" && resource.file_id) parsed.push({ type: "file", file_id: resource.file_id, ...(mount_path ? { mount_path } : {}) });
    else if (resource.type === "memory_store" && typeof resource.memory_store_id === "string" && resource.memory_store_id && (resource.access === undefined || resource.access === "read_write" || resource.access === "read_only")) parsed.push({ type: "memory_store", memory_store_id: resource.memory_store_id, ...(mount_path ? { mount_path } : {}), ...(resource.access ? { access: resource.access } : {}), ...(instructions ? { instructions } : {}) });
    else return null;
  }
  return parsed;
}

function parseNotification(value: unknown): {
  notifyOn: ScheduleNotifyOn; smtpConfigId: string | null; emailRecipients: string[]; endpointIds: string[]; includePdf: boolean;
} | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const notifyOn = input.notify_on;
  if (notifyOn !== "always" && notifyOn !== "success" && notifyOn !== "failure") return null;
  const emails = input.email_recipients ?? [];
  const endpoints = input.endpoint_ids ?? [];
  if (!Array.isArray(emails) || emails.some((x) => typeof x !== "string" || !x.includes("@")) ||
      !Array.isArray(endpoints) || endpoints.some((x) => typeof x !== "string" || !x)) return null;
  const smtpConfigId = input.smtp_config_id;
  if (input.include_pdf !== undefined && typeof input.include_pdf !== "boolean") return null;
  if (smtpConfigId !== undefined && smtpConfigId !== null && (typeof smtpConfigId !== "string" || !smtpConfigId)) return null;
  return { notifyOn, smtpConfigId: smtpConfigId as string | null ?? null, emailRecipients: [...new Set(emails)], endpointIds: [...new Set(endpoints)], includePdf: input.include_pdf === true };
}

async function validateMemberNotification(
  actor: ScheduleActor | undefined,
  notification: ReturnType<typeof parseNotification>,
  rules: NodeAgentScheduleRoutesDeps["notificationRules"],
  tenantId: string,
  isAdmin?: NodeAgentScheduleRoutesDeps["isAdmin"],
): Promise<string | null> {
  if (!notification) return null;
  const admin = !!isAdmin && await isAdmin({ tenantId, actor });
  if (!rules) return "Notification delivery is not configured. Ask a workspace admin or owner to configure it.";
  const [smtp, endpoints] = await Promise.all([rules.listSmtp(tenantId), rules.listEndpoints(tenantId)]);
  if (notification.smtpConfigId && !smtp.some((item) => item.id === notification.smtpConfigId && item.status === "active")) {
    return "The selected email transport is unavailable. Ask a workspace admin or owner to configure it.";
  }
  if (!notification.smtpConfigId && notification.emailRecipients.length) return "Email recipients require a configured email transport.";
  const selectedEndpoints = notification.endpointIds.map((id) => endpoints.find((item) => item.id === id && item.status === "active"));
  if (selectedEndpoints.some((endpoint) => !endpoint)) return "A selected notification channel is unavailable. Ask a workspace admin or owner to configure it.";
  if (!admin) {
    if (actor?.type !== "user") return "Only a signed-in user can configure schedule notifications.";
    if (notification.smtpConfigId && (!actor.email || notification.emailRecipients.length !== 1 || notification.emailRecipients[0].trim().toLocaleLowerCase() !== actor.email.trim().toLocaleLowerCase())) {
      return "Members can send schedule email only to their own account email. Ask a workspace admin or owner to configure delivery to other recipients.";
    }
    if (selectedEndpoints.some((endpoint) => endpoint?.channel !== "teams")) {
      return "Members can use Teams notifications only. Ask a workspace admin or owner to configure Slack notifications.";
    }
  }
  return null;
}

export function nextRun(expression: string, timezone: string, afterMs: number): Date | null {
  try {
    return new Cron(expression, { timezone }).nextRun(new Date(afterMs));
  } catch {
    return null;
  }
}

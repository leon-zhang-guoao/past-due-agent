import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Activity, Bell, Bot, CalendarClock, Clock3, ExternalLink, Pencil, Server, Sparkles, Upload } from "lucide-react";
import { Modal } from "../../components/Modal";
import { Button } from "@/components/ui/button";
import { useApi } from "../../lib/api";
import { useApiQuery } from "../../lib/useApiQuery";
import { useWorkspaceRole } from "../../hooks/useWorkspaceRole";

type Schedule = {
  id: string;
  name: string;
  agent_id: string;
  agent_version: number;
  environment_id: string;
  initial_message: string;
  cron_expression: string;
  timezone: string;
  status: "active" | "paused" | "archived";
  history_retention_days?: 3 | 7 | null;
  next_run_at: string | null;
  last_run_at: string | null;
  vault_ids?: string[];
  resources?: Array<{ type: "file"; file_id: string; mount_path?: string } | { type: "memory_store"; memory_store_id: string; mount_path?: string; access?: "read_write" | "read_only"; instructions?: string }>;
  notification?: { notify_on: "always" | "success" | "failure"; smtp_config_id: string | null; email_recipients: string[]; endpoint_ids: string[]; include_pdf?: boolean } | null;
};

type Environment = {
  id: string;
  name: string;
  status?: string;
};

type Vault = { id: string; name: string };
type FilePick = { id: string; filename: string; scope_id?: string };
type MemoryStorePick = { id: string; name: string };
type SmtpConfig = { id: string; name: string; from_address: string };
type NotificationEndpoint = { id: string; name: string; channel: "slack" | "teams" };
type NotificationOptions = { data: { smtp: SmtpConfig[]; endpoints: NotificationEndpoint[] } };
type MeResponse = { user: { id: string; email: string; name: string | null } | null };
type ScheduleRun = {
  id: string; session_id: string; trigger: "manual" | "cron"; created_at: string;
  session_title: string | null; session_status: string | null; outcome: "success" | "failure" | null;
  deliveries: Array<{ destination_id: string; destination_type: string; state: string; attempts: number; last_error: string | null; updated_at: string }>;
};

type AgentVersion = { version: number; skills?: unknown[] };

function hasFloatingSkills(skills: unknown[] | undefined): boolean {
  return skills?.some((skill) => typeof skill !== "object" || skill === null || !("version" in skill)
    || typeof skill.version !== "string" || !skill.version || skill.version === "latest") ?? false;
}

type ScheduleForm = {
  name: string;
  agentVersion: string;
  environmentId: string;
  initialMessage: string;
  cronExpression: string;
  timezone: string;
  vaultIds: string[];
  fileIds: string[];
  memoryStoreIds: string[];
  notifyOn: "" | "always" | "success" | "failure";
  smtpConfigId: string;
  emailRecipients: string;
  includePdf: boolean;
  endpointIds: string[];
};

type Cadence = "weekdays" | "daily" | "weekly" | "custom";

function defaultForm(agent: { name: string; version: number }): ScheduleForm {
  return {
    name: `${agent.name} schedule`,
    agentVersion: String(agent.version),
    environmentId: "",
    initialMessage: "",
    cronExpression: "0 9 * * 1-5",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    vaultIds: [],
    fileIds: [],
    memoryStoreIds: [],
    notifyOn: "",
    smtpConfigId: "",
    emailRecipients: "",
    includePdf: false,
    endpointIds: [],
  };
}

function formForSchedule(agent: { name: string; version: number }, schedule: Schedule): ScheduleForm {
  const base = defaultForm(agent);
  const files = (schedule.resources ?? []).filter((resource): resource is { type: "file"; file_id: string } => resource.type === "file");
  const stores = (schedule.resources ?? []).filter((resource): resource is { type: "memory_store"; memory_store_id: string } => resource.type === "memory_store");
  return {
    ...base,
    name: schedule.name,
    agentVersion: String(schedule.agent_version),
    environmentId: schedule.environment_id,
    initialMessage: schedule.initial_message,
    cronExpression: schedule.cron_expression,
    timezone: schedule.timezone,
    vaultIds: schedule.vault_ids ?? [],
    fileIds: files.map((resource) => resource.file_id),
    memoryStoreIds: stores.map((resource) => resource.memory_store_id),
    notifyOn: schedule.notification?.notify_on ?? "",
    smtpConfigId: schedule.notification?.smtp_config_id ?? "",
    emailRecipients: schedule.notification?.email_recipients.join(", ") ?? "",
    includePdf: schedule.notification?.include_pdf ?? false,
    endpointIds: schedule.notification?.endpoint_ids ?? [],
  };
}

function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "—";
}

function cronFor(cadence: Exclude<Cadence, "custom">, time: string, weekday: string): string {
  const [hours = "9", minutes = "0"] = time.split(":");
  const prefix = `${Number(minutes)} ${Number(hours)} * *`;
  if (cadence === "daily") return `${prefix} *`;
  if (cadence === "weekly") return `${prefix} ${weekday}`;
  return `${prefix} 1-5`;
}

export function AgentSchedulesSection({
  agent,
  versions,
}: {
  agent: { id: string; name: string; version: number; skills?: unknown[]; archived_at?: string; _oma?: { runtime_binding?: { runtime_id: string; acp_agent_id: string } } };
  versions: AgentVersion[];
}) {
  const { api } = useApi();
  const { canManage: isAdmin } = useWorkspaceRole();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<Schedule | null>(null);
  const [form, setForm] = useState<ScheduleForm>(() => defaultForm(agent));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [cadence, setCadence] = useState<Cadence>("weekdays");
  const [atTime, setAtTime] = useState("09:00");
  const [weekday, setWeekday] = useState("1");
  const [runningId, setRunningId] = useState<string | null>(null);
  const [monitorSchedule, setMonitorSchedule] = useState<Schedule | null>(null);
  const [changingId, setChangingId] = useState<string | null>(null);
  const [statusError, setStatusError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [historyBusy, setHistoryBusy] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const workspaceFileInput = useRef<HTMLInputElement>(null);
  const { data: schedulesResult, isLoading } = useApiQuery<{ data: Schedule[] }>(
    "/v1/agent-schedules",
  );
  const { data: environmentsResult } = useApiQuery<{ data: Environment[] }>(
    "/v1/environments",
    { limit: "200" },
    { enabled: open },
  );
  const { data: vaultsResult } = useApiQuery<{ data: Vault[] }>("/v1/vaults", { limit: "200", session_attachable: "true" }, { enabled: open });
  const { data: filesResult } = useApiQuery<{ data: FilePick[] }>("/v1/files", { limit: "200", scope: "workspace" }, { enabled: open });
  const { data: runtimesResult } = useApiQuery<{ runtimes: Array<{ id: string; hostname: string; status: string }> }>("/v1/runtimes", undefined, { enabled: open && isAdmin });
  const { data: memoryStoresResult } = useApiQuery<{ data: MemoryStorePick[] }>("/v1/memory_stores", { limit: "200" }, { enabled: open });
  const { data: notificationOptions } = useApiQuery<NotificationOptions>("/v1/agent-schedules/notification-options", undefined, { enabled: open });
  const { data: me } = useApiQuery<MeResponse>("/v1/me", undefined, { enabled: open });
  const { data: runHistoryResult, isLoading: isLoadingRunHistory } = useApiQuery<{ data: ScheduleRun[] }>(
    monitorSchedule ? `/v1/agent-schedules/${monitorSchedule.id}/runs` : null,
  );

  const schedules = useMemo(
    () => (schedulesResult?.data ?? []).filter((schedule) => schedule.agent_id === agent.id),
    [agent.id, schedulesResult],
  );
  const environments = environmentsResult?.data ?? [];
  const vaults = vaultsResult?.data ?? [];
  const files = filesResult?.data ?? [];
  const runtimeBinding = agent._oma?.runtime_binding;
  const isLocalRuntime = !!runtimeBinding;
  const runtime = runtimesResult?.runtimes.find((candidate) => candidate.id === runtimeBinding?.runtime_id);
  const runtimeLabel = runtimeBinding
    ? `${runtime?.hostname ?? runtimeBinding.runtime_id} · ${runtimeBinding.acp_agent_id}${runtime ? ` (${runtime.status})` : ""}`
    : "";
  const memoryStores = memoryStoresResult?.data ?? [];
  const smtpConfigs = notificationOptions?.data.smtp ?? [];
  const notificationEndpoints = notificationOptions?.data.endpoints ?? [];
  const ownEmail = me?.user?.email ?? "";
  const versionOptions = useMemo(
    () => [...new Set([agent.version, ...versions.map((version) => version.version)])].sort((a, b) => b - a),
    [agent.version, versions],
  );
  const selectedAgentVersion = Number(form.agentVersion);
  const selectedVersionSkills = versions.find((version) => version.version === selectedAgentVersion)?.skills
    ?? (selectedAgentVersion === agent.version ? agent.skills : undefined);
  const hasUnpinnedSkills = hasFloatingSkills(selectedVersionSkills);
  const retainingLegacyVersion = !!editingSchedule && editingSchedule.agent_id === agent.id
    && editingSchedule.agent_version === selectedAgentVersion;
  const nextPinnedVersion = hasUnpinnedSkills ? versionOptions.find((version) => {
    if (version <= selectedAgentVersion) return false;
    const skills = versions.find((item) => item.version === version)?.skills ?? (version === agent.version ? agent.skills : undefined);
    return skills !== undefined && !hasFloatingSkills(skills);
  }) : undefined;

  function close() {
    if (saving) return;
    setOpen(false);
    setEditingSchedule(null);
    setForm(defaultForm(agent));
    setCadence("weekdays");
    setAtTime("09:00");
    setWeekday("1");
    setError("");
  }

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["/v1/agent-schedules"] });
  }

  async function setHistoryRetention(days: "off" | "3" | "7") {
    if (!monitorSchedule) return;
    setHistoryBusy(true);
    setHistoryError("");
    try {
      await api(`/v1/agent-schedules/${monitorSchedule.id}/history-retention`, {
        method: "POST", body: JSON.stringify({ days: days === "off" ? null : Number(days) }),
      });
      await refresh();
      setMonitorSchedule((current) => current ? { ...current, history_retention_days: days === "off" ? null : Number(days) as 3 | 7 } : current);
    } catch (cause) {
      setHistoryError(cause instanceof Error ? cause.message : "Could not update run history retention.");
    } finally { setHistoryBusy(false); }
  }

  async function clearRunHistory() {
    if (!monitorSchedule || !confirm(`Clear run history for “${monitorSchedule.name}”? Sessions will remain available.`)) return;
    setHistoryBusy(true);
    setHistoryError("");
    try {
      await api(`/v1/agent-schedules/${monitorSchedule.id}/runs`, { method: "DELETE" });
      await queryClient.invalidateQueries({ queryKey: [`/v1/agent-schedules/${monitorSchedule.id}/runs`] });
    } catch (cause) {
      setHistoryError(cause instanceof Error ? cause.message : "Could not clear run history.");
    } finally { setHistoryBusy(false); }
  }

  async function create() {
    if (!form.name.trim() || (!isLocalRuntime && !form.environmentId) || !form.initialMessage.trim() || !form.cronExpression.trim() || !form.timezone.trim()) {
      setError(isLocalRuntime ? "Name, initial message, cron expression, and time zone are required." : "Name, environment, initial message, cron expression, and time zone are required.");
      return;
    }
    try {
      setSaving(true);
      setError("");
      const notification = editingSchedule && !isAdmin ? undefined : form.notifyOn ? {
        notify_on: form.notifyOn,
        smtp_config_id: form.smtpConfigId || null,
        email_recipients: (isAdmin ? form.emailRecipients.split(",").map((address) => address.trim()).filter(Boolean) : [ownEmail].filter(Boolean)),
        endpoint_ids: form.endpointIds,
        include_pdf: form.includePdf,
      } : null;
      await api(editingSchedule ? `/v1/agent-schedules/${editingSchedule.id}` : "/v1/agent-schedules", {
        method: editingSchedule ? "PUT" : "POST",
        body: JSON.stringify({
          name: form.name.trim(),
          agent_id: agent.id,
          agent_version: Number(form.agentVersion),
          environment_id: isLocalRuntime ? "env-local-runtime" : form.environmentId,
          initial_message: form.initialMessage.trim(),
          vault_ids: isLocalRuntime ? [] : form.vaultIds,
          resources: isLocalRuntime ? [] : [
            ...form.fileIds.map((file_id) => editingSchedule?.resources?.find((resource) => resource.type === "file" && resource.file_id === file_id) ?? { type: "file", file_id }),
            ...form.memoryStoreIds.map((memory_store_id) => editingSchedule?.resources?.find((resource) => resource.type === "memory_store" && resource.memory_store_id === memory_store_id) ?? { type: "memory_store", memory_store_id, access: "read_write" }),
          ],
          cron: { expression: form.cronExpression.trim(), timezone: form.timezone.trim() },
          notification,
        }),
      });
      await refresh();
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create schedule.");
    } finally {
      setSaving(false);
    }
  }

  function edit(schedule: Schedule) {
    setEditingSchedule(schedule);
    setForm(formForSchedule(agent, schedule));
    setCadence("custom");
    setOpen(true);
  }

  async function runNow(schedule: Schedule) {
    try {
      setRunningId(schedule.id);
      const result = await api<{ id: string }>(`/v1/agent-schedules/${schedule.id}/run`, { method: "POST" });
      navigate(`/sessions/${result.id}`);
    } finally {
      setRunningId(null);
    }
  }

  async function changeStatus(schedule: Schedule, action: "pause" | "resume" | "archive") {
    if (action === "archive" && !confirm(`Archive schedule “${schedule.name}”?`)) return;
    try {
      setChangingId(schedule.id);
      setStatusError("");
      await api(`/v1/agent-schedules/${schedule.id}/${action}`, { method: "POST" });
      await refresh();
    } catch (cause) {
      setStatusError(cause instanceof Error ? cause.message : "Could not change schedule status.");
    } finally {
      setChangingId(null);
    }
  }

  const set = <K extends keyof ScheduleForm>(key: K, value: ScheduleForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  function selectCadence(next: Cadence) {
    setCadence(next);
    if (next !== "custom") set("cronExpression", cronFor(next, atTime, weekday));
  }

  function setScheduledTime(next: string) {
    setAtTime(next);
    if (cadence !== "custom") set("cronExpression", cronFor(cadence, next, weekday));
  }

  function setScheduledWeekday(next: string) {
    setWeekday(next);
    if (cadence === "weekly") set("cronExpression", cronFor(cadence, atTime, next));
  }

  function toggleSelection(key: "vaultIds" | "fileIds" | "memoryStoreIds" | "endpointIds", id: string) {
    setForm((current) => ({ ...current, [key]: current[key].includes(id) ? current[key].filter((value) => value !== id) : [...current[key], id] }));
  }

  async function uploadWorkspaceFile(file: File | undefined) {
    if (!file) return;
    setUploadingFile(true);
    try {
      const data = new FormData();
      data.append("file", file);
      data.append("downloadable", "true");
      const uploaded = await api<FilePick>("/v1/files", { method: "POST", body: data });
      set("fileIds", [...form.fileIds, uploaded.id]);
      await queryClient.invalidateQueries({ queryKey: ["/v1/files"] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not upload workspace file.");
    } finally {
      setUploadingFile(false);
      if (workspaceFileInput.current) workspaceFileInput.current.value = "";
    }
  }

  return (
    <section className="w-full rounded-lg border border-border bg-bg px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-fg">Scheduled runs</h2>
          <p className="mt-1 text-sm text-fg-muted">Each occurrence starts a new, independent session for this agent.</p>
        </div>
        <Button size="sm" onClick={() => setOpen(true)} disabled={!!agent.archived_at}>New schedule</Button>
      </div>
      {!isAdmin && <p className="mt-3 rounded-md border border-border bg-bg-surface px-3 py-2 text-xs text-fg-muted">Members can schedule only agents they own. Schedules for other agents, Slack notifications, workspace delivery setup, and delivery to other people require an admin or owner to review and configure.</p>}

      {statusError && <p role="alert" className="mt-3 text-sm text-danger">{statusError}</p>}
      {isLoading ? <p className="mt-4 text-sm text-fg-muted">Loading schedules…</p> : schedules.length === 0 ? (
        <p className="mt-4 text-sm text-fg-muted">No scheduled runs. Create one for recurring work such as a daily digest.</p>
      ) : (
        <div className="mt-4 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead><tr className="bg-bg-surface/60 text-left text-xs uppercase tracking-wider text-fg-muted"><th className="px-3 py-2">Schedule</th><th className="px-3 py-2">When</th><th className="px-3 py-2">Next run</th><th className="px-3 py-2">Status</th><th className="px-3 py-2" /></tr></thead>
            <tbody>{schedules.map((schedule) => <tr key={schedule.id} className="border-t border-border">
              <td className="px-3 py-3"><p className="font-medium text-fg">{schedule.name}</p><p className="mt-0.5 font-mono text-xs text-fg-muted">v{schedule.agent_version} · {schedule.environment_id}</p></td>
              <td className="px-3 py-3 text-fg-muted"><code className="text-xs">{schedule.cron_expression}</code><p className="mt-0.5 text-xs">{schedule.timezone}</p></td>
              <td className="px-3 py-3 text-xs text-fg-muted">{formatTime(schedule.next_run_at)}</td>
              <td className="px-3 py-3"><span className="rounded-full bg-bg-surface px-2 py-1 text-xs capitalize text-fg">{schedule.status}</span></td>
              <td className="px-3 py-3"><div className="flex flex-wrap justify-end gap-2">
                <Button size="sm" variant="outline" disabled={schedule.status !== "active" || runningId === schedule.id} onClick={() => void runNow(schedule)}>{runningId === schedule.id ? "Starting…" : "Run now"}</Button>
                <Button size="sm" variant="ghost" onClick={() => setMonitorSchedule(schedule)}><Activity className="mr-1 size-3.5" />Monitor</Button>
                <Button size="sm" variant="ghost" disabled={schedule.status === "archived"} onClick={() => edit(schedule)}><Pencil className="mr-1 size-3.5" />Edit</Button>
                {schedule.status === "active" && <Button size="sm" variant="ghost" disabled={changingId === schedule.id} onClick={() => void changeStatus(schedule, "pause")}>Pause</Button>}
                {schedule.status === "paused" && <Button size="sm" variant="ghost" disabled={changingId === schedule.id} onClick={() => void changeStatus(schedule, "resume")}>Resume</Button>}
                {schedule.status !== "archived" && <Button size="sm" variant="ghost" disabled={changingId === schedule.id} onClick={() => void changeStatus(schedule, "archive")}>Archive</Button>}
              </div></td>
            </tr>)}</tbody>
          </table>
        </div>
      )}

      <Modal open={open} onClose={close} title={editingSchedule ? "Edit recurring run" : "Create recurring run"} subtitle="Define when OMA creates a fresh session for this agent." maxWidth="max-w-3xl" footer={<><Button variant="ghost" onClick={close} disabled={saving}>Cancel</Button><Button onClick={() => void create()} disabled={saving || (hasUnpinnedSkills && !retainingLegacyVersion) || (!isAdmin && !!form.smtpConfigId && !ownEmail)}>{saving ? "Saving…" : editingSchedule ? "Save changes" : "Create recurring run"}</Button></>}>
        <div className="space-y-6">
          <div className="grid gap-3 rounded-lg border border-info/30 bg-info-subtle/30 p-4 sm:grid-cols-3">
            <RunPlanFact icon={<Bot className="size-4" />} label="Agent" value={`${agent.name} · v${form.agentVersion}`} />
            <RunPlanFact icon={<Server className="size-4" />} label={isLocalRuntime ? "Local ACP runtime" : "Environment"} value={isLocalRuntime ? runtimeLabel : environments.find((environment) => environment.id === form.environmentId)?.name ?? "Choose an environment"} />
            <RunPlanFact icon={<Sparkles className="size-4" />} label="Execution model" value="Fresh session per run" />
          </div>

          {error && <p role="alert" className="rounded-md border border-danger/30 bg-danger-subtle px-3 py-2 text-sm text-danger">{error}</p>}

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_240px]">
            <div className="space-y-5">
              <div>
                <SectionTitle icon={<Bot className="size-4" />} title="Run target" caption="Pin a version so every occurrence is reproducible." />
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Field label="Run name"><input value={form.name} onChange={(event) => set("name", event.target.value)} className="input" /></Field>
                  <Field label="Agent version"><select aria-label="Agent version" value={form.agentVersion} onChange={(event) => set("agentVersion", event.target.value)} className="input">{versionOptions.map((version) => <option key={version} value={version}>v{version}</option>)}</select></Field>
                  {hasUnpinnedSkills && <div className="sm:col-span-2 rounded-md border border-warning/30 bg-warning-subtle px-3 py-2 text-sm text-fg">
                    <p>Agent v{selectedAgentVersion} has unpinned Skills and cannot create scheduled sessions. {retainingLegacyVersion && "Saving schedule changes will not make this Agent version runnable. "}Publish an Agent version with concrete Skill versions, then select it here.</p>
                    {nextPinnedVersion !== undefined && <button type="button" className="mt-2 text-brand hover:underline" onClick={() => set("agentVersion", String(nextPinnedVersion))}>Use Agent v{nextPinnedVersion}</button>}
                  </div>}
                  {isLocalRuntime ? <div className="sm:col-span-2 rounded-md border border-info/30 bg-info-subtle/30 px-3 py-2 text-sm text-fg"><span className="font-medium">Runs on local ACP runtime</span><p className="mt-1 text-xs text-fg-muted">{runtimeLabel}. Each occurrence creates a new local session; no cloud environment is selected.</p></div> : <div className="sm:col-span-2"><Field label="Environment"><select aria-label="Environment" value={form.environmentId} onChange={(event) => set("environmentId", event.target.value)} className="input"><option value="">Select an environment</option>{environments.map((environment) => <option key={environment.id} value={environment.id} disabled={!!environment.status && environment.status !== "ready"}>{environment.name}{environment.status ? ` (${environment.status})` : ""}</option>)}</select></Field></div>}
                </div>
              </div>

              <div className="border-t border-border pt-5">
                <SectionTitle icon={<CalendarClock className="size-4" />} title="Schedule" caption="OMA calculates the next occurrence in the selected time zone." />
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-label="Schedule frequency">
                  {([ ["weekdays", "Weekdays"], ["daily", "Daily"], ["weekly", "Weekly"], ["custom", "Custom cron"] ] as const).map(([value, label]) => <button key={value} type="button" onClick={() => selectCadence(value)} className={`rounded-md border px-3 py-2 text-sm font-medium transition-colors ${cadence === value ? "border-brand bg-brand text-brand-fg" : "border-border bg-bg-surface text-fg-muted hover:bg-bg"}`}>{label}</button>)}
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {cadence !== "custom" && <Field label="At"><input aria-label="At" type="time" value={atTime} onChange={(event) => setScheduledTime(event.target.value)} className="input" /></Field>}
                  {cadence === "weekly" && <Field label="Day"><select aria-label="Day" value={weekday} onChange={(event) => setScheduledWeekday(event.target.value)} className="input">{[["1", "Monday"], ["2", "Tuesday"], ["3", "Wednesday"], ["4", "Thursday"], ["5", "Friday"], ["6", "Saturday"], ["0", "Sunday"]].map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>}
                  <Field label="Time zone"><input value={form.timezone} onChange={(event) => set("timezone", event.target.value)} className="input" placeholder="Asia/Singapore" /></Field>
                </div>
                {cadence === "custom" && <div className="mt-3"><Field label="Cron expression" hint="Use standard five-field cron syntax."><input value={form.cronExpression} onChange={(event) => set("cronExpression", event.target.value)} className="input font-mono" placeholder="0 9 * * 1-5" /></Field></div>}
                {cadence !== "custom" && <div className="mt-3 rounded-md bg-bg-surface px-3 py-2"><p className="text-xs text-fg-subtle">Generated cron</p><code className="mt-1 block text-sm text-fg">{form.cronExpression}</code></div>}
              </div>

            </div>

            <aside className="h-fit rounded-lg border border-border bg-bg-surface/50 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-fg-muted">OMA run contract</p>
              <ol className="mt-4 space-y-4 text-sm">
                <ContractStep number="1" title="Scheduler claims occurrence" detail="The control plane applies the cron and time zone." />
                <ContractStep number="2" title="New session is created" detail="The agent version and environment above are pinned." />
                <ContractStep number="3" title="Run is traceable" detail="The resulting session records this schedule as its trigger." />
              </ol>
              <div className="mt-5 rounded-md border border-border bg-bg p-3 text-xs text-fg-muted">Use <strong className="text-fg">Run now</strong> after creation to verify this exact configuration without waiting for the next tick.</div>
            </aside>
          </div>

          <div className="border-t border-border pt-5">
            <SectionTitle icon={<Clock3 className="size-4" />} title="First message" caption="This is delivered as the first user message in every new session." />
            <div className="mt-3"><Field label="Initial message"><textarea aria-label="Initial message" value={form.initialMessage} onChange={(event) => set("initialMessage", event.target.value)} className="input min-h-32 w-full" placeholder="Summarize today’s support tickets and publish a concise digest." /></Field></div>
          </div>

          <div className="border-t border-border pt-5">
            <SectionTitle icon={<Bell className="size-4" />} title="Notifications" caption={isAdmin ? "Use shared delivery settings. URLs and SMTP credentials are managed separately by workspace admins." : "Member limits: Teams notifications only, or email to your own account. Ask an admin or owner to configure delivery to anyone else."} />
            {!isAdmin && editingSchedule ? <p className="mt-3 rounded-md border border-border bg-bg-surface px-3 py-2 text-xs text-fg-muted">Notification settings for this schedule were configured by a workspace admin or owner. They are preserved while you edit the schedule. Ask them to change recipients or delivery channels.</p> : <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Notify"><select aria-label="Notify" value={form.notifyOn} onChange={(event) => set("notifyOn", event.target.value as ScheduleForm["notifyOn"])} className="input"><option value="">Do not notify</option><option value="always">After every run</option><option value="success">Only when the run succeeds</option><option value="failure">Only when the run fails</option></select></Field>
              {form.notifyOn && <Field label="Email transport"><select aria-label="Email transport" value={form.smtpConfigId} onChange={(event) => set("smtpConfigId", event.target.value)} className="input"><option value="">No email</option>{smtpConfigs.map((smtp) => <option key={smtp.id} value={smtp.id}>{smtp.name} · {smtp.from_address}</option>)}</select></Field>}
              {form.notifyOn && form.smtpConfigId && <div className="sm:col-span-2"><Field label="Email recipients" hint={isAdmin ? "Separate addresses with commas." : "Members can send email only to their own account email. Ask an admin or owner to configure other recipients."}><input value={isAdmin ? form.emailRecipients : ownEmail} readOnly={!isAdmin} onChange={(event) => set("emailRecipients", event.target.value)} className="input read-only:opacity-70" placeholder={ownEmail || "No account email available"} /></Field></div>}
              {form.notifyOn && form.smtpConfigId && <label className="sm:col-span-2 flex items-center gap-2 text-sm text-fg-muted"><input type="checkbox" checked={form.includePdf} onChange={(event) => set("includePdf", event.target.checked)} />Attach notification content as PDF</label>}
              {form.notifyOn && <div className="sm:col-span-2"><ResourcePicker title={isAdmin ? "Slack and Teams webhooks" : "Teams notifications"} empty="No configured notification endpoints. Ask a workspace admin or owner to configure a Teams channel." items={notificationEndpoints.map((endpoint) => ({ id: endpoint.id, name: `${endpoint.name} · ${endpoint.channel}` }))} selected={form.endpointIds} onToggle={(id) => toggleSelection("endpointIds", id)} manageHref={isAdmin ? "/workspace/settings/notifications" : undefined} />{!isAdmin && <p className="mt-2 text-xs text-fg-subtle">Slack and delivery to other people require an admin or owner to review and configure them.</p>}</div>}
            </div>}
          </div>

          {!isLocalRuntime && <div className="border-t border-border pt-5">
            <SectionTitle icon={<Server className="size-4" />} title="Run resources" caption="References are attached to every new session. Files here are workspace-scoped so they can be reused by future sessions." />
            <div className="mt-3 grid gap-4 lg:grid-cols-3">
              <ResourcePicker title="Credential vaults" empty="No active vaults." items={vaults} selected={form.vaultIds} showUnavailable={!!vaultsResult} onToggle={(id) => toggleSelection("vaultIds", id)} onClear={() => set("vaultIds", [])} manageHref="/vaults" />
              <ResourcePicker title="Workspace files" empty="No workspace files available." items={files.map((file) => ({ id: file.id, name: file.filename }))} selected={form.fileIds} showUnavailable={!!filesResult} onToggle={(id) => toggleSelection("fileIds", id)} manageHref="/files" action={<><input ref={workspaceFileInput} className="hidden" type="file" onChange={(event) => void uploadWorkspaceFile(event.target.files?.[0])} /><button type="button" disabled={uploadingFile} onClick={() => workspaceFileInput.current?.click()} className="mt-2 inline-flex items-center gap-1 text-xs text-brand hover:underline disabled:opacity-50"><Upload className="size-3" />{uploadingFile ? "Uploading…" : "Upload workspace file"}</button></>} />
              <ResourcePicker title="Memory stores" empty="No memory stores available." items={memoryStores} selected={form.memoryStoreIds} showUnavailable={!!memoryStoresResult} onToggle={(id) => toggleSelection("memoryStoreIds", id)} manageHref="/memory" />
            </div>
          </div>}
        </div>
      </Modal>
      <Modal open={!!monitorSchedule} onClose={() => setMonitorSchedule(null)} title={`Run history${monitorSchedule ? ` · ${monitorSchedule.name}` : ""}`} subtitle="Every scheduled and manual occurrence, its session result, and its notification delivery status." maxWidth="max-w-3xl" footer={<Button variant="ghost" onClick={() => setMonitorSchedule(null)}>Close</Button>}>
        {monitorSchedule && <div className="mb-4 flex flex-wrap items-end justify-between gap-3 rounded-lg border border-border bg-bg-surface/40 p-3">
          <label className="grid gap-1 text-sm text-fg-muted">Automatically keep run history
            <select aria-label="Run history retention" className="h-9 rounded-md border border-border bg-bg px-2 text-sm text-fg" value={String(monitorSchedule.history_retention_days ?? "off")} disabled={historyBusy} onChange={(event) => void setHistoryRetention(event.target.value as "off" | "3" | "7")}>
              <option value="off">Off</option><option value="3">3 days</option><option value="7">7 days</option>
            </select>
          </label>
          <Button variant="outline" disabled={historyBusy || !(runHistoryResult?.data?.length)} onClick={() => void clearRunHistory()}>Clear history</Button>
        </div>}
        {historyError && <p role="alert" className="mb-3 text-sm text-danger">{historyError}</p>}
        {isLoadingRunHistory ? <p className="text-sm text-fg-muted">Loading run history…</p> : (runHistoryResult?.data ?? []).length === 0 ? <p className="text-sm text-fg-muted">No runs have been created for this schedule yet.</p> : <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">{(runHistoryResult?.data ?? []).map((run) => <div key={run.id} className="rounded-lg border border-border bg-bg-surface/40 p-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><div className="flex items-center gap-2"><p className="font-medium text-fg">{run.session_title || "Scheduled session"}</p><span className="rounded-full bg-bg px-2 py-0.5 text-xs text-fg-muted">{run.trigger === "cron" ? "Cron" : "Run now"}</span><span className={`rounded-full px-2 py-0.5 text-xs ${run.outcome === "success" ? "bg-success-subtle text-success" : run.outcome === "failure" ? "bg-danger-subtle text-danger" : "bg-bg text-fg-muted"}`}>{run.outcome ?? "In progress"}</span></div><p className="mt-1 text-xs text-fg-muted">{formatTime(run.created_at)} · {run.session_status ?? "creating"}</p></div><button type="button" onClick={() => navigate(`/sessions/${run.session_id}`)} className="inline-flex items-center gap-1 text-sm text-brand hover:underline">Open session <ExternalLink className="size-3.5" /></button></div><div className="mt-3 border-t border-border pt-2"><p className="text-xs font-medium uppercase tracking-wide text-fg-muted">Notifications</p>{run.deliveries.length === 0 ? <p className="mt-1 text-xs text-fg-subtle">No delivery was attempted (none configured, rule did not match, or the run has not completed).</p> : <div className="mt-2 space-y-1.5">{run.deliveries.map((delivery) => <div key={`${delivery.destination_id}:${delivery.updated_at}`} className="flex flex-wrap items-center gap-2 text-xs"><span className="font-mono text-fg-muted">{delivery.destination_type} · {delivery.destination_id}</span><span className={`rounded-full px-2 py-0.5 ${delivery.state === "sent" ? "bg-success-subtle text-success" : delivery.state === "failed" ? "bg-danger-subtle text-danger" : "bg-bg text-fg-muted"}`}>{delivery.state}</span>{delivery.last_error && <span className="text-danger" title={delivery.last_error}>{delivery.last_error}</span>}</div>)}</div>}</div></div>)}</div>}
      </Modal>
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="block text-sm text-fg-muted"><span className="mb-1 block">{label}</span>{children}{hint && <span className="mt-1 block text-xs text-fg-subtle">{hint}</span>}</label>;
}

function SectionTitle({ icon, title, caption }: { icon: React.ReactNode; title: string; caption: string }) {
  return <div><div className="flex items-center gap-2 text-sm font-semibold text-fg">{icon}{title}</div><p className="mt-1 text-xs text-fg-muted">{caption}</p></div>;
}

function RunPlanFact({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return <div className="min-w-0"><div className="flex items-center gap-1.5 text-xs text-fg-muted">{icon}{label}</div><p className="mt-1 truncate text-sm font-medium text-fg" title={value}>{value}</p></div>;
}

function ContractStep({ number, title, detail }: { number: string; title: string; detail: string }) {
  return <li className="flex gap-3"><span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-brand text-[11px] font-semibold text-brand-fg">{number}</span><div><p className="font-medium text-fg">{title}</p><p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{detail}</p></div></li>;
}

function ResourcePicker({ title, empty, items, selected, showUnavailable = false, onToggle, onClear, manageHref, action }: { title: string; empty: string; items: Array<{ id: string; name: string }>; selected: string[]; showUnavailable?: boolean; onToggle: (id: string) => void; onClear?: () => void; manageHref?: string; action?: React.ReactNode }) {
  const availableIds = new Set(items.map((item) => item.id));
  const unlistedIds = showUnavailable ? selected.filter((id) => !availableIds.has(id)) : [];
  const choices = showUnavailable
    ? [...items, ...unlistedIds.map((id) => ({ id, name: "Not in available list — clear if inaccessible" }))]
    : items;
  return (
    <div className="rounded-md border border-border bg-bg-surface/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-fg">{title} <span className="text-fg-subtle">(optional)</span></p>
        {manageHref && <a className="text-xs text-brand hover:underline" href={manageHref} target="_blank" rel="noopener noreferrer">Manage</a>}
      </div>
      {onClear && (
        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-fg-muted">
          <span>{selected.length} bound</span>
          {selected.length > 0 && <button type="button" className="text-brand hover:underline" onClick={onClear} aria-label={`Clear all ${title}`}>Clear all</button>}
        </div>
      )}
      {unlistedIds.length > 0 && (
        <p className="mt-2 text-xs text-danger">
          {unlistedIds.length} selected {unlistedIds.length === 1 ? "binding is" : "bindings are"} not in the available list. Clear all to replace the bindings.
        </p>
      )}
      {choices.length === 0 ? <p className="mt-3 text-xs text-fg-subtle">{empty}</p> : (
        <div className="mt-3 max-h-32 space-y-2 overflow-y-auto">
          {choices.map((item) => (
            <label key={item.id} className="flex cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" checked={selected.includes(item.id)} onChange={() => onToggle(item.id)} className="mt-0.5 rounded accent-brand" />
              <span className="min-w-0">
                <span className={`block truncate ${availableIds.has(item.id) ? "text-fg" : "text-danger"}`}>{item.name}</span>
                <span className="block truncate font-mono text-xs text-fg-subtle">{item.id}</span>
              </span>
            </label>
          ))}
        </div>
      )}
      {action}
    </div>
  );
}

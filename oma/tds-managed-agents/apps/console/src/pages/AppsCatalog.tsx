import { Link, useParams } from "react-router";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Page } from "../components/Page";
import { PageHeader } from "../components/PageHeader";
import { Modal } from "../components/Modal";
import { Button } from "@/components/ui/button";
import { useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";
import { copyText } from "../lib/clipboard";

type App = {
  id: string;
  name: string;
  external_id: string;
  description: string | null;
  owner: string | null;
  category: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  status: "active" | "archived";
  updated_at: string;
  usage: {
    session_count: number;
    agent_count: number;
    environment_count: number;
    last_active_at: string | null;
  };
};

type AppForm = {
  name: string;
  externalId: string;
  description: string;
  owner: string;
  category: string;
  tags: string;
  metadata: string;
};

const emptyForm: AppForm = {
  name: "", externalId: "", description: "", owner: "", category: "", tags: "", metadata: "{}",
};

function toForm(app: App): AppForm {
  return {
    name: app.name,
    externalId: app.external_id,
    description: app.description ?? "",
    owner: app.owner ?? "",
    category: app.category ?? "",
    tags: app.tags.join(", "),
    metadata: JSON.stringify(app.metadata ?? {}, null, 2),
  };
}

function parseForm(form: AppForm, { includeIdentity }: { includeIdentity: boolean }) {
  let metadata: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(form.metadata);
    if (!value || Array.isArray(value) || typeof value !== "object") {
      throw new Error("Metadata must be a JSON object.");
    }
    metadata = value as Record<string, unknown>;
  } catch (error) {
    throw new Error(error instanceof Error && error.message === "Metadata must be a JSON object."
      ? error.message
      : "Metadata must be valid JSON.");
  }

  const common = {
    description: form.description || null,
    owner: form.owner || null,
    category: form.category || null,
    tags: form.tags.split(",").map((tag) => tag.trim()).filter(Boolean),
    metadata,
  };
  return includeIdentity ? { name: form.name.trim(), external_id: form.externalId.trim(), ...common } : { name: form.name.trim(), ...common };
}

export function AppsCatalog() {
  const queryClient = useQueryClient();
  const [includeArchived, setIncludeArchived] = useState(false);
  const { data, isLoading } = useApiQuery<{ data: App[] }>("/v1/apps", { include_archived: includeArchived ? "true" : undefined });
  const { api } = useApi();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<AppForm>(emptyForm);
  const [createdId, setCreatedId] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  function close() {
    setOpen(false);
    setCreatedId("");
    setForm(emptyForm);
    setError("");
  }

  async function register() {
    try {
      const payload = parseForm(form, { includeIdentity: true }) as {
        name: string; external_id: string; description: string | null; owner: string | null;
        category: string | null; tags: string[]; metadata: Record<string, unknown>;
      };
      if (!payload.name || !payload.external_id) {
        setError("Name and External ID are required.");
        return;
      }
      setSaving(true);
      setError("");
      const created = await api<{ id: string }>("/v1/apps", { method: "POST", body: JSON.stringify(payload) });
      setCreatedId(created.id);
      await queryClient.invalidateQueries({ queryKey: ["/v1/apps"] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not register application.");
    } finally {
      setSaving(false);
    }
  }

  const apps = data?.data ?? [];
  return <Page header={<PageHeader title="Applications" subtitle="Business applications using Open MA." actions={<><Button variant="ghost" onClick={() => setIncludeArchived((value) => !value)}>{includeArchived ? "Hide archived" : "Show archived"}</Button><Button onClick={() => setOpen(true)}>Register application</Button></>} />} className="max-w-5xl">
    <div className="mb-4 text-sm"><Link to="/apps/unattributed" className="text-brand hover:underline">View unattributed sessions →</Link></div>
    {isLoading ? <p className="text-fg-muted">Loading applications…</p> : apps.length === 0 ? <EmptyApps /> : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {apps.map((app) => <Link key={app.id} to={`/apps/${app.id}`} className="rounded-lg border border-border bg-bg p-4 hover:bg-bg-surface">
        <div className="flex items-start justify-between gap-3"><h2 className="font-medium text-fg">{app.name}</h2><AppEngagementBadge app={app} /></div>
        <p className="mt-1 text-sm text-fg-muted">{app.category ?? "Uncategorized"}{app.owner ? ` · ${app.owner}` : ""}</p>
        <p className="mt-2 truncate font-mono text-[11px] text-fg-subtle" title={app.id}>ID: {app.id}</p>
        <div className="mt-4 grid grid-cols-3 gap-2 border-y border-border py-3 text-center">
          <UsageMetric label="Sessions" value={app.usage.session_count} />
          <UsageMetric label="Agents" value={app.usage.agent_count} />
          <UsageMetric label="Envs" value={app.usage.environment_count} />
        </div>
        <p className="mt-3 text-xs text-fg-subtle">{app.usage.last_active_at ? `Last session ${formatDateTime(app.usage.last_active_at)}` : "No associated sessions yet"}</p>
        <p className="mt-1 text-xs text-fg-subtle">Lifecycle: {app.status} · updated {new Date(app.updated_at).toLocaleDateString()}</p>
      </Link>)}
    </div>}
    <Modal open={open} onClose={close} title={createdId ? "Application registered" : "Register application"} footer={createdId ? <Button onClick={close}>Done</Button> : <><Button variant="ghost" onClick={close}>Cancel</Button><Button disabled={saving} onClick={() => void register()}>{saving ? "Registering…" : "Register"}</Button></>}>
      {createdId ? <RegisteredApp id={createdId} /> : <AppFields form={form} onChange={setForm} error={error} />}
    </Modal>
  </Page>;
}

export function AppCatalogDetail() {
  const { id = "" } = useParams();
  const queryClient = useQueryClient();
  const { data, isLoading } = useApiQuery<{ app: App; summary: { session_count: number }; agents: string[]; environments: string[]; recent_sessions: Session[] }>(`/v1/apps/${id}/overview`);
  const { api } = useApi();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<AppForm>(emptyForm);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const app = data?.app;

  function openEdit() {
    if (!app) return;
    setForm(toForm(app));
    setError("");
    setEditing(true);
  }

  async function save() {
    try {
      const payload = parseForm(form, { includeIdentity: false });
      if (!payload.name) {
        setError("Name is required.");
        return;
      }
      setSaving(true);
      setError("");
      await api(`/v1/apps/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
      await queryClient.invalidateQueries({ queryKey: [`/v1/apps/${id}/overview`] });
      await queryClient.invalidateQueries({ queryKey: ["/v1/apps"] });
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save application.");
    } finally {
      setSaving(false);
    }
  }

  async function archive() {
    if (!app || !confirm("Archive this application? New sessions can no longer use it.")) return;
    try {
      setArchiving(true);
      await api(`/v1/apps/${id}/archive`, { method: "POST" });
      await queryClient.invalidateQueries({ queryKey: [`/v1/apps/${id}/overview`] });
      await queryClient.invalidateQueries({ queryKey: ["/v1/apps"] });
    } finally {
      setArchiving(false);
    }
  }

  if (isLoading) return <Page header={<PageHeader title="Application" />}><p className="text-fg-muted">Loading application…</p></Page>;
  if (!app) return <Page header={<PageHeader title="Application" />}><p className="text-fg-muted">Application not found.</p></Page>;

  return <Page header={<PageHeader title={app.name} subtitle={app.description ?? "Application overview."} actions={<div className="flex gap-2"><Button variant="ghost" onClick={openEdit}>Edit</Button><Button variant="destructive" disabled={app.status === "archived" || archiving} onClick={() => void archive()}>{archiving ? "Archiving…" : "Archive"}</Button></div>} />} className="max-w-5xl">
    <div className="mb-5 rounded-lg border border-border bg-bg-surface p-3 text-sm">
      <p className="text-fg-muted">Application ID (set this as <code>OMA_APPLICATION_ID</code>)</p>
      <div className="mt-2 flex items-center gap-2"><code className="min-w-0 flex-1 break-all text-xs">{app.id}</code><CopyButton value={app.id} /></div>
      <p className="mt-2 text-xs text-fg-muted">External ID: <code>{app.external_id}</code> · {app.status}</p>
    </div>
    <div className="grid gap-3 md:grid-cols-3"><Metric label="Sessions" value={data.summary.session_count} /><Metric label="Agents" value={data.agents.length} /><Metric label="Environments" value={data.environments.length} /></div>
    <div className="mt-6 grid gap-4 md:grid-cols-2">
      <AppResources kind="agents" ids={data.agents} />
      <AppResources kind="environments" ids={data.environments} />
    </div>
    <h2 className="mt-6 font-medium">Recent sessions</h2>
    {data.recent_sessions.length === 0 ? <p className="mt-2 text-sm text-fg-muted">No sessions have been associated with this application yet.</p> : <div className="mt-2 overflow-hidden rounded-lg border border-border">
      {data.recent_sessions.map((session) => <Link key={session.id} to={`/sessions/${session.id}?from_app=${encodeURIComponent(app.id)}`} className="grid gap-2 border-b border-border p-3 text-sm last:border-b-0 hover:bg-bg-surface md:grid-cols-[minmax(0,1.5fr)_auto_auto_auto_auto] md:items-center md:gap-4">
        <div className="min-w-0"><p className="truncate font-medium">{session.title || session.id}</p><p className="mt-0.5 font-mono text-xs text-fg-muted">{session.id}</p></div>
        <p className="text-xs text-fg-muted"><span className="mr-1 text-fg-subtle">Created</span>{formatDateTime(session.created_at)}</p>
        <p className="max-w-44 truncate text-xs text-fg-muted" title={session.agent_id ?? undefined}><span className="mr-1 text-fg-subtle">Agent</span>{session.agent_id || "—"}</p>
        <p className="max-w-44 truncate text-xs text-fg-muted" title={session.environment_id ?? undefined}><span className="mr-1 text-fg-subtle">Environment</span>{session.environment_id || "—"}</p>
        <p className="text-xs font-medium capitalize text-fg-muted">{session.status}</p>
      </Link>)}
    </div>}
    <Modal open={editing} onClose={() => setEditing(false)} title="Edit application" footer={<><Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button><Button disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button></>}>
      <AppFields form={form} onChange={setForm} error={error} showExternalId />
    </Modal>
  </Page>;
}

function AppResources({ kind, ids }: { kind: "agents" | "environments"; ids: string[] }) {
  const title = kind === "agents" ? "Agents" : "Environments";
  return <section aria-label={title} className="min-w-0 rounded-lg border border-border">
    <h2 className="px-3 py-2 font-medium">{title}</h2>
    {ids.length ? <ul className="divide-y divide-border border-t border-border">
      {ids.map((id) => <AppResource key={id} kind={kind} id={id} />)}
    </ul> : <p className="px-3 pb-3 text-sm text-fg-muted">No associated {kind}.</p>}
  </section>;
}

function AppResource({ kind, id }: { kind: "agents" | "environments"; id: string }) {
  const path = `/${kind}/${encodeURIComponent(id)}`;
  const { data, isLoading } = useApiQuery<{ name: string; version?: number }>(`/v1${path}`, undefined, { quiet: true });
  return <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm">
    {data ? <Link to={path} title={id} className="min-w-0 break-words font-medium hover:underline">{data.name || id}</Link>
      : <span className="min-w-0 break-all font-mono text-xs text-fg-muted">{id}</span>}
    {isLoading && <span className="text-xs text-fg-muted">Loading…</span>}
    {!isLoading && !data && <span className="text-xs text-fg-muted">Details unavailable</span>}
    {kind === "agents" && data?.version != null && <span className="text-xs text-fg-muted">Current version · v{data.version}</span>}
  </li>;
}

type Session = { id: string; title: string | null; status: string; agent_id: string | null; environment_id: string | null; created_at: string };

export function UnattributedSessions() {
  const { data, isLoading } = useApiQuery<{ data: Session[] }>("/v1/apps/unattributed/sessions");
  const sessions = data?.data ?? [];
  return <Page header={<PageHeader title="Unattributed Sessions" subtitle="Sessions not yet associated with an Application." />} className="max-w-5xl">
    {isLoading ? <p className="text-fg-muted">Loading sessions…</p> : sessions.length === 0 ? <p className="text-sm text-fg-muted">No unattributed sessions.</p> : <div className="space-y-2">{sessions.map((session) => <Link key={session.id} to={`/sessions/${session.id}`} className="block rounded border border-border p-3 text-sm">{session.title || session.id}</Link>)}</div>}
  </Page>;
}

function AppFields({ form, onChange, error, showExternalId = false }: { form: AppForm; onChange: (form: AppForm) => void; error: string; showExternalId?: boolean }) {
  const update = (field: keyof AppForm) => (value: string) => onChange({ ...form, [field]: value });
  return <div className="space-y-3">
    {error && <p className="text-sm text-destructive">{error}</p>}
    <Field label="Name" value={form.name} onChange={update("name")} placeholder="Customer Support Portal" />
    {showExternalId ? <ReadOnlyField label="External ID" value={form.externalId} /> : <Field label="External ID" value={form.externalId} onChange={update("externalId")} placeholder="customer-support-production" />}
    <Field label="Description" value={form.description} onChange={update("description")} />
    <Field label="Owner" value={form.owner} onChange={update("owner")} placeholder="support-platform" />
    <Field label="Category" value={form.category} onChange={update("category")} placeholder="customer-support" />
    <Field label="Tags (comma separated)" value={form.tags} onChange={update("tags")} />
    <label className="block text-sm">Metadata (JSON)<textarea value={form.metadata} onChange={(event) => update("metadata")(event.target.value)} className="mt-1 w-full rounded border border-border bg-bg p-2 font-mono text-xs" rows={5} /></label>
  </div>;
}

function RegisteredApp({ id }: { id: string }) {
  return <div><p className="text-sm text-fg-muted">Configure this value in the third-party application as <code>OMA_APPLICATION_ID</code>.</p><code className="mt-2 block rounded border border-border bg-bg-surface p-3 text-sm">{id}</code><div className="mt-2"><CopyButton value={id} /></div></div>;
}
function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await copyText(value);
      setCopied(true);
    } catch {}
  };
  return <Button variant="ghost" onClick={() => void copy()}>{copied ? "Copied" : "Copy ID"}</Button>;
}
function EmptyApps() { return <div className="rounded-lg border border-dashed border-border p-8 text-center"><p className="font-medium">No applications registered</p><p className="mt-1 text-sm text-fg-muted">Register a business application, then configure its generated ID in the application.</p></div>; }
function Field({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (value: string) => void; placeholder?: string }) { return <label className="block text-sm">{label}<input value={value} onChange={(event) => onChange(event.target.value)} className="mt-1 w-full rounded border border-border bg-bg px-3 py-2" placeholder={placeholder} /></label>; }
function ReadOnlyField({ label, value }: { label: string; value: string }) { return <label className="block text-sm">{label}<input readOnly value={value} className="mt-1 w-full rounded border border-border bg-bg-surface px-3 py-2 text-fg-muted" /></label>; }
function Metric({ label, value }: { label: string; value: number }) { return <div className="rounded-lg border border-border p-4"><p className="text-sm text-fg-muted">{label}</p><p className="mt-1 text-2xl font-semibold">{value}</p></div>; }
function UsageMetric({ label, value }: { label: string; value: number }) { return <div><p className="text-base font-semibold text-fg">{value}</p><p className="text-[11px] text-fg-muted">{label}</p></div>; }
function AppEngagementBadge({ app }: { app: App }) {
  if (app.status === "archived") return <span className="shrink-0 rounded-full bg-fg-subtle/15 px-2 py-0.5 text-xs text-fg-muted">Archived</span>;
  if (app.usage.session_count > 0) return <span className="shrink-0 rounded-full bg-success-subtle px-2 py-0.5 text-xs font-medium text-success">Managed</span>;
  return <span className="shrink-0 rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-medium text-warning">Registered only</span>;
}
function formatDateTime(value: string) { return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)); }

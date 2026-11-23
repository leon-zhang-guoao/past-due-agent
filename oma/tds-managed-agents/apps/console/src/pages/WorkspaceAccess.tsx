import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useWorkspaceRole, type WorkspaceAccessSelf } from "../hooks/useWorkspaceRole";
import { useApiMutation, useApiQuery, useQueryClient } from "../lib/useApiQuery";

export type Visibility = "private" | "workspace";
export interface ResourceAccess {
  tenant_id: string;
  resource_type: string;
  resource_id: string;
  owner_type: string | null;
  owner_id: string | null;
  visibility: Visibility;
  migration_state: string;
}
export interface OwnerDirectory {
  users: Array<{ id: string; name: string; email: string; role?: string }>;
  keys: Array<{ id: string; name: string; prefix?: string; role?: string | null }>;
  workspaceName?: string;
}
interface AccessInventory extends WorkspaceAccessSelf {
  resources: ResourceAccess[];
}
interface LegacyDefaultsResult {
  policy: "legacy_compatible";
  dry_run: boolean;
  candidates: number;
  resolved: number;
  remaining: number;
  report: { counts: { total: number; resolved: number; needs_review: number } };
}
const descriptions = {
  legacy: "Legacy access rules remain active. Inventory resources and review ownership before changing modes.",
  shadow: "Evaluate the new access rules while legacy access remains active. Review resources and API key roles before enforcement.",
  enforce: "Enforce resource ownership, visibility, and API key roles. Access can be denied by the new rules.",
};
const fieldClass = "rounded-md border border-border bg-bg px-3 py-2 text-sm";

/** One-time access migration operations. Daily policy management lives in WorkspacePermissions. */
export function WorkspaceMigration() {
  const self = useWorkspaceRole();
  if (self.isLoading) return <p className="p-6">Loading workspace access…</p>;
  if (self.error) return <div className="p-6" role="alert">{self.error.message}<Button onClick={() => void self.refetch()}>Retry</Button></div>;
  if (!self.canManage) return <p className="p-6">Access migration is available to signed-in workspace administrators and owners.</p>;
  return <MigrationPanel />;
}

/** @deprecated Compatibility export for existing imports and bookmarks. */
export const WorkspaceAccess = WorkspaceMigration;

function MigrationPanel() {
  const query = useApiQuery<AccessInventory>("/v1/oma/access");
  const cache = useQueryClient();
  const [report, setReport] = useState<unknown>();
  const [defaults, setDefaults] = useState<LegacyDefaultsResult>();
  const [showAudit, setShowAudit] = useState(false);
  const audit = useApiQuery<{ data: Array<{ id: string; operation: string; actor_type: string; actor_id: string | null; created_at: number; details: unknown }> }>("/v1/oma/access/audit", undefined, { enabled: showAudit });
  const mutation = useApiMutation({ onSuccess: async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["/v1/oma/access"] }),
      cache.invalidateQueries({ queryKey: ["/v1/oma/access/self"] }),
      cache.invalidateQueries({ queryKey: ["/v1/oma/access/audit"] }),
    ]);
  } });
  const data = query.data;
  const save = async (path: string, body: unknown, method: "PATCH" | "PUT" | "POST" = "PATCH") => {
    try { return await mutation.mutateAsync({ path: `/v1/oma/access${path}`, method, body }); }
    catch { return undefined; }
  };
  const applyLegacyDefaults = async () => {
    const preview = await save("/migrate/defaults", { policy: "legacy_compatible", dry_run: true }, "POST") as LegacyDefaultsResult | undefined;
    if (!preview || preview.candidates === 0) { if (preview) setDefaults(preview); return; }
    if (!window.confirm(`Apply safe defaults to ${preview.candidates} legacy resources? Non-session resources become workspace-visible; sessions remain private and workspace-managed. Recorded user/API-key owners are not changed.`)) {
      setDefaults(preview);
      return;
    }
    const result = await save("/migrate/defaults", { policy: "legacy_compatible", dry_run: false }, "POST") as LegacyDefaultsResult | undefined;
    if (result) setDefaults(result);
  };
  if (query.isLoading) return <p className="p-6">Loading access inventory…</p>;
  if (query.error || !data) return <div role="alert" className="p-6">{query.error?.message ?? "Inventory unavailable"}<Button onClick={() => void query.refetch()}>Retry</Button></div>;
  const pending = data.resources.filter((r) => r.migration_state === "needs_review" || r.migration_state === "pending_review" || !r.owner_id);
  return <div className="h-full min-h-0 overflow-y-auto p-6 space-y-6">
    <header><h1 className="text-xl font-semibold">Access migration</h1><p className="text-sm text-fg-muted">Migrate existing resources to the ownership and visibility model. Daily permission management is available on the Permissions page.</p></header>
    {mutation.error && <p role="alert" className="text-danger">{mutation.error.message}</p>}
    {pending.length > 0 && <section className="space-y-3 rounded-lg border border-warning/40 bg-warning-subtle/20 p-4">
      <h2 className="font-semibold">Review required · {pending.length} resources</h2>
      <p className="text-sm text-fg-muted">These are the only resources whose ownership could not be resolved automatically. Assign an owner and visibility before switching this workspace to enforce mode. Legacy Sessions default to Private.</p>
      <div className="max-h-[70vh] space-y-3 overflow-y-scroll pr-2" aria-label="Resources requiring review" role="region">
        {pending.map((resource) => <ResourceRow key={`${resource.resource_type}:${resource.resource_id}:${resource.owner_type}:${resource.owner_id}:${resource.visibility}:${resource.migration_state}`} resource={resource} disabled={mutation.isPending} save={save} />)}
      </div>
    </section>}
    <section className="space-y-3 rounded-lg border border-border p-4">
      <h2 className="font-semibold">Access mode: {data.mode}</h2>
      <p>{descriptions[data.mode]}</p>
      <div className="flex flex-wrap gap-2">{(["legacy", "shadow", "enforce"] as const).map((mode) => <Button key={mode} variant="outline" disabled={mutation.isPending || mode === data.mode} onClick={() => {
        if (window.confirm(`Switch to ${mode} mode? ${descriptions[mode]}`)) void save("/mode", { mode }, "PUT");
      }}>Switch to {mode}</Button>)}</div>
      <p className="text-sm text-fg-muted">Mode changes require an explicit choice. Running inventory never enables enforcement.</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={mutation.isPending} onClick={async () => { const result = await save("/migrate", undefined, "POST"); if (result !== undefined) setReport(result); }}>Run inventory</Button>
        <Button variant="outline" disabled={mutation.isPending} onClick={() => void applyLegacyDefaults()}>Apply safe defaults</Button>
      </div>
      <p className="text-sm">Inventory is idempotent and can be rerun to discover resources.</p>
      {defaults && <p className="text-sm text-fg-muted" role="status">
        {defaults.dry_run ? `${defaults.candidates} resources are eligible for safe defaults.` : `Automatically resolved ${defaults.resolved} resources; ${defaults.remaining} still need review.`}
      </p>}
      {report !== undefined && <details>
        <summary>Inventory report (open for details)</summary>
        <pre className="mt-2 max-h-80 overflow-y-scroll rounded-md border border-border bg-bg p-3 text-xs" tabIndex={0}>{JSON.stringify(report, null, 2)}</pre>
      </details>}
    </section>
    <section className="space-y-3">
      <h2 className="font-semibold">Access audit</h2>
      <Button variant="outline" onClick={() => { if (showAudit) void audit.refetch(); else setShowAudit(true); }}>Load latest audit</Button>
      {showAudit && audit.isLoading && <p>Loading audit…</p>}
      {showAudit && audit.error && <p role="alert">{audit.error.message}</p>}
      {showAudit && audit.data && <>
        <p className="text-sm text-fg-muted">Latest 100 access-management and shadow-denial events in this workspace.</p>
        {audit.data.data.length === 0 && <p>No access audit events.</p>}
        {audit.data.data.map(entry => <details key={entry.id} className="rounded-lg border border-border p-3">
          <summary>{new Date(entry.created_at).toLocaleString()} · {entry.operation} · {entry.actor_type} {entry.actor_id}</summary>
          <pre className="overflow-auto text-xs">{JSON.stringify(entry.details, null, 2)}</pre>
        </details>)}
      </>}
    </section>
  </div>;
}

export function ResourceRow({ resource, disabled, save, ownerDirectory }: {
  resource: ResourceAccess;
  disabled: boolean;
  save: (path: string, body: unknown) => Promise<unknown>;
  ownerDirectory?: OwnerDirectory;
}) {
  const [ownerType, setOwnerType] = useState(resource.owner_type === "system" ? "system" : resource.owner_type === "api_key" ? "api_key" : "user");
  const [ownerId, setOwnerId] = useState(resource.owner_id ?? "");
  const [visibility, setVisibility] = useState(resource.visibility);
  const ownerLabel = displayOwner(resource, ownerDirectory);
  const ownerOptions = ownerType === "user" ? ownerDirectory?.users ?? [] : ownerDirectory?.keys ?? [];
  return <form className="flex flex-wrap items-end gap-3 rounded-lg border border-border p-3" onSubmit={(event) => {
    event.preventDefault();
    const changeOwner = resource.resource_type !== "session" || resource.migration_state !== "resolved"
      || ownerType !== resource.owner_type || ownerId.trim() !== resource.owner_id;
    const owner = { owner_type: ownerType, ...(ownerType === "system" ? {} : { owner_id: ownerId.trim() }) };
    void save(`/resources/${encodeURIComponent(resource.resource_type)}/${encodeURIComponent(resource.resource_id)}`, { visibility, ...(changeOwner ? owner : {}) });
  }}>
    <div className="w-full"><strong>{resource.resource_type}</strong> <code className="text-xs">{resource.resource_id}</code><p className="text-sm text-fg-muted">{["needs_review", "pending_review"].includes(resource.migration_state) ? "Pending review" : resource.migration_state} · Current owner: {ownerLabel}</p></div>
    <label className="grid gap-1 text-sm">Owner type<select className={fieldClass} value={ownerType} disabled={disabled} onChange={(e) => { setOwnerType(e.target.value); setOwnerId(""); }}><option value="user">User</option><option value="api_key">API key</option><option value="system">Workspace-managed</option></select></label>
    {ownerType === "system" && <p className="pb-2 text-sm text-fg-muted">{ownerDirectory?.workspaceName ?? "This workspace"}</p>}
    {ownerType !== "system" && ownerDirectory && <label className="grid gap-1 text-sm">Owner<select className={fieldClass} required value={ownerId} disabled={disabled} onChange={(e) => setOwnerId(e.target.value)}><option value="" disabled>Select {ownerType === "user" ? "a member" : "an API key"}</option>{ownerId && !ownerOptions.some((owner) => owner.id === ownerId) && <option value={ownerId}>Current owner unavailable</option>}{ownerOptions.map((owner) => <option key={owner.id} value={owner.id}>{ownerOptionLabel(ownerType, owner)}</option>)}</select></label>}
    {ownerType !== "system" && !ownerDirectory && <label className="grid gap-1 text-sm">Owner ID<input className={fieldClass} required value={ownerId} disabled={disabled} onChange={(e) => setOwnerId(e.target.value)} /></label>}
    <div className="grid gap-1 text-sm"><label>Visibility<select className={fieldClass} value={visibility} disabled={disabled} onChange={(e) => setVisibility(e.target.value as Visibility)}><option value="private">Private</option><option value="workspace">Workspace</option></select></label><p className="max-w-64 text-xs text-fg-subtle">{resource.resource_type === "session" ? "Workspace members can read the conversation. Only its owner and workspace administrators can operate the Session. Sharing requires Enforce mode." : "Changing visibility changes who can discover and use this resource. Making it Private can interrupt existing workspace use."}</p></div>
    <Button type="submit" disabled={disabled || (ownerType !== "system" && !ownerId.trim())}>Save ownership & visibility</Button>
  </form>;
}

function displayOwner(resource: ResourceAccess, directory?: OwnerDirectory): string {
  if (resource.owner_type === "system") return directory?.workspaceName ?? "Workspace-managed";
  if (resource.owner_type === "user") {
    const user = directory?.users.find((candidate) => candidate.id === resource.owner_id);
    return user ? `${user.name || user.email} <${user.email}>` : directory ? "User (unavailable)" : `User ${resource.owner_id ?? "(unavailable)"}`;
  }
  if (resource.owner_type === "api_key") {
    const key = directory?.keys.find((candidate) => candidate.id === resource.owner_id);
    return key ? `${key.name} · ${key.prefix ?? key.id}` : directory ? "API key (unavailable)" : `API key ${resource.owner_id ?? "(unavailable)"}`;
  }
  return "Unassigned";
}

function ownerOptionLabel(ownerType: string, owner: { id: string; name: string; email?: string; prefix?: string }): string {
  return ownerType === "user"
    ? `${owner.name || owner.email} <${owner.email}>`
    : `${owner.name} · ${owner.prefix ?? owner.id}`;
}

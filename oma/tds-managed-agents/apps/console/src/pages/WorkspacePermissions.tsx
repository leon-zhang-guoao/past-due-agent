import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useWorkspaceRole, type WorkspaceAccessSelf } from "../hooks/useWorkspaceRole";
import { useApiMutation, useApiQuery, useQueryClient } from "../lib/useApiQuery";
import { ResourceRow, type OwnerDirectory, type ResourceAccess } from "./WorkspaceAccess";

type KeyRole = "member" | "operator" | "admin";
type PermissionInventory = Pick<WorkspaceAccessSelf, "mode" | "role" | "principal"> & {
  keys: Array<{ id: string; name: string; prefix?: string; role: KeyRole | null }>;
};
type MembersResponse = { data: Array<{ user_id: string; name: string; email: string; role: string }> };
type ResourceType = "agent" | "session" | "file" | "artifact" | "skill" | "memory_store";
const fieldClass = "rounded-md border border-border bg-bg px-3 py-2 text-sm";

/** Daily, admin-only permission management. Migration operations stay separate. */
export function WorkspacePermissions() {
  const self = useWorkspaceRole();
  if (self.isLoading) return <p className="p-6">Loading permissions…</p>;
  if (self.error) return <div className="p-6" role="alert">{self.error.message}<Button onClick={() => void self.refetch()}>Retry</Button></div>;
  if (!self.canManage) return <p className="p-6">Permissions are available to signed-in workspace administrators and owners.</p>;
  return <PermissionsPanel />;
}

function PermissionsPanel() {
  const inventory = useApiQuery<PermissionInventory>("/v1/oma/access");
  const members = useApiQuery<MembersResponse>("/v1/tenants/current/members");
  const cache = useQueryClient();
  const [type, setType] = useState<ResourceType>("agent");
  const [resourceId, setResourceId] = useState("");
  const [lookup, setLookup] = useState<{ type: ResourceType; id: string }>();
  const lookupQuery = useApiQuery<ResourceAccess>(
    lookup ? `/v1/oma/access/resources/${encodeURIComponent(lookup.type)}/${encodeURIComponent(lookup.id)}` : null,
  );
  const mutation = useApiMutation({ onSuccess: async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["/v1/oma/access"] }),
      cache.invalidateQueries({ queryKey: ["/v1/oma/access/self"] }),
      cache.invalidateQueries({ queryKey: ["/v1/sessions"] }),
      cache.invalidateQueries({ queryKey: ["/v1/artifacts"] }),
      lookup ? cache.invalidateQueries({ queryKey: [`/v1/oma/access/resources/${encodeURIComponent(lookup.type)}/${encodeURIComponent(lookup.id)}`] }) : Promise.resolve(),
    ]);
  } });
  const save = async (path: string, body: unknown) => mutation.mutateAsync({ path: `/v1/oma/access${path}`, method: "PATCH", body });

  if (inventory.isLoading) return <p className="p-6">Loading permissions…</p>;
  if (inventory.error || !inventory.data) return <div role="alert" className="p-6">{inventory.error?.message ?? "Permissions unavailable"}<Button onClick={() => void inventory.refetch()}>Retry</Button></div>;
  const unassigned = inventory.data.keys.filter((key) => !key.role).length;
  const ownerDirectory: OwnerDirectory = {
    users: (members.data?.data ?? []).map((member) => ({ id: member.user_id, name: member.name, email: member.email, role: member.role })),
    keys: inventory.data.keys,
    workspaceName: "This workspace",
  };

  return <div className="h-full min-h-0 overflow-y-auto p-6 space-y-6">
    <header><h1 className="text-xl font-semibold">Permissions</h1><p className="text-sm text-fg-muted">Manage the role assigned to each API key and find a specific resource when its ownership or visibility must change. Visibility affects who can discover and use a resource; changing it can affect existing sessions, agents, and integrations.</p></header>
    {mutation.error && <p role="alert" className="text-danger">{mutation.error.message}</p>}
    <RoleMatrix />
    <section className="space-y-3 rounded-lg border border-border p-4">
      <h2 className="font-semibold">Find a resource</h2>
      <p className="text-sm text-fg-muted">Search by resource type and exact ID. This avoids exposing an unmanageable, workspace-wide resource registry.</p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault();
        const id = resourceId.trim();
        if (id) setLookup({ type, id });
      }}>
        <label className="grid gap-1 text-sm">Resource type
          <select className={fieldClass} value={type} onChange={(event) => setType(event.target.value as ResourceType)}>
            <option value="agent">Agent</option><option value="session">Session</option><option value="file">File</option><option value="artifact">Artifact</option><option value="skill">Skill</option><option value="memory_store">Memory store</option>
          </select>
        </label>
        <label className="grid min-w-72 flex-1 gap-1 text-sm">Resource ID
          <input className={fieldClass} value={resourceId} required onChange={(event) => setResourceId(event.target.value)} placeholder="e.g. agent-…" />
        </label>
        <Button type="submit">Find resource</Button>
      </form>
      {lookup && lookupQuery.isLoading && <p>Looking up resource…</p>}
      {lookup && lookupQuery.error && <p role="alert" className="text-danger">{lookupQuery.error.message}</p>}
      {lookupQuery.data && <div className="space-y-3 pt-2"><ResourceRow resource={lookupQuery.data} disabled={mutation.isPending} save={save} ownerDirectory={ownerDirectory} /><EffectiveAccess resource={lookupQuery.data} directory={ownerDirectory} /></div>}
    </section>
    <section className="space-y-3">
      <h2 className="font-semibold">API key roles · {unassigned} unassigned</h2>
      <p className="text-sm text-fg-muted">API keys are application principals. Their assigned role limits what the integrated application can create, use, or manage; API keys never manage members or API-key lifecycle.</p>
      {inventory.data.keys.length === 0 && <p>No API keys.</p>}
      {inventory.data.keys.map((key) => <div key={key.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3">
        <span>{key.name} <code className="text-xs">{key.id}</code></span>
        <select className={fieldClass} aria-label={`Role for ${key.name}`} value={key.role ?? ""} disabled={mutation.isPending} onChange={(event) => void save(`/keys/${encodeURIComponent(key.id)}`, { role: event.target.value })}>
          <option value="" disabled>Pending review — unassigned</option>{(["member", "operator", "admin"] as const).map((role) => <option key={role}>{role}</option>)}
        </select>
      </div>)}
    </section>
  </div>;
}

function RoleMatrix() {
  return <section className="rounded-lg border border-border bg-bg-surface/40 p-4">
    <h2 className="font-semibold">Role permissions</h2>
    <p className="mt-1 text-sm text-fg-muted">Roles are fixed platform policies, not per-workspace checkboxes. Ownership and visibility scope those policies to individual resources.</p>
    <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm"><thead className="border-b text-fg-muted"><tr><th className="p-2">Role</th><th className="p-2">Create</th><th className="p-2">Own resource actions</th><th className="p-2">Other workspace resource</th><th className="p-2">Administration</th></tr></thead><tbody><tr className="border-b"><th className="p-2">Member</th><td className="p-2">Session, File</td><td className="p-2">Read, update, use, delete</td><td className="p-2">Workspace only: read, use</td><td className="p-2">—</td></tr><tr className="border-b"><th className="p-2">Operator</th><td className="p-2">All managed resources</td><td className="p-2">Read, update, use, delete</td><td className="p-2">Workspace only: read, use</td><td className="p-2">—</td></tr><tr className="border-b"><th className="p-2">Admin</th><td className="p-2">All managed resources</td><td className="p-2">All actions</td><td className="p-2">All actions</td><td className="p-2">Resources, API keys</td></tr><tr><th className="p-2">Owner</th><td className="p-2">All managed resources</td><td className="p-2">All actions</td><td className="p-2">All actions</td><td className="p-2">Resources, API keys, members</td></tr></tbody></table></div>
    <p className="mt-3 text-xs text-fg-muted">“Own resource actions” apply only while the principal retains the stated role. Private resources are available to the resource owner and workspace administrators. Workspace Sessions are read-only for other members.</p>
  </section>;
}

function EffectiveAccess({ resource, directory }: { resource: ResourceAccess; directory: OwnerDirectory }) {
  const user = directory.users.find((candidate) => candidate.id === resource.owner_id);
  const key = directory.keys.find((candidate) => candidate.id === resource.owner_id);
  const ownerRole = resource.owner_type === "user" ? user?.role ?? "unassigned"
    : resource.owner_type === "api_key" ? key?.role ?? "unassigned" : "workspace-managed";
  const ownerName = resource.owner_type === "system" ? directory.workspaceName ?? "Workspace-managed"
    : resource.owner_type === "user" && user ? `${user.name || user.email} <${user.email}>`
      : resource.owner_type === "api_key" && key ? `${key.name} · ${key.prefix ?? key.id}` : "Unavailable";
  return <section className="rounded-lg border border-border bg-bg-surface/40 p-3 text-sm">
    <h3 className="font-medium">Effective access</h3>
    <dl className="mt-2 grid gap-2 md:grid-cols-3"><div><dt className="text-fg-muted">Owner</dt><dd>{ownerName}</dd></div><div><dt className="text-fg-muted">Owner role</dt><dd className="capitalize">{ownerRole}</dd></div><div><dt className="text-fg-muted">Other workspace members</dt><dd>{resource.visibility === "workspace" ? (resource.resource_type === "session" ? "Read conversation only" : "Read and use, subject to their role") : "No access"}</dd></div></dl>
    <p className="mt-2 text-xs text-fg-muted">Admin and Owner can always manage this resource. The owner can act only within the action limits of their current role shown above.</p>
  </section>;
}

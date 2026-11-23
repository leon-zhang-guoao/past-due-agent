import { useWorkspaceRole, type WorkspaceAccessSelf } from "./useWorkspaceRole";

export type ResourceKind = "agent" | "skill" | "file" | "memory_store" | "session" | "vault";
export interface ResourceAccessFields {
  id: string;
  visibility?: "private" | "workspace";
  owner?: { type: string | null; id: string | null } | null;
  migration_state?: string;
}

/** UI affordances only; the server remains authoritative on every request. */
export function resourcePermissions(self?: WorkspaceAccessSelf) {
  const normal = self?.principal.type === "user" || self?.principal.type === "api_key";
  const validRole = !!self?.role && ["member", "operator", "admin", "owner"].includes(self.role);
  const valid = normal && validRole && !(self?.principal.type === "api_key" && self.role === "owner");
  const admin = valid && (self?.role === "admin" || self?.role === "owner");
  const legacy = self?.mode === "legacy" || self?.mode === "shadow";
  const canCreateType = (type: ResourceKind) => valid && !(type === "vault" && self?.principal.type === "api_key") && (admin || self?.role === "operator" || type === "file" || type === "session" || type === "agent" || type === "skill" ||
    ((type === "memory_store" || type === "vault") && self?.principal.type === "user"));
  const resolved = (row?: ResourceAccessFields | null) => !!row?.owner?.id &&
    ["user", "api_key", "system", "service"].includes(row.owner.type ?? "") &&
    (row.migration_state === undefined || row.migration_state === "resolved");
  const owns = (row?: ResourceAccessFields | null) => resolved(row) &&
    row?.owner?.type === self?.principal.type && row?.owner?.id === self?.principal.id;
  const canActOnOwnResource = (type: ResourceKind) => self?.principal.type === "user" || !!canCreateType(type);
  const strictUpdate = (type: ResourceKind, row?: ResourceAccessFields | null) =>
    !!row && !!(admin || (canActOnOwnResource(type) && owns(row)));
  return {
    enforced: self?.mode === "enforce",
    canCreate: (type: ResourceKind) => legacy || !!canCreateType(type),
    canUpdate: (type: ResourceKind, row?: ResourceAccessFields | null) => legacy || strictUpdate(type, row),
    canDelete: (type: ResourceKind, row?: ResourceAccessFields | null) => legacy || strictUpdate(type, row),
    canUse: (type: ResourceKind, row?: ResourceAccessFields | null) => legacy || !!(row && valid &&
      (admin || (resolved(row) && ((canActOnOwnResource(type) && owns(row)) || (row.visibility === "workspace" && type !== "session"))))),
    // Access-management endpoints enforce the new ownership rules in every mode.
    canChangeVisibility: (type: ResourceKind, row?: ResourceAccessFields | null) =>
      !!(self?.principal.type === "user" && admin),
  };
}

export function useResourcePermissions() {
  const self = useWorkspaceRole();
  return resourcePermissions(self.error ? undefined : self.data);
}

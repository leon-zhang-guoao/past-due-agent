import { useApiQuery } from "../lib/useApiQuery";

export interface WorkspaceAccessSelf {
  auth_disabled?: boolean;
  mode: "legacy" | "shadow" | "enforce";
  role: "owner" | "admin" | "operator" | "member" | null;
  principal: { type: string; id: string };
}

export function canManageWorkspaceAccess(self?: WorkspaceAccessSelf) {
  return self?.principal.type === "user" && (self.role === "admin" || self.role === "owner");
}

export function useWorkspaceRole() {
  const query = useApiQuery<WorkspaceAccessSelf>("/v1/oma/access/self");
  return { ...query, authDisabled: !query.error && query.data?.auth_disabled === true, canManage: !query.error && canManageWorkspaceAccess(query.data),
    canConfigure: !query.error && canConfigureWorkspace(query.data) };
}

export function canConfigureWorkspace(self?: WorkspaceAccessSelf): boolean {
  if (self?.mode === "legacy" || self?.mode === "shadow") return true;
  return !!self && ((self.principal.type === "user" && (self.role === "admin" || self.role === "owner"))
    || (self.principal.type === "api_key" && self.role === "admin"));
}

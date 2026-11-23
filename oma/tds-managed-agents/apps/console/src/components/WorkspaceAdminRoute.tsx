import type { ReactNode } from "react";
import { useWorkspaceRole } from "../hooks/useWorkspaceRole";

/**
 * Stops an administrator-only route before any page child can issue its own
 * query. This is intentionally a rendering guard rather than a redirect: a
 * bookmarked URL should explain why it is unavailable instead of producing a
 * misleading global 403 toast.
 */
export function WorkspaceAdminRoute({ children }: { children: ReactNode }) {
  const { data, isLoading, canManage, authDisabled } = useWorkspaceRole();
  if (isLoading) return <p className="p-6 text-sm text-fg-muted">Checking workspace access…</p>;
  if (canManage || authDisabled || data?.principal.type === "system") return <>{children}</>;
  return <main className="p-6"><h1 className="text-lg font-semibold">Access restricted</h1><p className="mt-2 text-sm text-fg-muted">This page is available to Workspace admins and owners only.</p></main>;
}

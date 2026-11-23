import type { ResourceAccessFields } from "../hooks/useResourcePermissions";

/**
 * A display-only visibility label for resource lists and detail headers.
 *
 * Visibility is chosen when a resource is created. Corrections to existing
 * resources are centralized in Workspace Settings > Permissions, where an
 * admin/owner can review the owner and effective access together.
 */
export function ResourceVisibilityControl({ resource }: {
  resource: ResourceAccessFields;
}) {
  return <span className="text-xs text-fg-muted" title="Visibility is chosen when the resource is created. Workspace admins and owners can change it in Settings > Permissions.">{resource.visibility === "workspace" ? "Workspace" : resource.visibility === "private" ? "Private" : "Unassigned"}</span>;
}

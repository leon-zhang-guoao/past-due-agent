import type { Client } from "../client.js";
import type { ResourceVisibility } from "../types.js";

/** Optional projections added by the Node resource-access boundary. */
export interface ResourceAccessMetadata {
  visibility?: ResourceVisibility;
  migration_state?: "resolved" | "needs_review";
  owner?: { type: "user" | "api_key" | "system" | null; id: string | null };
}

export interface SelfAccess {
  role: "member" | "operator" | "admin" | "owner" | null;
  principal: { type: "user" | "api_key" | "system"; id: string };
  mode: "legacy" | "shadow" | "enforce";
  /** Present only for a local deployment with authentication disabled. */
  auth_disabled?: true;
}

export interface ArtifactPermissions {
  tenant_id: string;
  resource_type: "artifact";
  resource_id: string;
  owner_type: "user" | "api_key" | "system" | null;
  owner_id: string | null;
  visibility: ResourceVisibility;
  migration_state: "resolved" | "needs_review";
}

export type UpdateArtifactPermissions = { visibility: ResourceVisibility } | ({
  visibility?: ResourceVisibility;
} & (
  | { owner_type: "user" | "api_key"; owner_id: string }
  | { owner_type: "system"; owner_id?: string }
));

/** Inspect identity and manage saved Artifact permissions. */
export class AccessResource {
  constructor(private readonly client: Client) {}

  async self(): Promise<SelfAccess> {
    return this.client.request("GET", "/v1/oma/access/self");
  }

  /** Workspace administrators can inspect a saved Artifact's owner and visibility. */
  artifact(artifactId: string): Promise<ArtifactPermissions> {
    return this.client.request("GET", `/v1/oma/access/resources/artifact/${encodeURIComponent(artifactId)}`);
  }

  /** Workspace administrators can share a saved Artifact or transfer its custody. */
  updateArtifact(artifactId: string, input: UpdateArtifactPermissions): Promise<ArtifactPermissions> {
    return this.client.request("PATCH", `/v1/oma/access/resources/artifact/${encodeURIComponent(artifactId)}`, { body: input });
  }
}
